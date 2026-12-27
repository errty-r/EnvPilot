import { spawnSync } from "node:child_process";
import { resolve as resolvePath } from "node:path";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CliRenderEvents } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import {
  SYSTEM_THEME_ID,
  THEME_IDS,
  detectSystemMode,
  isUsableTerminalPalette,
  nextThemeId,
  resolveSystemMode,
  resolveThemeSafe,
  saveAppConfig,
  type BorderStyle as UiBorderStyle,
  type TerminalPalette,
  type ThemeMode,
  type UiConfig,
} from "@envpilot/config";
import {
  formatValueType,
  type AnalysisResult,
  type EngineClient,
  type Finding,
  type Fix,
  type RuleInfo,
  type Severity,
} from "@envpilot/engine";
import {
  BulkFixPanel,
  FooterBar,
  HelpPanel,
  OverviewPanel,
  PalettePanel,
  RuleHelpPanel,
  SettingsPanel,
  borderStyleFor,
  listColumnHeader,
  type KeyHint,
  type Notice,
  type PaletteItem,
} from "./components";
import {
  buildFileDetail,
  buildFindingDetail,
  buildRuleDetail,
  buildVariableDetail,
  severityColor,
  severityIcon,
} from "./lib/detail";
import { buildEditorCommand } from "./lib/editor";
import { displayWidth, padEnd, pluralize, truncate, wrapText } from "./lib/text";
import {
  VIEWS,
  VIEW_LABELS,
  buildFileItems,
  buildOverview,
  buildRuleItems,
  defaultSortMode,
  filterFindings,
  filterPalette,
  matchesQuery,
  nextSortMode,
  sortFileItems,
  sortFindings,
  sortRuleItems,
  sortVariables,
  titleFromId,
  type FileItem,
  type RuleItem,
  type View,
} from "./lib/views";

type Filter = "all" | Severity;
const FILTERS: Filter[] = ["all", "error", "warning", "info"];
const MIN_WIDTH = 64;
const MIN_HEIGHT = 24;

type Overlay =
  | { kind: "fix"; fixId: string; busy: boolean; error?: string }
  | { kind: "bulk"; ids: string[]; titles: string[]; busy: boolean; error?: string }
  | { kind: "help" }
  | { kind: "ruleHelp"; ruleId: string }
  | { kind: "palette"; query: string; index: number }
  | { kind: "settings"; row: number; original: UiConfig };

interface AppCommand extends PaletteItem {
  keywords?: string;
  run: () => void;
}

interface SortState {
  findings: string;
  variables: string;
  files: string;
  rules: string;
}

const INITIAL_SORTS: SortState = {
  findings: defaultSortMode("findings"),
  variables: defaultSortMode("variables"),
  files: defaultSortMode("files"),
  rules: defaultSortMode("rules"),
};

function shortLocation(finding: Finding): string {
  if (!finding.file) return "project";
  if (finding.line === undefined) return finding.file;
  return `${finding.file}:${finding.line}`;
}

export interface AppProps {
  root: string;
  client: EngineClient;
  initialUi: UiConfig;
  configPath: string;
  warnings: string[];
  onQuit: () => void;
}

