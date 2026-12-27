import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CliRenderEvents } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import {
  SYSTEM_THEME_ID,
  detectSystemMode,
  nextThemeId,
  resolveThemeSafe,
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
  type VariableReport,
} from "@envpilot/engine";

type View = "findings" | "variables";
type Filter = "all" | Severity;

interface DialogState {
  fixId: string;
  busy: boolean;
  error?: string;
}

interface Seg {
  text: string;
  color?: string;
}

const FILTERS: Filter[] = ["all", "error", "warning", "info"];

function severityColor(colors: ThemeColors, severity: Severity): string {
  return severity === "error" ? colors.red : severity === "warning" ? colors.yellow : colors.cyan;
}

function severityIcon(severity: Severity): string {
  return severity === "error" ? "✖" : severity === "warning" ? "▲" : "●";
}

function cut(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max === 1) return "…";
  return `${text.slice(0, max - 1)}…`;
}

function wrap(text: string, width: number): string[] {
  const w = Math.max(8, width);
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      if (!word) continue;
      if (line.length === 0) {
        line = word;
      } else if (line.length + 1 + word.length <= w) {
        line += ` ${word}`;
      } else {
        out.push(line);
        line = word;
      }
      while (line.length > w) {
        out.push(line.slice(0, w));
        line = line.slice(w);
      }
    }
    if (line.length > 0) out.push(line);
  }
  return out;
}

function pushWrapped(out: Seg[][], text: string, width: number, color?: string, prefix = "") {
  const lines = wrap(text, Math.max(8, width - prefix.length));
  lines.forEach((line, idx) => {
    out.push([{ text: idx === 0 ? `${prefix}${line}` : `${" ".repeat(prefix.length)}${line}`, color }]);
  });
}

function presenceSymbol(present: boolean): string {
  return present ? "●" : "·";
}

function presenceColor(colors: ThemeColors, present: boolean): string {
  return present ? colors.green : colors.faint;
}

function shortLocation(finding: Finding): string {
  if (!finding.file) return "project";
  if (finding.line === undefined) return finding.file;
  return `${finding.file}:${finding.line}`;
}

function previewEdits(root: string, fix: Fix, width: number, colors: ThemeColors, out: Seg[][]) {
  let content = "";
  try {
    content = readFileSync(join(root, fix.file), "utf8");
  } catch {
    // File vanished between analysis and render; skip preview.
  }
  const usable = Math.max(8, width - 3);
  for (const edit of fix.edits) {
    const removed = content.slice(edit.start, edit.end);
    for (const line of removed.split("\n")) {
      if (line.length === 0) continue;
      for (const [i, part] of wrap(line, usable).entries()) {
        out.push([{ text: `${i === 0 ? "- " : "  "}${part}`, color: colors.red }]);
      }
    }
    for (const line of edit.newText.split("\n")) {
      if (line.length === 0) continue;
      for (const [i, part] of wrap(line, usable).entries()) {
        out.push([{ text: `${i === 0 ? "+ " : "  "}${part}`, color: colors.green }]);
      }
    }
  }
}

function buildFindingDetail(
  finding: Finding,
  fix: Fix | undefined,
  root: string,
  width: number,
  dialogActive: boolean,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([
    { text: `${severityIcon(finding.severity)} `, color: severityColor(colors, finding.severity) },
    { text: finding.severity, color: severityColor(colors, finding.severity) },
    { text: `  ${finding.rule}`, color: colors.blue },
  ]);
  out.push([]);
  pushWrapped(out, finding.message, width, colors.text);
  if (finding.variable) pushWrapped(out, `Variable: ${finding.variable}`, width, colors.cyan);
  out.push([
    {
      text: `File: ${shortLocation(finding)}${finding.column !== undefined ? `:${finding.column}` : ""}`,
      color: colors.dim,
    },
  ]);
  if (finding.source) out.push([{ text: `Source: ${finding.source}`, color: colors.dim }]);
  if (finding.hint) {
    out.push([]);
    pushWrapped(out, finding.hint, width, colors.dim, "↳ ");
  }
  if (fix) {
    out.push([]);
    out.push([
      { text: "Fix ", color: colors.green },
      { text: fix.safety === "safe" ? "[safe]" : "[review]", color: fix.safety === "safe" ? colors.green : colors.yellow },
    ]);
    pushWrapped(out, fix.title, width, colors.text);
    out.push([]);
    previewEdits(root, fix, width, colors, out);
    if (dialogActive) {
      out.push([]);
      out.push([{ text: "Apply this fix?", color: colors.yellow }]);
      out.push([
        { text: "[y]", color: colors.green },
        { text: " yes   ", color: colors.text },
        { text: "[n]", color: colors.red },
        { text: " no", color: colors.text },
      ]);
    }
  }
  return out;
}

