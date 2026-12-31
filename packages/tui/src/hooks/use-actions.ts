import { spawnSync } from "node:child_process";
import { resolve as resolvePath } from "node:path";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { CliRenderer } from "@opentui/core";
import { SYSTEM_THEME_ID, nextThemeId, resolveThemeSafe } from "@envpilot/config";
import type {
  AnalysisResult,
  AnalyzeOptions,
  EngineClient,
  EnvGenerateTarget,
  Finding,
  Fix,
  RuleInfo,
} from "@envpilot/engine";
import type { Notice } from "../components";
import { buildCommands } from "../app/commands";
import type { AppCommand, Overlay } from "../app/types";
import {
  buildDiffDetail,
  buildDoctorDetail,
  buildFindingDetail,
  buildGenerateDetail,
  buildRuleHelpDetail,
  buildSyncDetail,
  buildVariableDetail,
  type GenerateTargetInfo,
  type Seg,
} from "../lib/detail";
import { buildEditorCommand } from "../lib/editor";
import { ruleInfoFor } from "../lib/rules";
import { pluralize } from "../lib/text";
import { filterPalette } from "../lib/views";
import type { AppearanceState } from "./use-appearance";
import type { DashboardState } from "./use-dashboard";
import type { NoticeState } from "./use-notice";

export interface ActionsDeps {
  root: string;
  options?: AnalyzeOptions;
  client: EngineClient;
  renderer: CliRenderer;
  width: number;
  result: AnalysisResult | null;
  setResult: Dispatch<SetStateAction<AnalysisResult | null>>;
  catalog: RuleInfo[];
  dashboard: DashboardState;
  appearance: AppearanceState;
  notice: NoticeState;
  onQuit: () => void;
}

function generateTargets(generation: {
  target: string;
  keys: string[];
  targets?: EnvGenerateTarget[];
}): GenerateTargetInfo[] {
  if (generation.targets && generation.targets.length > 0) {
    return generation.targets.map(({ target, keys }) => ({ target, keys }));
  }
  return [{ target: generation.target, keys: generation.keys }];
}

function generateTitle(targets: GenerateTargetInfo[]): string {
  return targets.length === 1
    ? `Generate · ${targets[0]!.target}`
    : `Generate · ${targets.length} files`;
}

