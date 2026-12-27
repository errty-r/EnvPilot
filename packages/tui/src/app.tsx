import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CliRenderEvents } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import {
  SYSTEM_THEME_ID,
  detectSystemMode,
  isUsableTerminalPalette,
  nextThemeId,
  resolveSystemMode,
  resolveThemeSafe,
  type BorderStyle as UiBorderStyle,
  type TerminalPalette,
  type ThemeColors,
  type ThemeMode,
  type UiConfig,
} from "@envpilot/config";
import {
  formatValueType,
  type AnalysisResult,
  type EngineClient,
  type Finding,
  type Fix,
  type Severity,
} from "@envpilot/engine";
import {
  FooterBar,
  HelpPanel,
  SummaryBar,
  TopBar,
  borderStyleFor,
  listColumnHeader,
  type KeyHint,
  type Notice,
} from "./components";
import {
  buildFindingDetail,
  buildVariableDetail,
  severityColor,
  severityIcon,
} from "./lib/detail";
import { padEnd, truncate, wrapText } from "./lib/text";

type View = "findings" | "variables";
type Filter = "all" | Severity;

interface DialogState {
  fixId: string;
  busy: boolean;
  error?: string;
}

const FILTERS: Filter[] = ["all", "error", "warning", "info"];
const MIN_WIDTH = 64;
const MIN_HEIGHT = 18;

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

  // Navigation state.
  const [view, setView] = useState<View>("findings");
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(
    warnings[0] ? { text: warnings[0], tone: "warning" } : null,
  );

  // Appearance state. Theme/background/border switches are session-only;
  // persistence lives in the TOML config file.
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

  // Terminal palette + theme mode detection, the same way OpenCode's TUI does it:
  // read the terminal palette (OSC 4/10/11), listen for palette/theme updates,
  // and derive the system theme from the terminal's own colors.
  useEffect(() => {
    let cancelled = false;
    const applyPalette = (colors: TerminalPalette | null | undefined) => {
      if (cancelled || !colors) return;
      if (isUsableTerminalPalette(colors)) {
        setTerminalPalette(colors);
      }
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
        .catch(() => {
          // Terminal did not answer OSC palette queries; fall back to mode detection.
        });
    } catch {
      // Renderer cannot query the palette right now (e.g. suspended).
    }
    void renderer
      .waitForThemeMode(300)
      .then((mode) => {
        if (!cancelled && (mode === "dark" || mode === "light")) setRendererMode(mode);
      })
      .catch(() => {
        // Terminal does not report its theme mode.
      });
    return () => {
      cancelled = true;
      renderer.off(CliRenderEvents.PALETTE, onPalette);
      renderer.off(CliRenderEvents.THEME_MODE, onThemeMode);
    };
  }, [renderer]);

  // Initial load + live updates from the engine watcher.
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

  const findings = useMemo(() => result?.findings ?? [], [result]);
  const filteredFindings = useMemo(
    () => (filter === "all" ? findings : findings.filter((f) => f.severity === filter)),
    [findings, filter],
  );
  const variables = useMemo(() => result?.variables ?? [], [result]);
  const listLength = view === "findings" ? filteredFindings.length : variables.length;

  useEffect(() => {
    setSelected((s) => Math.min(s, Math.max(0, listLength - 1)));
  }, [listLength, view, filter]);

  // If files changed underneath an open confirmation, close it instead of
  // applying a stale fix.
  useEffect(() => {
    if (dialog && !dialog.busy && result && !result.fixes.some((f) => f.id === dialog.fixId)) {
      setDialog(null);
      setNotice({ text: "Files changed — this fix is no longer available", tone: "warning" });
    }
  }, [dialog, result]);

  const currentFinding = view === "findings" ? filteredFindings[selected] : undefined;
  const currentVariable = view === "variables" ? variables[selected] : undefined;
  const dialogFinding = dialog && result ? findings.find((f) => f.fixId === dialog.fixId) : undefined;
  const currentFix: Fix | undefined =
    dialog && result
      ? result.fixes.find((f) => f.id === dialog.fixId)
      : currentFinding?.fixId
        ? result?.fixes.find((f) => f.id === currentFinding.fixId)
        : undefined;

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

  const applyDialog = useCallback(async () => {
    if (!dialog) return;
    const current = dialog;
    setDialog({ ...current, busy: true, error: undefined });
    try {
      const response = await client.applyFixes(root, [current.fixId], true);
      setResult(response.result);
      setDialog(null);
      const outcome = response.outcome;
      if (outcome.errors.length > 0) {
        setNotice({ text: `Error: ${outcome.errors[0]}`, tone: "error" });
      } else {
        setNotice({
          text: `Applied: ${outcome.files.join(", ") || "—"}${outcome.backupDir ? " · backup created" : ""}`,
          tone: "success",
        });
      }
    } catch (err) {
      setDialog({
        ...current,
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, [client, root, dialog]);

  const openFix = useCallback(() => {
    if (view !== "findings" || !currentFinding || !resultRef.current) return;
    const fix = resultRef.current.fixes.find((f) => f.id === currentFinding.fixId);
    if (!fix) {
      setNotice({ text: "No automatic fix for this finding", tone: "warning" });
      return;
    }
    setDialog({ fixId: fix.id, busy: false });
  }, [view, currentFinding]);

  useKeyboard((key) => {
    const name = key.name;
    const helpKey = name === "?" || (name === "/" && key.shift);

    if (error && !result) {
      if (name === "q" || (key.ctrl && name === "c")) onQuit();
      else if (name === "r") {
        setError(null);
        setRetry((n) => n + 1);
      }
      return;
    }

    if (dialog) {
      if (name === "y" && !dialog.busy) void applyDialog();
      else if ((name === "n" || name === "escape") && !dialog.busy) setDialog(null);
      return;
    }

    if (helpOpen) {
      if (name === "escape" || helpKey) {
        setHelpOpen(false);
        setNotice(null);
      } else if (name === "q" || (key.ctrl && name === "c")) {
        onQuit();
      }
      return;
    }

    if (name === "q" || (key.ctrl && name === "c")) {
      onQuit();
      return;
    }
    if (helpKey) {
      setHelpOpen(true);
      setNotice(null);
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
    } else if (name === "tab") {
      setView((v) => (v === "findings" ? "variables" : "findings"));
      setSelected(0);
      setNotice(null);
    } else if (name === "f") {
      if (view === "findings") {
        const next = FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length] ?? "all";
        setFilter(next);
        setSelected(0);
        setNotice(null);
      }
    } else if (name === "t") {
      const next = nextThemeId(themeId);
      setThemeId(next);
      const label = resolveThemeSafe(next, systemMode, terminalPalette).name;
      setNotice({
        text: next === SYSTEM_THEME_ID ? `Theme: ${label} (follows terminal)` : `Theme: ${label}`,
        tone: "info",
      });
    } else if (name === "b") {
      const next = !background;
      setBackground(next);
      setNotice({
        text: next ? "Background: on" : "Background: off (transparent terminal)",
        tone: "info",
      });
    } else if (name === "s") {
      const next: UiBorderStyle = border === "rounded" ? "straight" : "rounded";
      setBorder(next);
      setNotice({ text: `Border: ${next}`, tone: "info" });
    } else if (name === "r") {
      void refresh();
    } else if (name === "return" || name === "enter") {
      openFix();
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
          paddingLeft={2}
          paddingRight={2}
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
        <box flexGrow={1} flexDirection="column" alignItems="center" justifyContent="center" paddingLeft={2} paddingRight={2}>
          <text fg={C.cyan}>◆</text>
          <text fg={C.text}>Analyzing project…</text>
          <text fg={C.dim}>{truncate(root, Math.max(10, width - 6))}</text>
        </box>
      </box>
    );
  }

  // ---- layout numbers -------------------------------------------------------
  const mainHeight = Math.max(1, height - 5);
  const panelContentHeight = Math.max(1, mainHeight - 2);
  const visibleRows = Math.max(1, panelContentHeight - 2);
  const detailRows = panelContentHeight;
  const gap = 1;
  const availableWidth = Math.max(1, width - 2 - gap);
  const leftWidth = Math.max(30, Math.min(Math.floor((availableWidth * 0.58)), availableWidth - 24));
  const rightWidth = Math.max(22, availableWidth - leftWidth);
  const leftInner = Math.max(8, leftWidth - 6);
  const rightInner = Math.max(8, rightWidth - 6);
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(visibleRows / 2), Math.max(0, listLength - visibleRows)),
  );
  const nameWidth = Math.max(10, Math.min(22, leftInner - 2 - 1 - 15 - 1 - 10));

  // ---- list rows ------------------------------------------------------------
  const listRows: ReactNode[] = [];
  if (view === "findings") {
    const varWidth = 15;
    const ruleWidth = 15;
    filteredFindings.slice(start, start + visibleRows).forEach((f, i) => {
      const index = start + i;
      const isSel = index === selected;
      listRows.push(
        <box
          key={`${f.rule}:${f.variable ?? ""}:${index}`}
          height={1}
          width="100%"
          paddingLeft={2}
          paddingRight={2}
          backgroundColor={isSel ? fill(C.selected) : undefined}
        >
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={isSel ? C.cyan : undefined}>{isSel ? "▸ " : "  "}</span>
            <span fg={severityColor(C, f.severity)}>{severityIcon(f.severity)} </span>
            <span fg={C.text}>{padEnd(truncate(f.variable ?? "—", varWidth - 1), varWidth)} </span>
            <span fg={C.blue}>{padEnd(truncate(f.rule, ruleWidth - 1), ruleWidth)} </span>
            <span fg={C.dim}>{shortLocation(f)}</span>
          </text>
        </box>,
      );
    });
  } else {
    variables.slice(start, start + visibleRows).forEach((v, i) => {
      const index = start + i;
      const isSel = index === selected;
      const dots = [v.presence.example, v.presence.local, v.presence.ci, v.presence.compose, v.presence.code];
      listRows.push(
        <box
          key={`${v.name}:${index}`}
          height={1}
          width="100%"
          paddingLeft={2}
          paddingRight={2}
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
  }

  // ---- detail lines ---------------------------------------------------------
  let detailLines = [] as ReturnType<typeof buildFindingDetail>;
  if (dialog && currentFix) {
    detailLines = buildFindingDetail(
      dialogFinding ?? {
        rule: currentFix.rule,
        severity: "warning",
        message: currentFix.title,
        file: currentFix.file,
        line: currentFix.line,
        fixId: currentFix.id,
      },
      currentFix,
      root,
      rightInner,
      true,
      C,
    );
  } else if (view === "findings" && currentFinding) {
    detailLines = buildFindingDetail(currentFinding, currentFix, root, rightInner, false, C);
  } else if (view === "variables" && currentVariable) {
    detailLines = buildVariableDetail(currentVariable, findings, rightInner, C);
  }

  const detailCapacity = Math.max(1, detailRows - (dialog ? 1 : 0));
  const detailOverflow = detailLines.length > detailCapacity;
  const visibleDetail = detailOverflow
    ? detailLines.slice(0, Math.max(0, detailCapacity - 1))
    : detailLines;
  const overflowCount = detailOverflow ? detailLines.length - Math.max(0, detailCapacity - 1) : 0;

  // ---- empty states ---------------------------------------------------------
  const emptyTitle =
    view === "findings"
      ? filter === "all"
        ? "No findings"
        : `No ${filter} findings`
      : "No variables found";
  const emptySubtitle =
    view === "findings"
      ? filter === "all"
        ? "Configuration looks healthy."
        : "Press f to change the filter."
      : "Add .env.example or env reads to get started.";

  // ---- titles, summary notice, footer --------------------------------------
  const leftTitle =
    view === "findings"
      ? ` Findings · ${filteredFindings.length}${filter !== "all" ? ` · ${filter}` : ""} `
      : ` Variables · ${variables.length} `;
  const rightTitle = dialog ? " Confirm fix " : view === "findings" ? " Finding " : " Variable ";

  const summaryNotice: Notice | null = dialog?.error
    ? { text: `error: ${dialog.error}`, tone: "error" }
    : notice;

  let hints: KeyHint[];
  let status = "";
  if (dialog) {
    hints = [
      { key: "y", label: "apply" },
      { key: "n / Esc", label: "cancel" },
    ];
  } else if (helpOpen) {
    hints = [
      { key: "? / Esc", label: "close help" },
      { key: "q", label: "quit" },
    ];
  } else {
    hints = [
      { key: "↑↓", label: "move" },
      { key: "Tab", label: "view" },
      { key: "Enter", label: "fix" },
      { key: "?", label: "help" },
      { key: "q", label: "quit" },
    ];
    status = `${resolvedTheme.name} · ${border} · bg ${background ? "on" : "off"}`;
  }

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      <TopBar
        colors={C}
        fill={fill}
        root={root}
        version={result.engineVersion}
        watching={watching}
        width={width}
      />
      <SummaryBar colors={C} fill={fill} summary={result.summary} notice={summaryNotice} width={width} />
      <box height={1} backgroundColor={fill(C.bg)} />

      {helpOpen ? (
        <box
          flexDirection="row"
          height={mainHeight}
          paddingLeft={1}
          paddingRight={1}
          marginBottom={1}
          backgroundColor={fill(C.bg)}
        >
          <HelpPanel colors={C} fill={fill} border={borderMode} height={mainHeight} configPath={configPath} />
        </box>
      ) : (
        <box
          flexDirection="row"
          height={mainHeight}
          paddingLeft={1}
          paddingRight={1}
          marginBottom={1}
          backgroundColor={fill(C.bg)}
        >
          <box
            width={leftWidth}
            height={mainHeight}
            flexDirection="column"
            border
            borderStyle={borderMode}
            borderColor={dialog ? C.border : C.borderFocus}
            title={leftTitle}
            titleColor={C.dim}
            backgroundColor={fill(C.panel)}
          >
            <box height={1} paddingLeft={2} paddingRight={2} backgroundColor={fill(C.panel)}>
              <text wrapMode="none" truncate fg={C.faint}>
                {listColumnHeader(view, nameWidth)}
              </text>
            </box>
            <box height={1} paddingLeft={2} paddingRight={2} backgroundColor={fill(C.panel)}>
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
                paddingLeft={2}
                paddingRight={2}
              >
                <text fg={C.text}>{emptyTitle}</text>
                <text fg={C.dim}>{emptySubtitle}</text>
              </box>
            ) : (
              listRows
            )}
          </box>

          <box width={gap} height={mainHeight} backgroundColor={fill(C.bg)} />

          <box
            width={rightWidth}
            height={mainHeight}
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
                paddingLeft={2}
                paddingRight={2}
              >
                <text fg={C.text}>
                  {view === "findings" ? "Select a finding" : "Select a variable"}
                </text>
                <text fg={C.dim}>Use ↑↓ or j k to move.</text>
              </box>
            ) : (
              visibleDetail.map((segments, index) => (
                <box key={index} height={1} paddingLeft={2} paddingRight={2}>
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
              <box height={1} paddingLeft={2} paddingRight={2}>
                <text fg={C.faint}>… {overflowCount} more lines</text>
              </box>
            ) : null}
            {dialog ? (
              <box height={1} justifyContent="flex-end" paddingLeft={2} paddingRight={2}>
                <text wrapMode="none" truncate>
                  {dialog.busy ? (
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
      )}

      <FooterBar colors={C} fill={fill} hints={hints} status={status} />
    </box>
  );
}