function buildVariableDetail(variable: VariableReport, findings: Finding[], width: number, colors: ThemeColors): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: variable.name, color: colors.cyan }]);
  const typeLabel = formatValueType(variable.valueType);
  out.push([
    { text: `Type: ${typeLabel}`, color: colors.text },
    ...(variable.typeSource ? [{ text: ` (${variable.typeSource})`, color: colors.dim }] : []),
  ]);
  out.push([]);
  const p = variable.presence;
  const presenceEntries: Array<[string, boolean]> = [
    ["example", p.example],
    ["local", p.local],
    ["CI", p.ci],
    ["Compose", p.compose],
    ["code", p.code],
  ];
  const presenceSegs: Seg[] = [{ text: "Presence: ", color: colors.dim }];
  presenceEntries.forEach(([label, present], idx) => {
    presenceSegs.push({ text: `${label} `, color: colors.dim });
    presenceSegs.push({
      text: `${presenceSymbol(present)}${idx < presenceEntries.length - 1 ? "  " : ""}`,
      color: presenceColor(colors, present),
    });
  });
  out.push(presenceSegs);
  out.push([]);

  out.push([{ text: `Declarations (${variable.occurrences.length})`, color: colors.dim }]);
  if (variable.occurrences.length === 0) {
    out.push([{ text: "  none", color: colors.faint }]);
  }
  for (const occ of variable.occurrences) {
    const where = `${occ.file}:${occ.line}`;
    let valueText: string;
    if (occ.valueState === "reference") valueText = "(reference)";
    else if (occ.valueState === "unset") valueText = "(unset)";
    else if (!occ.value) valueText = "(empty)";
    else valueText = occ.value;
    out.push([
      { text: `  ${where} `, color: colors.text },
      { text: `[${occ.source}${occ.service ? `:${occ.service}` : ""}] `, color: colors.dim },
      { text: valueText, color: occ.secret ? colors.magenta : colors.dim },
    ]);
  }
  out.push([]);
  out.push([{ text: `Code reads (${variable.reads.length})`, color: colors.dim }]);
  if (variable.reads.length === 0) {
    out.push([{ text: "  none", color: colors.faint }]);
  }
  const maxReads = 8;
  for (const read of variable.reads.slice(0, maxReads)) {
    out.push([
      { text: `  ${read.file}:${read.line}:${read.column} `, color: colors.text },
      { text: `(${read.source})`, color: colors.dim },
    ]);
  }
  if (variable.reads.length > maxReads) {
    out.push([{ text: `  … ${variable.reads.length - maxReads} more`, color: colors.faint }]);
  }
  const related = findings.filter((f) => f.variable === variable.name);
  if (related.length > 0) {
    out.push([]);
    out.push([{ text: `Findings (${related.length})`, color: colors.dim }]);
    for (const f of related.slice(0, 6)) {
      out.push([
        { text: `  ${severityIcon(f.severity)} `, color: severityColor(colors, f.severity) },
        { text: f.rule, color: colors.text },
      ]);
    }
    if (related.length > 6) out.push([{ text: `  … ${related.length - 6} more`, color: colors.faint }]);
  }
  return out;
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
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [view, setView] = useState<View>("findings");
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [notice, setNotice] = useState<string | null>(warnings[0] ?? null);
  const [retry, setRetry] = useState(0);
  const [themeId, setThemeId] = useState(initialUi.theme);
  const [background, setBackground] = useState(initialUi.background);
  const [systemMode, setSystemMode] = useState<ThemeMode>(() => renderer.themeMode ?? detectSystemMode());
  const resultRef = useRef<AnalysisResult | null>(null);
  resultRef.current = result;

  const resolvedTheme = resolveThemeSafe(themeId, systemMode);
  const C = resolvedTheme.colors;
  const transparent = !background;
  const fill = (color: string): string | undefined => (transparent ? undefined : color);

  // Follow the terminal's light/dark mode for the "system" theme.
  useEffect(() => {
    let cancelled = false;
    if (renderer.themeMode) setSystemMode(renderer.themeMode);
    const handler = (payload: unknown) => {
      const mode = typeof payload === "string" ? payload : (payload as { mode?: unknown } | null)?.mode;
      if (mode === "dark" || mode === "light") setSystemMode(mode);
    };
    renderer.on(CliRenderEvents.THEME_MODE, handler);
    renderer
      .waitForThemeMode(250)
      .then((mode) => {
        if (!cancelled && (mode === "dark" || mode === "light")) setSystemMode(mode);
      })
      .catch(() => {
        // Terminal does not report its theme; COLORFGBG/default fallback stays.
      });
    return () => {
      cancelled = true;
      renderer.off(CliRenderEvents.THEME_MODE, handler);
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

  // If files changed underneath an open confirmation, close it.
  useEffect(() => {
    if (dialog && !dialog.busy && result && !result.fixes.some((f) => f.id === dialog.fixId)) {
      setDialog(null);
      setNotice("Files changed — this fix is no longer available");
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
    setNotice("Refreshing…");
    try {
      const fresh = await client.analyze(root);
      setResult(fresh);
      setNotice("Updated");
    } catch (err) {
      setNotice(`Error: ${err instanceof Error ? err.message : String(err)}`);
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
      const o = response.outcome;
      if (o.errors.length > 0) {
        setNotice(`Error: ${o.errors[0]}`);
      } else {
        setNotice(`Applied: ${o.files.join(", ") || "—"}${o.backupDir ? " · backup created" : ""}`);
      }
    } catch (err) {
      setDialog({ ...current, busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  }, [client, root, dialog]);

  const openFix = useCallback(() => {
    if (view !== "findings" || !currentFinding) return;
    if (!resultRef.current) return;
    const fix = resultRef.current.fixes.find((f) => f.id === currentFinding.fixId);
    if (!fix) {
      setNotice("No automatic fix for this finding");
      return;
    }
    setDialog({ fixId: fix.id, busy: false });
  }, [view, currentFinding]);

  useKeyboard((key) => {
    const name = key.name;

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

    if (name === "q" || (key.ctrl && name === "c")) {
      onQuit();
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
      const label = resolveThemeSafe(next, systemMode).name;
      setNotice(next === SYSTEM_THEME_ID ? `Theme: ${label} (follows terminal)` : `Theme: ${label}`);
    } else if (name === "b") {
      const next = !background;
      setBackground(next);
      setNotice(next ? "Background: on" : "Background: off (transparent terminal)");
    } else if (name === "r") {
      void refresh();
    } else if (name === "return" || name === "enter") {
      openFix();
    }
  });

  // ---- layout numbers -------------------------------------------------------
  const leftWidth = Math.max(34, Math.min(Math.floor(width * 0.58), width - 24));
  const rightWidth = Math.max(20, width - leftWidth);
  const leftInner = Math.max(10, leftWidth - 6);
  const rightInner = Math.max(10, rightWidth - 5);
  const mainHeight = Math.max(6, height - 3);
  const visibleRows = Math.max(1, mainHeight - 3);
  const detailRows = Math.max(1, mainHeight - 2);
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(visibleRows / 2), Math.max(0, listLength - visibleRows)),
  );
  const markerWidth = transparent ? 2 : 0;

  // ---- list rows ------------------------------------------------------------
  const listRows: Array<{ key: string; node: ReactNode }> = [];
  if (view === "findings") {
    filteredFindings.slice(start, start + visibleRows).forEach((f, i) => {
      const index = start + i;
      const isSel = index === selected;
      const loc = shortLocation(f);
      listRows.push({
        key: `${f.rule}:${f.variable ?? ""}:${loc}:${index}`,
        node: (
          <box
            key={index}
            height={1}
            width="100%"
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={isSel ? fill(C.selected) : undefined}
          >
            <text wrapMode="none" truncate fg={C.text}>
              {transparent ? <span fg={C.cyan}>{isSel ? "▸ " : "  "}</span> : null}
              <span fg={severityColor(C, f.severity)}>{severityIcon(f.severity)} </span>
              <span fg={C.blue}>{cut(f.rule, 15).padEnd(15)} </span>
              <span fg={C.text}>{cut(f.variable ?? "—", 17).padEnd(17)} </span>
              <span fg={C.dim}>{loc}</span>
            </text>
          </box>
        ),
      });
    });
  } else {
    const nameWidth = Math.max(14, Math.min(26, leftInner - 24 - markerWidth));
    variables.slice(start, start + visibleRows).forEach((v, i) => {
      const index = start + i;
      const isSel = index === selected;
      const p = v.presence;
      const dots = [p.example, p.local, p.ci, p.compose, p.code];
      listRows.push({
        key: `${v.name}:${index}`,
        node: (
          <box
            key={index}
            height={1}
            width="100%"
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={isSel ? fill(C.selected) : undefined}
          >
            <text wrapMode="none" truncate fg={C.text}>
              {transparent ? <span fg={C.cyan}>{isSel ? "▸ " : "  "}</span> : null}
              <span fg={C.text}>{cut(v.name, nameWidth).padEnd(nameWidth)} </span>
              {dots.map((present, di) => (
                <span key={di} fg={presenceColor(C, present)}>
                  {presenceSymbol(present)}{" "}
                </span>
              ))}
              <span fg={C.dim}> </span>
              <span fg={C.cyan}>{formatValueType(v.valueType)}</span>
            </text>
          </box>
        ),
      });
    });
  }

  // ---- detail lines ---------------------------------------------------------
  let detailLines: Seg[][] = [];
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

  // Reserve one row for the confirmation hint while a fix dialog is open.
  const detailCapacity = Math.max(1, detailRows - (dialog ? 1 : 0));
  const detailOverflow = detailLines.length > detailCapacity;
  const shownDetails = detailOverflow
    ? detailLines.slice(0, Math.max(1, detailCapacity - 1))
    : detailLines;

  const { errors, warnings: warningCount, infos } = result?.summary ?? {
    errors: 0,
    warnings: 0,
    infos: 0,
  };
  const leftTitle =
    view === "findings"
      ? ` Findings · ${filteredFindings.length}${filter !== "all" ? ` · filter: ${filter}` : ""} `
      : ` Variables · ${variables.length} `;
  const rightTitle = dialog ? " Confirm fix " : view === "findings" ? " Finding " : " Variable ";

  // ---- render ---------------------------------------------------------------
  if (error && !result) {
    return (
      <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
        <box height={1} backgroundColor={fill(C.bar)} paddingLeft={1}>
          <text fg={C.cyan}>◆ EnvPilot</text>
        </box>
        <box flexGrow={1} flexDirection="column" alignItems="center" justifyContent="center" padding={2}>
          <text fg={C.red}>Could not start the analysis engine</text>
          <text> </text>
          <text wrapMode="word" fg={C.text}>{error}</text>
          <text> </text>
          <text fg={C.dim}>r — retry · q — quit</text>
        </box>
      </box>
    );
  }

  if (!result) {
    return (
      <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
        <box height={1} backgroundColor={fill(C.bar)} paddingLeft={1}>
          <text fg={C.cyan}>◆ EnvPilot</text>
        </box>
        <box flexGrow={1} alignItems="center" justifyContent="center">
          <text fg={C.dim}>Analyzing project…</text>
        </box>
      </box>
    );
  }

  const rightInfo = dialog?.error
    ? `error: ${dialog.error}`
    : notice ?? (watching ? "● live" : "○ watch off");
  const footerKeys = dialog
    ? "y apply · n / Esc cancel"
    : "↑↓/jk move · Tab view · f filter · Enter fix · t theme · b background · r refresh · q quit";
  const footerStatus = dialog ? "" : `theme: ${resolvedTheme.name} · background: ${background ? "on" : "off"}`;

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={C.cyan}>◆ EnvPilot</span>
          <span fg={C.dim}> v{result.engineVersion}  </span>
          <span fg={C.dim}>{cut(root, Math.max(10, width - 46))}</span>
        </text>
        <box flexGrow={1} />
        <text wrapMode="none" truncate fg={C.dim}>
          <span fg={C.green}>●</span> files <span fg={C.green}>●</span> code <span fg={C.green}>●</span> CI{" "}
          <span fg={C.green}>●</span> Compose
        </text>
      </box>
      <box height={1} flexDirection="row" paddingLeft={1} paddingRight={1} backgroundColor={fill(C.bar)}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={C.red}>✖ {errors}</span>
          <span fg={C.dim}> · </span>
          <span fg={C.yellow}>▲ {warningCount}</span>
          <span fg={C.dim}> · </span>
          <span fg={C.cyan}>● {infos}</span>
          <span fg={C.dim}>   variables: {result.summary.variables} · files: {result.summary.files} · fixes: {result.summary.fixes}</span>
        </text>
        <box flexGrow={1} />
        <text wrapMode="none" truncate fg={dialog?.error ? C.red : notice ? C.yellow : watching ? C.green : C.dim}>
          {cut(rightInfo, Math.max(10, Math.floor(width * 0.35)))}
        </text>
      </box>

      <box flexDirection="row" flexGrow={1} padding={0} backgroundColor={fill(C.bg)}>
        <box
          width={leftWidth}
          height={mainHeight}
          flexDirection="column"
          border
          borderStyle="rounded"
          borderColor={dialog ? C.border : C.borderFocus}
          title={leftTitle}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
        >
          <box height={1} width="100%" paddingLeft={2 + markerWidth} paddingRight={1} backgroundColor={fill(C.panel)}>
            {view === "findings" ? (
              <text wrapMode="none" truncate fg={C.faint}>
                {cut("RULE            VARIABLE            FILE", leftInner)}
              </text>
            ) : (
              <text wrapMode="none" truncate fg={C.faint}>
                {`${cut("VARIABLE", Math.max(14, Math.min(26, leftInner - 24 - markerWidth))).padEnd(Math.max(14, Math.min(26, leftInner - 24 - markerWidth)))}  EX LC CI CM CD  TYPE`}
              </text>
            )}
          </box>
          {listRows.length === 0 ? (
            <box flexGrow={1} paddingLeft={2} paddingTop={1}>
              <text fg={C.dim}>
                {view === "findings"
                  ? filter === "all"
                    ? "No findings — configuration looks healthy."
                    : `No ${filter} findings. Press f to change the filter.`
                  : "No variables found."}
              </text>
            </box>
          ) : (
            listRows.map((row) => row.node)
          )}
        </box>

        <box
          flexGrow={1}
          height={mainHeight}
          flexDirection="column"
          border
          borderStyle="rounded"
          borderColor={C.border}
          title={rightTitle}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
        >
          {shownDetails.length === 0 ? (
            <box paddingLeft={2} paddingTop={1}>
              <text fg={C.dim}>
                {view === "findings" ? "Select a finding on the left." : "Select a variable on the left."}
              </text>
            </box>
          ) : (
            shownDetails.map((segments, li) => (
              <box key={li} height={1} paddingLeft={1} paddingRight={1}>
                <text wrapMode="none" truncate fg={C.text}>
                  {segments.length === 0 ? (
                    " "
                  ) : (
                    segments.map((seg, si) => (
                      <span key={si} fg={seg.color ?? C.text}>
                        {seg.text}
                      </span>
                    ))
                  )}
                </text>
              </box>
            ))
          )}
          {detailOverflow ? (
            <box height={1} paddingLeft={1}>
              <text fg={C.faint}>… more lines not shown</text>
            </box>
          ) : null}
          {dialog ? (
            <box flexGrow={1} justifyContent="flex-end" paddingLeft={1} paddingRight={1}>
              <text wrapMode="none" truncate>
                {dialog.busy ? (
                  <span fg={C.yellow}>Applying…</span>
                ) : (
                  <>
                    <span fg={C.green}>[y]</span>
                    <span fg={C.text}> apply   </span>
                    <span fg={C.red}>[n]</span>
                    <span fg={C.text}> cancel</span>
                  </>
                )}
              </text>
            </box>
          ) : null}
        </box>
      </box>

      <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
        <text wrapMode="none" truncate fg={C.dim}>
          {cut(footerKeys, Math.max(10, width - footerStatus.length - 3))}
        </text>
        <box flexGrow={1} />
        <text wrapMode="none" truncate fg={C.faint}>
          {footerStatus}
        </text>
      </box>
    </box>
  );
}