export function useAppActions({
  root,
  options,
  client,
  renderer,
  width,
  result,
  setResult,
  catalog,
  dashboard,
  appearance,
  notice,
  onQuit,
}: ActionsDeps) {
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const { colors: C, themeId, background, border, systemMode, terminalPalette } = appearance;
  const { setThemeId, setBackground, setBorder } = appearance;
  const { setNotice, setInfo, setGood, setWarn, setBad } = notice;
  const {
    activePane,
    search,
    selectedFixes,
    findings,
    currentFinding,
    currentVariable,
    currentFile,
    currentRule,
    setActivePane,
    setSelected,
    setSelectedFixes,
    setFileFilter,
    setRuleFilter,
    setSearchDraft,
    setSearchOpen,
    clearFilters,
    cycleFilters,
    cycleSort,
    cyclePane,
  } = dashboard;

  const toggleBackground = () => {
    const next = !background;
    setBackground(next);
    setInfo(next ? "Background: on" : "Background: off (transparent terminal)");
  };

  const cycleBorder = () => {
    const next = border === "rounded" ? "straight" : "rounded";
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

  const refresh = async () => {
    setNotice({ text: "Refreshing…", tone: "info" });
    try {
      const fresh = await client.analyze(root, options);
      setResult(fresh);
      setNotice({ text: "Updated", tone: "success" });
    } catch (err) {
      setNotice({
        text: `Error: ${err instanceof Error ? err.message : String(err)}`,
        tone: "error",
      });
    }
  };

  const openPrimaryAction = () => {
    if (!result) return;
    if (activePane === "coverage") return;
    if (activePane === "findings" && currentFinding) {
      const fix = result.fixes.find((candidate) => candidate.id === currentFinding.fixId);
      setNotice(null);
      if (fix) {
        setOverlay({ kind: "fix", fixId: fix.id, busy: false });
      } else {
        setOverlay({
          kind: "details",
          title: `Finding · ${currentFinding.rule}`,
          lines: buildFindingDetail(
            currentFinding,
            undefined,
            root,
            Math.max(24, width - 4),
            false,
            C,
          ),
        });
      }
      return;
    }
    if (activePane === "variables" && currentVariable) {
      setNotice(null);
      setOverlay({
        kind: "details",
        title: `Variable · ${currentVariable.name}${currentVariable.project ? ` (${currentVariable.project})` : ""}`,
        lines: buildVariableDetail(currentVariable, findings, Math.max(24, width - 4), C),
      });
      return;
    }
    if (activePane === "files" && currentFile) {
      setFileFilter(currentFile.path);
      setRuleFilter(null);
      setActivePane("findings");
      setSelected(0);
      setNotice(null);
      return;
    }
    if (activePane === "rules" && currentRule) {
      setRuleFilter(currentRule.id);
      setFileFilter(null);
      setActivePane("findings");
      setSelected(0);
      setNotice(null);
    }
  };

  const applyFixDialog = async () => {
    if (overlay?.kind !== "fix" || overlay.busy) return;
    const current = overlay;
    setOverlay({ ...current, busy: true, error: undefined });
    try {
      const response = await client.applyFixes(root, [current.fixId], true, options);
      setResult(response.result);
      setOverlay(null);
      const outcome = response.outcome;
      if (outcome.errors.length > 0) {
        setBad(`Error: ${outcome.errors[0]}`);
      } else {
        setGood(
          `Applied: ${outcome.files.join(", ") || "—"}${outcome.backupDir ? " · backup created" : ""}`,
        );
      }
    } catch (err) {
      setOverlay({
        ...current,
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const openBulkApply = () => {
    if (!result) return;
    setNotice(null);
    const selectedIds = [...selectedFixes].filter((id) =>
      result.fixes.some((fix) => fix.id === id),
    );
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
      const response = await client.applyFixes(root, current.ids, true, options);
      setResult(response.result);
      setSelectedFixes(new Set());
      setOverlay(null);
      const outcome = response.outcome;
      if (outcome.errors.length > 0) {
        setBad(`Error: ${outcome.errors[0]}`);
      } else {
        setGood(
          `Applied ${outcome.applied} ${outcome.applied === 1 ? "fix" : "fixes"}: ${outcome.files.join(", ") || "—"}${outcome.backupDir ? " · backup created" : ""}`,
        );
      }
    } catch (err) {
      setOverlay({
        ...current,
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      });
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
        ? `${next.size} ${next.size === 1 ? "fix" : "fixes"} selected — press a to apply`
        : "Fix selection cleared",
    );
  };

  const ignoreSelected = async () => {
    let rule: string | undefined;
    let variable: string | undefined;
    let project: string | undefined;
    if (activePane === "findings" && currentFinding) {
      rule = currentFinding.rule;
      variable = currentFinding.variable;
      project = currentFinding.project;
    } else if (activePane === "rules" && currentRule) {
      rule = currentRule.id;
    }
    if (!rule) {
      setWarn("Select a finding or a rule to ignore");
      return;
    }
    setInfo("Updating ignore list…");
    try {
      const outcome = await client.ignoreRule(root, rule, variable, project);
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
    if (activePane === "findings" && currentFinding) {
      file = currentFinding.file;
      line = currentFinding.line;
    } else if (activePane === "files" && currentFile) {
      file = currentFile.path;
    } else if (activePane === "variables" && currentVariable) {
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

  const runDoctor = async () => {
    setNotice({ text: "Running doctor…", tone: "info" });
    try {
      const report = await client.doctor(root);
      setNotice(null);
      setOverlay({
        kind: "details",
        title: "Project doctor",
        lines: buildDoctorDetail(report, Math.max(24, width - 4), C),
      });
    } catch (err) {
      setBad(`Doctor failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const previewGenerate = async () => {
    setNotice({ text: "Checking .env.example…", tone: "info" });
    try {
      const response = await client.generateExample(root, false);
      const { generation } = response;
      const targets = generateTargets(generation);
      if (targets.every((target) => target.keys.length === 0)) {
        setGood(`No missing keys — ${targets[0]!.target} is up to date`);
        return;
      }
      setNotice(null);
      setOverlay({
        kind: "details",
        title: generateTitle(targets),
        lines: buildGenerateDetail(targets, Math.max(24, width - 4), C, "preview"),
      });
    } catch (err) {
      setBad(`Generate failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const openGenerateDialog = async () => {
    setNotice({ text: "Checking .env.example…", tone: "info" });
    try {
      const response = await client.generateExample(root, false);
      const { generation } = response;
      const targets = generateTargets(generation);
      if (targets.every((target) => target.keys.length === 0)) {
        setGood(`No missing keys — ${targets[0]!.target} is up to date`);
        return;
      }
      setResult(response.result);
      setNotice(null);
      setOverlay({
        kind: "generate",
        targets,
        busy: false,
        base: response.result,
      });
    } catch (err) {
      setBad(`Generate failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const envPaths = () => ({
    example: resolvePath(root, ".env.example"),
    local: resolvePath(root, ".env.local"),
  });

  const previewSync = async () => {
    setNotice({ text: "Checking sync…", tone: "info" });
    try {
      const { example, local } = envPaths();
      const response = await client.syncEnv(example, local, false);
      if (response.keys.length === 0) {
        setGood("Already in sync");
        return;
      }
      setNotice(null);
      setOverlay({
        kind: "details",
        title: "Sync preview · .env.local",
        lines: buildSyncDetail(
          ".env.example",
          ".env.local",
          response.keys,
          Math.max(24, width - 4),
          C,
          "preview",
        ),
      });
    } catch (err) {
      setBad(`Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const openSyncDialog = async () => {
    setNotice({ text: "Checking sync…", tone: "info" });
    if (!result) return;
    try {
      const { example, local } = envPaths();
      const response = await client.syncEnv(example, local, false);
      if (response.keys.length === 0) {
        setGood("Already in sync");
        return;
      }
      setNotice(null);
      setOverlay({
        kind: "sync",
        source: ".env.example",
        target: ".env.local",
        keys: response.keys,
        busy: false,
        base: result,
      });
    } catch (err) {
      setBad(`Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const applySyncDialog = async () => {
    if (overlay?.kind !== "sync" || overlay.busy) return;
    const current = overlay;
    setOverlay({ ...current, busy: true, error: undefined });
    try {
      const { example, local } = envPaths();
      const response = await client.syncEnv(example, local, true);
      const fresh = await client.analyze(root, options);
      setResult(fresh);
      setOverlay(null);
      setGood(
        `Synced ${pluralize(response.keys.length, "key")} to ${current.target}${response.backupDir ? " · backup created" : ""}`,
      );
    } catch (err) {
      setOverlay({
        ...current,
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const showDiff = async () => {
    setNotice({ text: "Comparing env files…", tone: "info" });
    try {
      const { example, local } = envPaths();
      const response = await client.diffEnv(example, local);
      setNotice(null);
      setOverlay({
        kind: "details",
        title: "Env diff · .env.example ↔ .env.local",
        lines: buildDiffDetail(response, Math.max(24, width - 4), C),
      });
    } catch (err) {
      setBad(`Diff failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const applyGenerateDialog = async () => {
    if (overlay?.kind !== "generate" || overlay.busy) return;
    const current = overlay;
    setOverlay({ ...current, busy: true, error: undefined });
    try {
      const response = await client.generateExample(root, true);
      const { generation } = response;
      const targets = generation.targets?.length
        ? generation.targets
        : [
            {
              target: generation.target,
              keys: generation.keys,
              written: generation.written,
              ...(generation.backupDir ? { backupDir: generation.backupDir } : {}),
            },
          ];
      const totalKeys = targets.reduce((sum, target) => sum + target.keys.length, 0);
      const backup = targets.some((target) => Boolean(target.backupDir));
      setResult(response.result);
      setOverlay(null);
      if (totalKeys === 0) {
        setGood(`${targets[0]!.target} is already up to date`);
      } else if (targets.length === 1) {
        setGood(
          `Added ${pluralize(totalKeys, "key")} to ${targets[0]!.target}${backup ? " · backup created" : ""}`,
        );
      } else {
        setGood(
          `Added ${pluralize(totalKeys, "key")} across ${targets.length} files${backup ? " · backups created" : ""}`,
        );
      }
    } catch (err) {
      setOverlay({
        ...current,
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      });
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

  const openRuleHelp = () => {
    let target: string | undefined;
    if (!target && activePane === "findings" && currentFinding) target = currentFinding.rule;
    if (!target && activePane === "rules" && currentRule) target = currentRule.id;
    if (!target && activePane === "variables" && currentVariable) {
      target = findings.find((finding) => finding.variable === currentVariable.name)?.rule;
    }
    if (!target) {
      setWarn("Select a finding or rule for rule help");
      return;
    }
    setNotice(null);
    const info = ruleInfoFor(catalog, target);
    setOverlay({
      kind: "details",
      title: `Rule help · ${info.id}`,
      lines: buildRuleHelpDetail(info, Math.max(24, width - 4), C),
    });
  };

  // Close fix confirmation dialogs when the underlying fixes changed on disk.
  useEffect(() => {
    if (!overlay || !result) return;
    if ((overlay.kind === "fix" || overlay.kind === "bulk") && overlay.busy) return;
    if (overlay.kind === "fix" && !result.fixes.some((fix) => fix.id === overlay.fixId)) {
      // Close stale dialogs when a watcher refresh removed the underlying fix.
      // oxlint-disable-next-line react/set-state-in-effect
      setOverlay(null);
      setNotice({ text: "Files changed — this fix is no longer available", tone: "warning" });
    } else if (
      overlay.kind === "bulk" &&
      overlay.ids.some((id) => !result.fixes.some((fix) => fix.id === id))
    ) {
      // oxlint-disable-next-line react/set-state-in-effect
      setOverlay(null);
      setNotice({
        text: "Files changed — selected fixes are no longer available",
        tone: "warning",
      });
    } else if (overlay.kind === "generate" && overlay.base !== result) {
      // oxlint-disable-next-line react/set-state-in-effect
      setOverlay(null);
      setNotice({
        text: "Files changed — review the .env.example additions again",
        tone: "warning",
      });
    } else if (overlay.kind === "sync" && overlay.base !== result) {
      // oxlint-disable-next-line react/set-state-in-effect
      setOverlay(null);
      setNotice({
        text: "Files changed — review the sync additions again",
        tone: "warning",
      });
    }
  }, [overlay, result, setNotice]);

  const commands: AppCommand[] = result
    ? buildCommands({
        cyclePane,
        openSearch: () => {
          setSearchDraft(search);
          setSearchOpen(true);
        },
        cycleFilters,
        cycleSort,
        clearFilters,
        openSettings,
        toggleBackground,
        cycleBorder,
        nextTheme: () => applyTheme(nextThemeId(themeId)),
        refresh: () => {
          setOverlay(null);
          void refresh();
        },
        applySelectedFixes: () => {
          setOverlay(null);
          openBulkApply();
        },
        openShortcuts: () => setOverlay({ kind: "help" }),
        openRuleHelp,
        openDoctor: () => {
          setOverlay(null);
          void runDoctor();
        },
        previewGenerate: () => {
          setOverlay(null);
          void previewGenerate();
        },
        openGenerateDialog: () => {
          setOverlay(null);
          void openGenerateDialog();
        },
        previewSync: () => {
          setOverlay(null);
          void previewSync();
        },
        openSyncDialog: () => {
          setOverlay(null);
          void openSyncDialog();
        },
        showDiff: () => {
          setOverlay(null);
          void showDiff();
        },
        ignoreSelected: () => {
          setOverlay(null);
          void ignoreSelected();
        },
        openInEditor: () => {
          setOverlay(null);
          void openInEditor();
        },
        quit: onQuit,
      })
    : [];
  const paletteCommands = overlay?.kind === "palette" ? filterPalette(commands, overlay.query) : [];

  const dialogOverlay = overlay?.kind === "fix" ? overlay : null;
  const dialogFix: Fix | undefined =
    dialogOverlay && result
      ? result.fixes.find((fix) => fix.id === dialogOverlay.fixId)
      : currentFinding?.fixId
        ? result?.fixes.find((fix) => fix.id === currentFinding.fixId)
        : undefined;
  const dialogFinding =
    dialogOverlay && result
      ? findings.find((finding) => finding.fixId === dialogOverlay.fixId)
      : undefined;
  const fixFinding: Finding | undefined =
    overlay?.kind === "fix" && dialogFix
      ? (dialogFinding ?? {
          rule: dialogFix.rule,
          severity: "warning",
          message: dialogFix.title,
          file: dialogFix.file,
          line: dialogFix.line,
          fixId: dialogFix.id,
        })
      : undefined;
  const fixActionLine: Seg[] =
    overlay?.kind === "fix" && overlay.busy
      ? [{ text: "Applying…", color: C.yellow }]
      : [
          { text: "[y]", color: C.green },
          { text: " Apply   ", color: C.text },
          { text: "[n]", color: C.red },
          { text: " Cancel", color: C.text },
        ];
  const fixLines: Seg[][] | null =
    fixFinding && dialogFix
      ? [
          ...buildFindingDetail(fixFinding, dialogFix, root, Math.max(24, width - 4), true, C),
          [],
          fixActionLine,
        ]
      : null;

  const generateLines: Seg[][] | null =
    overlay?.kind === "generate"
      ? [
          ...buildGenerateDetail(overlay.targets, Math.max(24, width - 4), C, "confirm"),
          [],
          overlay.busy
            ? [{ text: "Writing…", color: C.yellow }]
            : [
                { text: "[y]", color: C.green },
                { text: " Add   ", color: C.text },
                { text: "[n]", color: C.red },
                { text: " Cancel", color: C.text },
              ],
        ]
      : null;

  const syncLines: Seg[][] | null =
    overlay?.kind === "sync"
      ? [
          ...buildSyncDetail(
            overlay.source,
            overlay.target,
            overlay.keys,
            Math.max(24, width - 4),
            C,
            "confirm",
          ),
          [],
          overlay.busy
            ? [{ text: "Syncing…", color: C.yellow }]
            : [
                { text: "[y]", color: C.green },
                { text: " Sync   ", color: C.text },
                { text: "[n]", color: C.red },
                { text: " Cancel", color: C.text },
              ],
        ]
      : null;

  return {
    overlay,
    setOverlay,
    fixLines,
    generateLines,
    syncLines,
    commands,
    paletteCommands,
    toggleBackground,
    cycleBorder,
    applyTheme,
    refresh,
    openPrimaryAction,
    applyFixDialog,
    applyGenerateDialog,
    applySyncDialog,
    openBulkApply,
    applyBulk,
    toggleSelectFix,
    ignoreSelected,
    openInEditor,
    openSettings,
    openPalette,
    openRuleHelp,
  };
}

export type ActionsState = ReturnType<typeof useAppActions>;