export function App({ root, client, initialUi, configPath, warnings, onQuit }: AppProps) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();

  // Engine state.
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [retry, setRetry] = useState(0);
  const [catalog, setCatalog] = useState<RuleInfo[]>([]);

  // Navigation state.
  const [view, setView] = useState<View>("overview");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [fileFilter, setFileFilter] = useState<string | null>(null);
  const [ruleFilter, setRuleFilter] = useState<string | null>(null);
  const [sorts, setSorts] = useState<SortState>(INITIAL_SORTS);
  const [selected, setSelected] = useState(0);
  const [selectedFixes, setSelectedFixes] = useState<Set<string>>(new Set());
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [notice, setNotice] = useState<Notice | null>(
    warnings[0] ? { text: warnings[0], tone: "warning" } : null,
  );

  // Appearance state. Theme/background/border switches are session-only until
  // saved from the Settings overlay.
  const [themeId, setThemeId] = useState(initialUi.theme);
  const [background, setBackground] = useState(initialUi.background);
  const [border, setBorder] = useState<UiBorderStyle>(initialUi.border);
  const [terminalPalette, setTerminalPalette] = useState<TerminalPalette | null>(null);
  const [rendererMode, setRendererMode] = useState<ThemeMode | null>(null);
  const fallbackMode = useMemo(() => detectSystemMode(), []);
  const systemMode = resolveSystemMode({ palette: terminalPalette, rendererMode, fallback: fallbackMode });
  const resolvedTheme = resolveThemeSafe(themeId, systemMode, terminalPalette);
  const C = resolvedTheme.colors;
  const transparent = !background;
  const fill = (color: string): string | undefined => (transparent ? undefined : color);
  const borderMode = borderStyleFor(border);

  const resultRef = useRef<AnalysisResult | null>(null);
  resultRef.current = result;

  // Terminal palette + theme mode detection (OpenCode-style).
  useEffect(() => {
    let cancelled = false;
    const applyPalette = (colors: TerminalPalette | null | undefined) => {
      if (cancelled || !colors) return;
      if (isUsableTerminalPalette(colors)) setTerminalPalette(colors);
    };
    const onPalette = (payload: unknown) => applyPalette(payload as TerminalPalette);
    const onThemeMode = (payload: unknown) => {
      const mode =
        typeof payload === "string" ? payload : (payload as { mode?: unknown } | null)?.mode;
      if (mode === "dark" || mode === "light") setRendererMode(mode);
    };
    renderer.on(CliRenderEvents.PALETTE, onPalette);
    renderer.on(CliRenderEvents.THEME_MODE, onThemeMode);
    if (renderer.themeMode) setRendererMode(renderer.themeMode);
    try {
      void renderer
        .getPalette({ size: 256 })
        .then(applyPalette)
        .catch(() => {});
    } catch {
      // Renderer cannot query the palette right now.
    }
    void renderer
      .waitForThemeMode(300)
      .then((mode) => {
        if (!cancelled && (mode === "dark" || mode === "light")) setRendererMode(mode);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      renderer.off(CliRenderEvents.PALETTE, onPalette);
      renderer.off(CliRenderEvents.THEME_MODE, onThemeMode);
    };
  }, [renderer]);

  // Initial load + rule catalog + live updates from the engine watcher.
  useEffect(() => {
    let cancelled = false;
    const off = client.on("analysis.updated", (payload) => {
      if (cancelled) return;
      setResult(payload as AnalysisResult);
    });
    (async () => {
      try {
        setError(null);
        await client.initialize();
        try {
          const rules = await client.rules();
          if (!cancelled) setCatalog(rules);
        } catch {
          // Older engines without rules.list still work; rule help falls back.
        }
        const initial = await client.analyze(root);
        if (cancelled) return;
        setResult(initial);
        await client.startWatch(root);
        if (!cancelled) setWatching(true);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      off();
    };
  }, [client, root, retry]);

  // Drop selections for fixes that disappeared after a re-analysis.
  useEffect(() => {
    if (!result) return;
    setSelectedFixes((previous) => {
      const valid = new Set(result.fixes.map((fix) => fix.id));
      const next = new Set([...previous].filter((id) => valid.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [result]);

  // Close fix confirmation dialogs when the underlying fixes changed on disk.
  useEffect(() => {
    if (!overlay || !result) return;
    if ((overlay.kind === "fix" || overlay.kind === "bulk") && overlay.busy) return;
    if (overlay.kind === "fix" && !result.fixes.some((fix) => fix.id === overlay.fixId)) {
      setOverlay(null);
      setNotice({ text: "Files changed — this fix is no longer available", tone: "warning" });
    } else if (
      overlay.kind === "bulk" &&
      overlay.ids.some((id) => !result.fixes.some((fix) => fix.id === id))
    ) {
      setOverlay(null);
      setNotice({ text: "Files changed — selected fixes are no longer available", tone: "warning" });
    }
  }, [overlay, result]);

  const findings = result?.findings ?? [];
  const variablesAll = result?.variables ?? [];
  const effectiveSearch = searchOpen ? searchDraft : search;

  const searchCounts = useMemo(() => {
    if (!result) return { findings: 0, files: 0, variables: 0, rules: 0 };
    const matchedFindings = filterFindings(findings, {
      severity: "all",
      search: effectiveSearch,
      file: null,
      rule: null,
    });
    const filteredResult = { ...result, findings: matchedFindings };
    const query = effectiveSearch.trim();
    return {
      findings: matchedFindings.length,
      files: buildFileItems(filteredResult).filter(
        (item) => !query || item.total > 0 || matchesQuery([item.path, item.kind], query),
      ).length,
      variables: variablesAll.filter((v) =>
        matchesQuery([v.name, formatValueType(v.valueType), v.typeSource], effectiveSearch),
      ).length,
      rules: buildRuleItems(filteredResult, catalog).filter(
        (item) => !query || item.count > 0 || matchesQuery([item.id, item.title, item.category], query),
      ).length,
    };
  }, [result, findings, variablesAll, catalog, effectiveSearch]);

  const shownFindings = useMemo(
    () =>
      sortFindings(
        filterFindings(findings, {
          severity: filter,
          search: effectiveSearch,
          file: fileFilter,
          rule: ruleFilter,
        }),
        sorts.findings,
      ),
    [findings, filter, effectiveSearch, fileFilter, ruleFilter, sorts.findings],
  );
  const shownVariables = useMemo(
    () => sortVariables(variablesAll, findings, effectiveSearch, sorts.variables),
    [variablesAll, findings, effectiveSearch, sorts.variables],
  );
  const fileItems = useMemo(() => {
    if (!result) return [];
    const all = buildFileItems(result).filter((item) =>
      matchesQuery([item.path, item.kind], effectiveSearch),
    );
    return sortFileItems(all, sorts.files);
  }, [result, effectiveSearch, sorts.files]);
  const ruleItems = useMemo(() => {
    if (!result) return [];
    const all = buildRuleItems(result, catalog).filter((item) =>
      matchesQuery([item.id, item.title, item.category], effectiveSearch),
    );
    return sortRuleItems(all, sorts.rules);
  }, [result, catalog, effectiveSearch, sorts.rules]);
  const overview = useMemo(
    () => (result ? buildOverview(result, catalog, effectiveSearch) : null),
    [result, catalog, effectiveSearch],
  );

  const listLength =
    view === "overview"
      ? 0
      : view === "findings"
        ? shownFindings.length
        : view === "files"
          ? fileItems.length
          : view === "variables"
            ? shownVariables.length
            : ruleItems.length;

  useEffect(() => {
    setSelected((s) => Math.min(s, Math.max(0, listLength - 1)));
  }, [listLength, view]);

  const currentFinding = view === "findings" ? shownFindings[selected] : undefined;
  const currentVariable = view === "variables" ? shownVariables[selected] : undefined;
  const currentFile = view === "files" ? fileItems[selected] : undefined;
  const currentRule = view === "rules" ? ruleItems[selected] : undefined;
  const dialogOverlay = overlay?.kind === "fix" ? overlay : null;
  const dialogFix: Fix | undefined =
    dialogOverlay && result
      ? result.fixes.find((fix) => fix.id === dialogOverlay.fixId)
      : currentFinding?.fixId
        ? result?.fixes.find((fix) => fix.id === currentFinding.fixId)
        : undefined;
  const dialogFinding =
    dialogOverlay && result ? findings.find((f) => f.fixId === dialogOverlay.fixId) : undefined;

  const setInfo = (text: string) => setNotice({ text, tone: "info" });
  const setGood = (text: string) => setNotice({ text, tone: "success" });
  const setWarn = (text: string) => setNotice({ text, tone: "warning" });
  const setBad = (text: string) => setNotice({ text, tone: "error" });

  const ruleInfoFor = (id: string): RuleInfo =>
    catalog.find((rule) => rule.id === id) ?? {
      id,
      title: titleFromId(id),
      description: "No documentation is available for this rule in the current engine version.",
      category: "other",
      defaultSeverity: "warning",
      hint: "Update envpilot-engine to get rule documentation.",
    };

  const switchView = (next: View) => {
    setView(next);
    setSelected(0);
    setNotice(null);
  };

  const cycleView = (delta: number) => {
    const index = VIEWS.indexOf(view);
    const next = VIEWS[(index + delta + VIEWS.length) % VIEWS.length] ?? "overview";
    switchView(next);
  };

  const cycleFilters = () => {
    if (view !== "findings") return;
    const next = FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length] ?? "all";
    setFilter(next);
    setSelected(0);
    setNotice(null);
  };

  const clearFilters = () => {
    const hadFilters = filter !== "all" || fileFilter !== null || ruleFilter !== null || search.length > 0;
    setFilter("all");
    setFileFilter(null);
    setRuleFilter(null);
    setSearch("");
    setSearchDraft("");
    setSelected(0);
    if (hadFilters) setInfo("Filters cleared");
  };

  const cycleSort = () => {
    if (view === "overview") return;
    const next = nextSortMode(view, sorts[view]);
    setSorts((prev) => ({ ...prev, [view]: next }));
    setSelected(0);
    setInfo(`Sort: ${next}`);
  };

  const toggleBackground = () => {
    const next = !background;
    setBackground(next);
    setInfo(next ? "Background: on" : "Background: off (transparent terminal)");
  };

  const cycleBorder = () => {
    const next: UiBorderStyle = border === "rounded" ? "straight" : "rounded";
    setBorder(next);
    setInfo(`Border: ${next}`);
  };

  const applyTheme = (next: string, tone: Notice["tone"] = "info") => {
    setThemeId(next);
    const label = resolveThemeSafe(next, systemMode, terminalPalette).name;
    setNotice({
      text: next === SYSTEM_THEME_ID ? `Theme: ${label} (follows terminal)` : `Theme: ${label}`,
      tone,
    });
  };

  const refresh = useCallback(async () => {
    setNotice({ text: "Refreshing…", tone: "info" });
    try {
      const fresh = await client.analyze(root);
      setResult(fresh);
      setNotice({ text: "Updated", tone: "success" });
    } catch (err) {
      setNotice({
        text: `Error: ${err instanceof Error ? err.message : String(err)}`,
        tone: "error",
      });
    }
  }, [client, root]);

  const openFix = () => {
    if (view !== "findings" || !currentFinding || !resultRef.current) return;
    setNotice(null);
    const fix = resultRef.current.fixes.find((f) => f.id === currentFinding.fixId);
    if (!fix) {
      setWarn("No automatic fix for this finding");
      return;
    }
    setOverlay({ kind: "fix", fixId: fix.id, busy: false });
  };

  const applyFixDialog = async () => {
    if (overlay?.kind !== "fix" || overlay.busy) return;
    const current = overlay;
    setOverlay({ ...current, busy: true, error: undefined });
    try {
      const response = await client.applyFixes(root, [current.fixId], true);
      setResult(response.result);
      setOverlay(null);
      const outcome = response.outcome;
      if (outcome.errors.length > 0) {
        setBad(`Error: ${outcome.errors[0]}`);
      } else {
        setGood(`Applied: ${outcome.files.join(", ") || "—"}${outcome.backupDir ? " · backup created" : ""}`);
      }
    } catch (err) {
      setOverlay({ ...current, busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const openBulkApply = () => {
    if (!result) return;
    setNotice(null);
    const selectedIds = [...selectedFixes].filter((id) => result.fixes.some((fix) => fix.id === id));
    const safeIds = result.fixes.filter((fix) => fix.safety === "safe").map((fix) => fix.id);
    const ids = selectedIds.length > 0 ? selectedIds : safeIds;
    if (ids.length === 0) {
      setWarn("No safe fixes to apply — select fixes with Space");
      return;
    }
    const titles = ids
      .map((id) => result.fixes.find((fix) => fix.id === id)?.title)
      .filter((title): title is string => Boolean(title));
    setOverlay({ kind: "bulk", ids, titles, busy: false });
  };

  const applyBulk = async () => {
    if (overlay?.kind !== "bulk" || overlay.busy) return;
    const current = overlay;
    setOverlay({ ...current, busy: true, error: undefined });
    try {
      const response = await client.applyFixes(root, current.ids, true);
      setResult(response.result);
      setSelectedFixes(new Set());
      setOverlay(null);
      const outcome = response.outcome;
      if (outcome.errors.length > 0) {
        setBad(`Error: ${outcome.errors[0]}`);
      } else {
        setGood(
          `Applied ${pluralize(outcome.applied, "fix", "fixes")}: ${outcome.files.join(", ") || "—"}${outcome.backupDir ? " · backup created" : ""}`,
        );
      }
    } catch (err) {
      setOverlay({ ...current, busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const toggleSelectFix = () => {
    if (!currentFinding) return;
    if (!currentFinding.fixId) {
      setInfo("This finding has no automatic fix to select");
      return;
    }
    const id = currentFinding.fixId;
    const next = new Set(selectedFixes);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedFixes(next);
    setInfo(
      next.size > 0
        ? `${pluralize(next.size, "fix", "fixes")} selected — press a to apply`
        : "Fix selection cleared",
    );
  };

  const ignoreSelected = async () => {
    let rule: string | undefined;
    let variable: string | undefined;
    if (view === "findings" && currentFinding) {
      rule = currentFinding.rule;
      variable = currentFinding.variable;
    } else if (view === "rules" && currentRule) {
      rule = currentRule.id;
    }
    if (!rule) {
      setWarn("Select a finding or a rule to ignore");
      return;
    }
    setInfo("Updating ignore list…");
    try {
      const outcome = await client.ignoreRule(root, rule, variable);
      setResult(outcome.result);
      setGood(
        outcome.added
          ? `Ignored ${outcome.entry} in ${outcome.file}`
          : `${outcome.entry} is already ignored in ${outcome.file}`,
      );
    } catch (err) {
      setBad(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const openInEditor = async () => {
    let file: string | undefined;
    let line: number | undefined;
    if (view === "findings" && currentFinding) {
      file = currentFinding.file;
      line = currentFinding.line;
    } else if (view === "files" && currentFile) {
      file = currentFile.path;
    } else if (view === "variables" && currentVariable) {
      const location = currentVariable.occurrences[0] ?? currentVariable.reads[0];
      if (location) {
        file = location.file;
        line = location.line;
      }
    }
    if (!file) {
      setWarn("Nothing to open here");
      return;
    }
    const editor = process.env.VISUAL || process.env.EDITOR;
    const command = buildEditorCommand(editor, resolvePath(root, file), line);
    try {
      await renderer.suspend();
    } catch {
      // Suspension is best-effort; the editor still gets the terminal.
    }
    let status: number | null = null;
    try {
      const child = spawnSync("sh", ["-c", command], { stdio: "inherit" });
      status = child.status;
    } catch (err) {
      setBad(`Could not start editor: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await renderer.resume();
    } catch {
      // Renderer may already be resuming.
    }
    try {
      const fresh = await client.analyze(root);
      setResult(fresh);
    } catch {
      // Keep the previous result if re-analysis fails.
    }
    if (status === 0 || status === null) {
      setInfo(`Opened ${file}${line !== undefined ? `:${line}` : ""} in ${editor?.trim() || "vi"}`);
    } else if (status !== null) {
      setBad(`Editor exited with status ${status}`);
    }
  };

  const openSettings = () => {
    setNotice(null);
    setOverlay({
      kind: "settings",
      row: 0,
      original: { theme: themeId, background, border },
    });
  };

  const openPalette = () => {
    setNotice(null);
    setOverlay({ kind: "palette", query: "", index: 0 });
  };

  const openRuleHelp = (ruleId?: string) => {
    let target = ruleId;
    if (!target && view === "findings" && currentFinding) target = currentFinding.rule;
    if (!target && view === "rules" && currentRule) target = currentRule.id;
    if (!target && view === "variables" && currentVariable) {
      target = findings.find((f) => f.variable === currentVariable.name)?.rule;
    }
    setNotice(null);
    if (target) setOverlay({ kind: "ruleHelp", ruleId: target });
    else setOverlay({ kind: "help" });
  };

  // ---- command palette ------------------------------------------------------
  const commands: AppCommand[] = result
    ? [
        { id: "go-overview", label: "Go to Overview", keys: "1", keywords: "view dashboard home", run: () => switchView("overview") },
        { id: "go-findings", label: "Go to Findings", keys: "2", keywords: "view problems errors warnings", run: () => switchView("findings") },
        { id: "go-files", label: "Go to Files", keys: "3", keywords: "view files", run: () => switchView("files") },
        { id: "go-variables", label: "Go to Variables", keys: "4", keywords: "view env matrix", run: () => switchView("variables") },
        { id: "go-rules", label: "Go to Rules", keys: "5", keywords: "view rules catalog", run: () => switchView("rules") },
        { id: "search", label: "Search current view", keys: "/", keywords: "find filter query", run: () => { setSearchDraft(search); setSearchOpen(true); } },
        { id: "filter", label: "Cycle severity filter", keys: "f", keywords: "errors warnings infos filter", run: () => switchView("findings") },
        { id: "sort", label: "Cycle sort order", keys: "o", keywords: "order sort", run: () => cycleSort() },
        { id: "clear", label: "Clear filters", keys: "Esc", keywords: "reset filters search", run: () => clearFilters() },
        { id: "settings", label: "Open settings & theme picker", keys: "", keywords: "theme appearance palette border background preferences", run: () => openSettings() },
        { id: "toggle-bg", label: "Toggle background", keys: "b", keywords: "transparent transparency", run: () => toggleBackground() },
        { id: "cycle-border", label: "Toggle border style", keys: "s", keywords: "rounded straight frame", run: () => cycleBorder() },
        { id: "next-theme", label: "Next theme", keys: "t", keywords: "appearance palette", run: () => applyTheme(nextThemeId(themeId)) },
        { id: "refresh", label: "Refresh analysis", keys: "r", keywords: "reload rescan", run: () => { setOverlay(null); void refresh(); } },
        { id: "apply-fixes", label: "Apply selected / safe fixes", keys: "a", keywords: "bulk fix all safe", run: () => { setOverlay(null); openBulkApply(); } },
        { id: "shortcuts", label: "Show keyboard shortcuts", keys: "F1", keywords: "help keys", run: () => setOverlay({ kind: "help" }) },
        { id: "rule-help", label: "Rule help for selection", keys: "?", keywords: "docs explain rule", run: () => openRuleHelp() },
        { id: "ignore", label: "Ignore selected finding or rule", keys: "i", keywords: "suppress ignore config", run: () => { setOverlay(null); void ignoreSelected(); } },
        { id: "editor", label: "Open file in $EDITOR", keys: "e", keywords: "edit vim neovim code", run: () => { setOverlay(null); void openInEditor(); } },
        { id: "quit", label: "Quit", keys: "q", keywords: "exit close", run: () => onQuit() },
      ]
    : [];
  const paletteCommands =
    overlay?.kind === "palette" ? filterPalette(commands, overlay.query) : [];

  // ---- keyboard -------------------------------------------------------------
  useKeyboard((key) => {
    const name = key.name;
    const ctrl = Boolean(key.ctrl);
    const shifted = Boolean(key.shift);
    const helpKey = name === "?" || (name === "/" && shifted);
    const printable = name.length === 1 && !ctrl && !key.meta;

    if (error && !result) {
      if (name === "q" || (ctrl && name === "c")) onQuit();
      else if (name === "r") {
        setError(null);
        setRetry((n) => n + 1);
      }
      return;
    }

    if (overlay) {
      if (overlay.kind === "fix") {
        if (name === "y" && !overlay.busy) void applyFixDialog();
        else if ((name === "n" || name === "escape") && !overlay.busy) setOverlay(null);
        return;
      }
      if (overlay.kind === "bulk") {
        if (name === "y" && !overlay.busy) void applyBulk();
        else if ((name === "n" || name === "escape") && !overlay.busy) setOverlay(null);
        return;
      }
      if (overlay.kind === "help") {
        if (name === "escape" || helpKey || name === "f1") setOverlay(null);
        else if (name === "q" || (ctrl && name === "c")) onQuit();
        return;
      }
      if (overlay.kind === "ruleHelp") {
        if (name === "escape" || helpKey || name === "return" || name === "enter") setOverlay(null);
        else if (name === "q" || (ctrl && name === "c")) onQuit();
        return;
      }
      if (overlay.kind === "palette") {
        if (name === "escape" || (ctrl && name === "c")) {
          setOverlay(null);
        } else if (name === "up" || (ctrl && name === "p")) {
          setOverlay({ ...overlay, index: Math.max(0, overlay.index - 1) });
        } else if (name === "down" || (ctrl && name === "n")) {
          setOverlay({
            ...overlay,
            index: Math.min(Math.max(0, paletteCommands.length - 1), overlay.index + 1),
          });
        } else if (name === "return" || name === "enter") {
          const chosen =
            paletteCommands[Math.min(overlay.index, Math.max(0, paletteCommands.length - 1))];
          if (chosen) {
            setOverlay(null);
            chosen.run();
          }
        } else if (name === "backspace") {
          setOverlay({ ...overlay, query: overlay.query.slice(0, -1), index: 0 });
        } else if (name === "space") {
          setOverlay({ ...overlay, query: `${overlay.query} `, index: 0 });
        } else if (printable) {
          setOverlay({ ...overlay, query: overlay.query + name, index: 0 });
        }
        return;
      }
      if (overlay.kind === "settings") {
        if (name === "escape") {
          setThemeId(overlay.original.theme);
          setBackground(overlay.original.background);
          setBorder(overlay.original.border);
          setOverlay(null);
          setNotice(null);
        } else if (name === "q" || (ctrl && name === "c")) {
          onQuit();
        } else if (name === "up" || name === "k") {
          setOverlay({ ...overlay, row: Math.max(0, overlay.row - 1) });
        } else if (name === "down" || name === "j") {
          setOverlay({ ...overlay, row: Math.min(2, overlay.row + 1) });
        } else if (name === "left" || name === "h" || name === "right" || name === "l" || name === "space") {
          const dir = name === "left" || name === "h" ? -1 : 1;
          if (overlay.row === 0) {
            const index = Math.max(0, THEME_IDS.indexOf(themeId));
            const next = THEME_IDS[(index + dir + THEME_IDS.length) % THEME_IDS.length] ?? SYSTEM_THEME_ID;
            setThemeId(next);
          } else if (overlay.row === 1) {
            setBorder((prev) => (prev === "rounded" ? "straight" : "rounded"));
          } else {
            setBackground((prev) => !prev);
          }
        } else if (name === "s") {
          try {
            saveAppConfig(configPath, { theme: themeId, background, border });
            setOverlay(null);
            setGood(`Saved settings to ${configPath}`);
          } catch (err) {
            setBad(`Could not save settings: ${err instanceof Error ? err.message : String(err)}`);
          }
        } else if (name === "return" || name === "enter") {
          setOverlay(null);
          setInfo("Settings applied (session only, press s in settings to save)");
        }
        return;
      }
    }

    if (searchOpen) {
      if (name === "escape") {
        setSearchOpen(false);
        setSearchDraft(search);
      } else if (name === "return" || name === "enter") {
        setSearch(searchDraft);
        setSearchOpen(false);
        setSelected(0);
      } else if (name === "backspace") {
        setSearchDraft((draft) => draft.slice(0, -1));
      } else if (name === "space") {
        setSearchDraft((draft) => `${draft} `);
      } else if (ctrl && name === "u") {
        setSearchDraft("");
      } else if (printable) {
        setSearchDraft((draft) => draft + name);
      }
      return;
    }

    if (name === "q" || (ctrl && name === "c")) {
      onQuit();
      return;
    }
    if (ctrl && name === "p") {
      openPalette();
      return;
    }
    if (name === ":" || (name === ";" && shifted)) {
      openPalette();
      return;
    }
    if (name === "f1") {
      setOverlay({ kind: "help" });
      setNotice(null);
      return;
    }
    if (helpKey) {
      openRuleHelp();
      return;
    }
    if (name === "/") {
      setSearchDraft(search);
      setSearchOpen(true);
      setNotice(null);
      return;
    }
    if (printable && name >= "1" && name <= "5") {
      const next = VIEWS[Number(name) - 1];
      if (next) switchView(next);
      return;
    }
    if (name === "tab") {
      cycleView(shifted ? -1 : 1);
      return;
    }
    if (name === "escape") {
      clearFilters();
      return;
    }
    if (name === "up" || name === "k") {
      setSelected((s) => Math.max(0, s - 1));
      setNotice(null);
    } else if (name === "down" || name === "j") {
      setSelected((s) => Math.min(Math.max(0, listLength - 1), s + 1));
      setNotice(null);
    } else if (name === "home") {
      setSelected(0);
      setNotice(null);
    } else if (name === "end") {
      setSelected(Math.max(0, listLength - 1));
      setNotice(null);
    } else if (name === "f") {
      cycleFilters();
    } else if (name === "o") {
      cycleSort();
    } else if (name === "t") {
      applyTheme(nextThemeId(themeId));
    } else if (name === "b") {
      toggleBackground();
    } else if (name === "s") {
      cycleBorder();
    } else if (name === "r") {
      void refresh();
    } else if (name === "a") {
      openBulkApply();
    } else if (name === "i") {
      void ignoreSelected();
    } else if (name === "e") {
      void openInEditor();
    } else if (name === "space") {
      if (view === "findings") toggleSelectFix();
    } else if (name === "return" || name === "enter") {
      if (view === "findings") {
        openFix();
      } else if (view === "files" && currentFile) {
        setFileFilter(currentFile.path);
        setRuleFilter(null);
        setView("findings");
        setSelected(0);
        setNotice(null);
      } else if (view === "rules" && currentRule) {
        setRuleFilter(currentRule.id);
        setFileFilter(null);
        setView("findings");
        setSelected(0);
        setNotice(null);
      } else if (view === "overview") {
        switchView("findings");
      }
    }
  });

  // ---- minimum terminal size ------------------------------------------------
  if (width < MIN_WIDTH || height < MIN_HEIGHT) {
    return (
      <box
        flexDirection="column"
        width={width}
        height={height}
        backgroundColor={fill(C.bg)}
        alignItems="center"
        justifyContent="center"
      >
        <text fg={C.cyan}>◆ EnvPilot</text>
        <text> </text>
        <text fg={C.yellow}>Terminal too small</text>
        <text fg={C.text}>EnvPilot needs at least {MIN_WIDTH} × {MIN_HEIGHT} cells</text>
        <text fg={C.dim}>
          (current {width} × {height})
        </text>
        <text> </text>
        <text fg={C.dim}>
          <span fg={C.cyan}>q</span> quit
        </text>
      </box>
    );
  }

  // ---- designed error state -------------------------------------------------
  if (error && !result) {
    const errorLines = wrapText(error, Math.max(20, Math.min(width - 12, 76)));
    return (
      <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
        <box height={1} backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
          <text fg={C.cyan}>◆ EnvPilot</text>
        </box>
        <box
          flexGrow={1}
          flexDirection="column"
          alignItems="center"
          justifyContent="center"
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={C.red}>✖ Could not start the analysis engine</text>
          <text> </text>
          {errorLines.map((line, index) => (
            <text key={index} wrapMode="none" fg={C.dim}>
              {line}
            </text>
          ))}
          <text> </text>
          <text fg={C.dim}>
            <span fg={C.cyan}>r</span> retry{"   "}
            <span fg={C.cyan}>q</span> quit
          </text>
        </box>
      </box>
    );
  }

  // ---- designed loading state -----------------------------------------------
  if (!result) {
    return (
      <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
        <box height={1} backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
          <text fg={C.cyan}>◆ EnvPilot</text>
        </box>
        <box
          flexGrow={1}
          flexDirection="column"
          alignItems="center"
          justifyContent="center"
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={C.cyan}>◆</text>
          <text fg={C.text}>Analyzing project…</text>
          <text fg={C.dim}>{truncate(root, Math.max(10, width - 6))}</text>
        </box>
      </box>
    );
  }

  // ---- layout numbers -------------------------------------------------------
  const mainHeight = Math.max(1, height - 5);
  const listAreaHeight = mainHeight;
  const panelContentHeight = Math.max(1, listAreaHeight - 2);
  const visibleRows = Math.max(1, panelContentHeight - 2);
  const detailRows = panelContentHeight;
  const gap = 1;
  const availableWidth = Math.max(1, width - gap);
  const leftWidth = Math.max(30, Math.min(Math.floor(availableWidth * 0.58), availableWidth - 24));
  const rightWidth = Math.max(22, availableWidth - leftWidth);
  const leftInner = Math.max(8, leftWidth - 4);
  const rightInner = Math.max(8, rightWidth - 4);
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(visibleRows / 2), Math.max(0, listLength - visibleRows)),
  );
  const nameWidth = Math.max(10, Math.min(20, leftInner - 2 - 1 - 18 - 1 - 10));
  const filePathWidth = Math.max(10, leftInner - 10);
  const ruleIdWidth = Math.max(12, leftInner - 11);

  // ---- top chrome data: Filter + Status panes -----------------------------
  const topAvail = Math.max(1, width - 1);
  const activeFilterSegs: Array<{ label: string; value: string; color: string }> = [];
  if (effectiveSearch) activeFilterSegs.push({ label: "Search: ", value: `"${effectiveSearch}"`, color: C.cyan });
  if (filter !== "all") activeFilterSegs.push({ label: "Kind: ", value: filter, color: C.yellow });
  if (fileFilter) activeFilterSegs.push({ label: "File: ", value: fileFilter, color: C.cyan });
  if (ruleFilter) activeFilterSegs.push({ label: "Rule: ", value: ruleFilter, color: C.blue });
  const sortSeg = {
    label: "Sort: ",
    value: view === "overview" ? "—" : sorts[view] ?? "severity",
    color: view === "overview" ? C.faint : C.text,
  };
  const visibleSeg = {
    label: "Visible: ",
    value: view === "overview" ? "all" : String(listLength),
    color: C.text,
  };
  const filterSegs = [...activeFilterSegs, sortSeg, visibleSeg];
  // Let the Filter pane grow with its content between 44% and 56% so active
  // filters and sort stay readable; the rest goes to the Status pane.
  const filterText = searchOpen
    ? `Search: ${searchDraft}▌`
    : filterSegs.map((segment) => `${segment.label}${segment.value}`).join("  ");
  const filterPaneWidth = Math.max(
    30,
    Math.min(
      Math.floor(topAvail * 0.56),
      Math.max(Math.floor(topAvail * 0.44), displayWidth(filterText) + 4),
    ),
  );
  const statusPaneWidth = Math.max(24, topAvail - filterPaneWidth);


  // ---- list rows ------------------------------------------------------------
  const listRows: ReactNode[] = [];
  if (view === "findings") {
    const varWidth = 15;
    const ruleWidth = 15;
    shownFindings.slice(start, start + visibleRows).forEach((f, i) => {
      const index = start + i;
      const isSel = index === selected;
      const checked = f.fixId !== undefined && selectedFixes.has(f.fixId);
      const prefix = isSel ? (checked ? "▸✓" : "▸ ") : checked ? "✓ " : "  ";
      listRows.push(
        <box
          key={`${f.rule}:${f.variable ?? ""}:${f.file ?? ""}:${f.line ?? 0}:${index}`}
          height={1}
          width="100%"
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={isSel ? fill(C.selected) : undefined}
        >
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={isSel ? C.cyan : checked ? C.green : undefined}>{prefix}</span>
            <span fg={severityColor(C, f.severity)}>{severityIcon(f.severity)} </span>
            <span fg={C.text}>{padEnd(truncate(f.variable ?? "—", varWidth - 1), varWidth)} </span>
            <span fg={C.blue}>{padEnd(truncate(f.rule, ruleWidth - 1), ruleWidth)} </span>
            <span fg={C.dim}>{shortLocation(f)}</span>
          </text>
        </box>,
      );
    });
  } else if (view === "files") {
    fileItems.slice(start, start + visibleRows).forEach((file, i) => {
      const index = start + i;
      const isSel = index === selected;
      listRows.push(
        <box
          key={`${file.path}:${index}`}
          height={1}
          width="100%"
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={isSel ? fill(C.selected) : undefined}
        >
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={isSel ? C.cyan : undefined}>{isSel ? "▸ " : "  "}</span>
            <span fg={C.text}>{padEnd(truncate(file.path, filePathWidth - 1), filePathWidth)} </span>
            {file.errors > 0 ? <span fg={C.red}>✖{file.errors} </span> : null}
            {file.warnings > 0 ? <span fg={C.yellow}>▲{file.warnings} </span> : null}
            {file.infos > 0 ? <span fg={C.cyan}>●{file.infos}</span> : null}
            {file.total === 0 ? <span fg={C.faint}>—</span> : null}
          </text>
        </box>,
      );
    });
  } else if (view === "variables") {
    shownVariables.slice(start, start + visibleRows).forEach((v, i) => {
      const index = start + i;
      const isSel = index === selected;
      const dots = [
        v.presence.example,
        v.presence.local,
        v.presence.ci,
        v.presence.compose,
        v.presence.code,
        Boolean(v.presence.dockerfile),
      ];
      listRows.push(
        <box
          key={`${v.name}:${index}`}
          height={1}
          width="100%"
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={isSel ? fill(C.selected) : undefined}
        >
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={isSel ? C.cyan : undefined}>{isSel ? "▸ " : "  "}</span>
            <span fg={C.text}>{padEnd(truncate(v.name, nameWidth - 1), nameWidth)} </span>
            {dots.map((present, di) => (
              <span key={di} fg={present ? C.green : C.faint}>
                {present ? "●" : "·"}
                {"  "}
              </span>
            ))}
            <span fg={C.dim}> </span>
            <span fg={C.cyan}>{formatValueType(v.valueType)}</span>
          </text>
        </box>,
      );
    });
  } else if (view === "rules") {
    ruleItems.slice(start, start + visibleRows).forEach((rule, i) => {
      const index = start + i;
      const isSel = index === selected;
      listRows.push(
        <box
          key={`${rule.id}:${index}`}
          height={1}
          width="100%"
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={isSel ? fill(C.selected) : undefined}
        >
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={isSel ? C.cyan : undefined}>{isSel ? "▸ " : "  "}</span>
            <span fg={severityColor(C, rule.severity)}>{severityIcon(rule.severity)} </span>
            <span fg={C.text}>{padEnd(truncate(rule.id, ruleIdWidth - 1), ruleIdWidth)} </span>
            <span fg={rule.count > 0 ? C.yellow : C.faint}>{String(rule.count).padStart(3)}</span>
          </text>
        </box>,
      );
    });
  }

  let headerText: string;
  if (view === "findings") headerText = listColumnHeader("findings", nameWidth);
  else if (view === "variables") headerText = listColumnHeader("variables", nameWidth);
  else if (view === "files") headerText = `  ${" ".repeat(2)}${padEnd("FILE", filePathWidth)} FINDINGS`;
  else headerText = `  ${" ".repeat(2)}${padEnd("RULE", ruleIdWidth)} COUNT`;

  // ---- detail lines ---------------------------------------------------------
  let detailLines: ReturnType<typeof buildFindingDetail> = [];
  if (dialogOverlay && dialogFix) {
    detailLines = buildFindingDetail(
      dialogFinding ?? {
        rule: dialogFix.rule,
        severity: "warning",
        message: dialogFix.title,
        file: dialogFix.file,
        line: dialogFix.line,
        fixId: dialogFix.id,
      },
      dialogFix,
      root,
      rightInner,
      true,
      C,
    );
  } else if (view === "findings" && currentFinding) {
    detailLines = buildFindingDetail(currentFinding, dialogFix, root, rightInner, false, C);
  } else if (view === "variables" && currentVariable) {
    detailLines = buildVariableDetail(currentVariable, findings, rightInner, C);
  } else if (view === "files" && currentFile) {
    detailLines = buildFileDetail(currentFile, findings, rightInner, C);
  } else if (view === "rules" && currentRule) {
    detailLines = buildRuleDetail(currentRule, catalog.find((r) => r.id === currentRule.id), rightInner, C);
  }

  const dialogOpen = dialogOverlay !== null;
  const detailCapacity = Math.max(1, detailRows - (dialogOpen ? 1 : 0));
  const detailOverflow = detailLines.length > detailCapacity;
  const visibleDetail = detailOverflow
    ? detailLines.slice(0, Math.max(0, detailCapacity - 1))
    : detailLines;
  const overflowCount = detailOverflow ? detailLines.length - Math.max(0, detailCapacity - 1) : 0;

  // ---- empty states ---------------------------------------------------------
  const emptyTitle =
    view === "findings"
      ? filter === "all" && !fileFilter && !ruleFilter && !effectiveSearch
        ? "No findings"
        : `No ${filter === "all" ? "matching" : filter} findings`
      : view === "files"
        ? "No files found"
        : view === "variables"
          ? "No variables found"
          : "No rules found";
  const emptySubtitle =
    view === "findings"
      ? filter === "all" && !fileFilter && !ruleFilter && !effectiveSearch
        ? "Configuration looks healthy."
        : "Press Esc to clear filters."
      : view === "files"
        ? "No source or config files matched the search."
        : view === "variables"
          ? "Add .env.example or env reads to get started."
          : "Nothing matched the current search.";

  // ---- titles, notices, footer ---------------------------------------------
  const leftTitle =
    view === "findings"
      ? ` 1: [Findings] · ${shownFindings.length}${filter !== "all" ? ` · ${filter}` : ""} `
      : view === "files"
        ? ` 1: [Files] · ${fileItems.length} `
        : view === "variables"
          ? ` 1: [Variables] · ${shownVariables.length} `
          : ` 1: [Rules] · ${ruleItems.length} `;
  const rightTitle = dialogOpen ? " 2: [Details] · Confirm fix " : " 2: [Details] ";

  let hints: KeyHint[];
  let status = `${resolvedTheme.name} · ${border} · bg ${background ? "on" : "off"}`;
  if (overlay?.kind === "fix" || overlay?.kind === "bulk") {
    hints = [
      { key: "y", label: "apply" },
      { key: "n / Esc", label: "cancel" },
    ];
    status = "";
  } else if (overlay?.kind === "help") {
    hints = [
      { key: "? / Esc", label: "close help" },
      { key: "q", label: "quit" },
    ];
    status = "";
  } else if (overlay?.kind === "ruleHelp") {
    hints = [{ key: "? / Esc", label: "close rule help" }];
    status = "";
  } else if (overlay?.kind === "palette") {
    hints = [
      { key: "↑↓", label: "choose" },
      { key: "Enter", label: "run" },
      { key: "Esc", label: "close" },
    ];
    status = "";
  } else if (overlay?.kind === "settings") {
    hints = [
      { key: "↑↓", label: "setting" },
      { key: "←→", label: "change" },
      { key: "s", label: "save" },
      { key: "Esc", label: "cancel" },
    ];
    status = "";
  } else if (searchOpen) {
    hints = [
      { key: "Enter", label: "apply search" },
      { key: "Esc", label: "cancel" },
    ];
    status = "";
  } else {
    hints = [
      { key: "↑↓", label: "move" },
      { key: "Tab", label: "view" },
      { key: ":", label: "commands" },
      { key: "?", label: "help" },
      { key: "q", label: "quit" },
    ];
  }

  // Temporary notices are shown in the Status pane; stats return right after.
  let topNotice: Notice | null = null;
  if (overlay?.kind === "fix" || overlay?.kind === "bulk") {
    if (overlay.error) topNotice = { text: `error: ${overlay.error}`, tone: "error" };
  } else if (!overlay) {
    topNotice = notice;
  }
  const toneFg = (tone: Notice["tone"]) =>
    tone === "success" ? C.green : tone === "warning" ? C.yellow : tone === "error" ? C.red : C.cyan;
  const statusPaneTitle = ` Status · ${truncate(root, Math.max(6, statusPaneWidth - 18))} `;

  const fullOverlay =
    overlay && overlay.kind !== "fix" && overlay.kind !== "bulk" ? overlay : null;
  // Shared list + details layout for the Findings/Files/Variables/Rules views.
  const splitRow = (
    <box flexDirection="row" height={listAreaHeight} backgroundColor={fill(C.bg)}>
      <box
        width={leftWidth}
        height={listAreaHeight}
        flexDirection="column"
        border
        borderStyle={borderMode}
        borderColor={dialogOpen ? C.border : C.borderFocus}
        title={leftTitle}
        titleColor={C.dim}
        backgroundColor={fill(C.panel)}
      >
        <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={fill(C.panel)}>
          <text wrapMode="none" truncate fg={C.faint}>
            {headerText}
          </text>
        </box>
        <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={fill(C.panel)}>
          <text wrapMode="none" fg={C.border}>
            {"─".repeat(Math.max(1, leftInner))}
          </text>
        </box>
        {listLength === 0 ? (
          <box
            flexGrow={1}
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={C.text}>{emptyTitle}</text>
            <text fg={C.dim}>{emptySubtitle}</text>
          </box>
        ) : (
          listRows
        )}
      </box>

      <box width={gap} height={listAreaHeight} backgroundColor={fill(C.bg)} />

      <box
        width={rightWidth}
        height={listAreaHeight}
        flexDirection="column"
        border
        borderStyle={borderMode}
        borderColor={C.border}
        title={rightTitle}
        titleColor={C.dim}
        backgroundColor={fill(C.panel)}
      >
        {visibleDetail.length === 0 ? (
          <box
            flexGrow={1}
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={C.text}>
              {view === "findings"
                ? "Select a finding"
                : view === "files"
                  ? "Select a file"
                  : view === "variables"
                    ? "Select a variable"
                    : "Select a rule"}
            </text>
            <text fg={C.dim}>Use ↑↓ or j k to move.</text>
          </box>
        ) : (
          visibleDetail.map((segments, index) => (
            <box key={index} height={1} paddingLeft={1} paddingRight={1}>
              <text wrapMode="none" truncate fg={C.text}>
                {segments.length === 0
                  ? " "
                  : segments.map((segment, si) => (
                      <span key={si} fg={segment.color ?? C.text}>
                        {segment.text}
                      </span>
                    ))}
              </text>
            </box>
          ))
        )}
        {detailOverflow ? (
          <box height={1} paddingLeft={1} paddingRight={1}>
            <text fg={C.faint}>… {overflowCount} more lines</text>
          </box>
        ) : null}
        {dialogOpen ? (
          <box height={1} justifyContent="flex-end" paddingLeft={1} paddingRight={1}>
            <text wrapMode="none" truncate>
              {dialogOverlay?.busy ? (
                <span fg={C.yellow}>Applying…</span>
              ) : (
                <>
                  <span fg={C.green}>[y]</span>
                  <span fg={C.text}> Apply{"   "}</span>
                  <span fg={C.red}>[n]</span>
                  <span fg={C.text}> Cancel</span>
                </>
              )}
            </text>
          </box>
        ) : null}
      </box>
    </box>
  );

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      {/* Top chrome: two compact bordered panes, like a status/filter bar */}
      <box flexDirection="row" height={3} backgroundColor={fill(C.bg)}>
        <box
          width={filterPaneWidth}
          height={3}
          border
          borderStyle={borderMode}
          borderColor={searchOpen ? C.borderFocus : C.border}
          title={
            searchOpen ? ` Filter · ${VIEW_LABELS[view]} · search ` : ` Filter · ${VIEW_LABELS[view]} `
          }
          titleColor={searchOpen ? C.cyan : C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          {searchOpen ? (
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={C.dim}>{"Search: "}</span>
              <span fg={C.cyan}>{searchDraft}</span>
              <span fg={C.cyan}>▌</span>
            </text>
          ) : (
            <text wrapMode="none" truncate fg={C.text}>
              {filterSegs.map((segment, index) => (
                <span key={`${segment.label}:${index}`}>
                  {index > 0 ? <span fg={C.faint}>{"  "}</span> : null}
                  <span fg={C.dim}>{segment.label}</span>
                  <span fg={segment.color}>{segment.value}</span>
                </span>
              ))}
            </text>
          )}
        </box>
        <box width={1} />
        <box
          width={statusPaneWidth}
          height={3}
          border
          borderStyle={borderMode}
          borderColor={C.border}
          title={statusPaneTitle}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          {searchOpen ? (
            searchDraft.trim().length === 0 ? (
              <text wrapMode="none" truncate fg={C.dim}>
                Type to search · Enter apply · Esc cancel
              </text>
            ) : (
              <text wrapMode="none" truncate fg={C.text}>
                <span fg={C.dim}>{"Matches  "}</span>
                <span fg={searchCounts.findings > 0 ? C.cyan : C.faint}>
                  {pluralize(searchCounts.findings, "finding")}
                </span>
                <span fg={C.faint}>{" · "}</span>
                <span fg={searchCounts.files > 0 ? C.cyan : C.faint}>
                  {pluralize(searchCounts.files, "file")}
                </span>
                <span fg={C.faint}>{" · "}</span>
                <span fg={searchCounts.variables > 0 ? C.cyan : C.faint}>
                  {pluralize(searchCounts.variables, "variable")}
                </span>
                <span fg={C.faint}>{" · "}</span>
                <span fg={searchCounts.rules > 0 ? C.cyan : C.faint}>
                  {pluralize(searchCounts.rules, "rule")}
                </span>
              </text>
            )
          ) : topNotice ? (
            <text wrapMode="none" truncate fg={toneFg(topNotice.tone)}>
              {topNotice.text}
            </text>
          ) : (
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={watching ? C.green : C.faint}>{watching ? "● live" : "○ watch off"}</span>
              <span fg={C.faint}>{" "}</span>
              <span fg={result.summary.errors > 0 ? C.red : C.dim}>
                ✖ {pluralize(result.summary.errors, "error")}
              </span>
              <span fg={C.faint}>{" "}</span>
              <span fg={result.summary.warnings > 0 ? C.yellow : C.dim}>
                ▲ {pluralize(result.summary.warnings, "warning")}
              </span>
              <span fg={C.faint}>{" "}</span>
              <span fg={result.summary.infos > 0 ? C.cyan : C.dim}>
                ● {pluralize(result.summary.infos, "info")}
              </span>
            </text>
          )}
        </box>
      </box>
      <box height={1} backgroundColor={fill(C.bg)} />

      {fullOverlay ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          {fullOverlay.kind === "help" ? (
            <HelpPanel colors={C} fill={fill} border={borderMode} height={mainHeight} configPath={configPath} />
          ) : null}
          {fullOverlay.kind === "ruleHelp" ? (
            <RuleHelpPanel
              colors={C}
              fill={fill}
              border={borderMode}
              height={mainHeight}
              width={width}
              rule={ruleInfoFor(fullOverlay.ruleId)}
            />
          ) : null}
          {fullOverlay.kind === "palette" ? (
            <PalettePanel
              colors={C}
              fill={fill}
              border={borderMode}
              height={mainHeight}
              width={width}
              query={fullOverlay.query}
              items={paletteCommands.map(({ id, label, keys }) => ({ id, label, keys }))}
              index={fullOverlay.index}
            />
          ) : null}
          {fullOverlay.kind === "settings" ? (
            <SettingsPanel
              colors={C}
              fill={fill}
              border={borderMode}
              height={mainHeight}
              row={fullOverlay.row}
              themeName={resolvedTheme.name}
              themeId={themeId}
              borderValue={border}
              background={background}
              configPath={configPath}
            />
          ) : null}
        </box>
      ) : overlay?.kind === "bulk" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <BulkFixPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            titles={overlay.titles}
            busy={overlay.busy}
            error={overlay.error}
          />
        </box>
      ) : view === "overview" && overview ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <OverviewPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            width={width}
            model={overview}
          />
        </box>
      ) : (
        <box flexDirection="column" height={mainHeight} backgroundColor={fill(C.bg)}>
          {splitRow}
        </box>
      )}

      <FooterBar
        colors={C}
        fill={fill}
        brand={`◆ EnvPilot v${result.engineVersion}`}
        hints={hints}
        status={status}
      />
    </box>
  );
}
