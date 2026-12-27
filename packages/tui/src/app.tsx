import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import {
  formatValueType,
  type AnalysisResult,
  type EngineClient,
  type Finding,
  type Fix,
  type Presence,
  type Severity,
  type VariableReport,
} from "@envpilot/engine";

export const C = {
  bg: "#10131a",
  bar: "#171b26",
  panel: "#12151d",
  selected: "#2a3a5c",
  border: "#2c3447",
  borderFocus: "#4d6aa8",
  text: "#d5dbe8",
  dim: "#7b869e",
  faint: "#4a5368",
  red: "#f7768e",
  yellow: "#e0af68",
  green: "#9ece6a",
  cyan: "#7dcfff",
  magenta: "#bb9af7",
  blue: "#7aa2f7",
} as const;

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

function severityColor(severity: Severity): string {
  return severity === "error" ? C.red : severity === "warning" ? C.yellow : C.cyan;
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

function presenceColor(present: boolean): string {
  return present ? C.green : C.faint;
}

function shortLocation(finding: Finding): string {
  if (!finding.file) return "project";
  if (finding.line === undefined) return finding.file;
  return `${finding.file}:${finding.line}`;
}

function previewEdits(root: string, fix: Fix, width: number, out: Seg[][]) {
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
      const wrapped = wrap(line, usable);
      wrapped.forEach((part, i) => {
        out.push([{ text: `${i === 0 ? "- " : "  "}${part}`, color: C.red }]);
      });
    }
    for (const line of edit.newText.split("\n")) {
      if (line.length === 0) continue;
      const wrapped = wrap(line, usable);
      wrapped.forEach((part, i) => {
        out.push([{ text: `${i === 0 ? "+ " : "  "}${part}`, color: C.green }]);
      });
    }
  }
}

function buildFindingDetail(
  finding: Finding,
  fix: Fix | undefined,
  root: string,
  width: number,
  dialogActive: boolean,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([
    { text: `${severityIcon(finding.severity)} `, color: severityColor(finding.severity) },
    { text: finding.severity, color: severityColor(finding.severity) },
    { text: `  ${finding.rule}`, color: C.blue },
  ]);
  out.push([]);
  pushWrapped(out, finding.message, width, C.text);
  if (finding.variable) pushWrapped(out, `Переменная: ${finding.variable}`, width, C.cyan);
  out.push([{ text: `Файл: ${shortLocation(finding)}${finding.column !== undefined ? `:${finding.column}` : ""}`, color: C.dim }]);
  if (finding.source) out.push([{ text: `Источник: ${finding.source}`, color: C.dim }]);
  if (finding.hint) {
    out.push([]);
    pushWrapped(out, finding.hint, width, C.dim, "↳ ");
  }
  if (fix) {
    out.push([]);
    out.push([
      { text: "Исправление ", color: C.green },
      { text: fix.safety === "safe" ? "[safe]" : "[review]", color: fix.safety === "safe" ? C.green : C.yellow },
    ]);
    pushWrapped(out, fix.title, width, C.text);
    out.push([]);
    previewEdits(root, fix, width, out);
    if (dialogActive) {
      out.push([]);
      out.push([{ text: "Применить это исправление?", color: C.yellow }]);
      out.push([
        { text: "[y]", color: C.green },
        { text: " да   ", color: C.text },
        { text: "[n]", color: C.red },
        { text: " нет", color: C.text },
      ]);
    }
  }
  return out;
}

function buildVariableDetail(variable: VariableReport, findings: Finding[], width: number): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: variable.name, color: C.cyan }]);
  const typeLabel = formatValueType(variable.valueType);
  out.push([
    { text: `Тип: ${typeLabel}`, color: C.text },
    ...(variable.typeSource ? [{ text: ` (${variable.typeSource})`, color: C.dim }] : []),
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
  const presenceSegs: Seg[] = [{ text: "Наличие: ", color: C.dim }];
  presenceEntries.forEach(([label, present], idx) => {
    presenceSegs.push({ text: `${label} `, color: C.dim });
    presenceSegs.push({ text: `${presenceSymbol(present)}${idx < presenceEntries.length - 1 ? "  " : ""}`, color: presenceColor(present) });
  });
  out.push(presenceSegs);
  out.push([]);

  out.push([{ text: `Объявления (${variable.occurrences.length})`, color: C.dim }]);
  if (variable.occurrences.length === 0) {
    out.push([{ text: "  нет", color: C.faint }]);
  }
  for (const occ of variable.occurrences) {
    const where = `${occ.file}:${occ.line}`;
    let valueText: string;
    if (occ.valueState === "reference") valueText = "(reference)";
    else if (occ.valueState === "unset") valueText = "(unset)";
    else if (!occ.value) valueText = "(empty)";
    else valueText = occ.value;
    out.push([
      { text: `  ${where} `, color: C.text },
      { text: `[${occ.source}${occ.service ? `:${occ.service}` : ""}] `, color: C.dim },
      { text: valueText, color: occ.secret ? C.magenta : C.dim },
    ]);
  }
  out.push([]);
  out.push([{ text: `Чтения в коде (${variable.reads.length})`, color: C.dim }]);
  if (variable.reads.length === 0) {
    out.push([{ text: "  нет", color: C.faint }]);
  }
  const maxReads = 8;
  for (const read of variable.reads.slice(0, maxReads)) {
    out.push([
      { text: `  ${read.file}:${read.line}:${read.column} `, color: C.text },
      { text: `(${read.source})`, color: C.dim },
    ]);
  }
  if (variable.reads.length > maxReads) {
    out.push([{ text: `  … ещё ${variable.reads.length - maxReads}`, color: C.faint }]);
  }
  const related = findings.filter((f) => f.variable === variable.name);
  if (related.length > 0) {
    out.push([]);
    out.push([{ text: `Замечания (${related.length})`, color: C.dim }]);
    for (const f of related.slice(0, 6)) {
      out.push([
        { text: `  ${severityIcon(f.severity)} `, color: severityColor(f.severity) },
        { text: f.rule, color: C.text },
      ]);
    }
    if (related.length > 6) out.push([{ text: `  … ещё ${related.length - 6}`, color: C.faint }]);
  }
  return out;
}

export interface AppProps {
  root: string;
  client: EngineClient;
  onQuit: () => void;
}

export function App({ root, client, onQuit }: AppProps) {
  const { width, height } = useTerminalDimensions();
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [view, setView] = useState<View>("findings");
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const resultRef = useRef<AnalysisResult | null>(null);
  resultRef.current = result;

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
      setNotice("Файлы изменились — исправление больше не актуально");
    }
  }, [dialog, result]);

  const currentFinding = view === "findings" ? filteredFindings[selected] : undefined;
  const currentVariable = view === "variables" ? variables[selected] : undefined;
  const dialogFinding = dialog && result ? findings.find((f) => f.fixId === dialog.fixId) : undefined;
  const currentFix: Fix | undefined =
    dialog && result ? result.fixes.find((f) => f.id === dialog.fixId) : currentFinding?.fixId
      ? result?.fixes.find((f) => f.id === currentFinding.fixId)
      : undefined;

  const refresh = useCallback(async () => {
    setNotice("Обновление…");
    try {
      const fresh = await client.analyze(root);
      setResult(fresh);
      setNotice("Обновлено");
    } catch (err) {
      setNotice(`Ошибка: ${err instanceof Error ? err.message : String(err)}`);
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
        setNotice(`Ошибка: ${o.errors[0]}`);
      } else {
        setNotice(
          `Применено: ${o.files.join(", ") || "—"}${o.backupDir ? " · резервная копия создана" : ""}`,
        );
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
      setNotice("Для этого замечания нет автоматического исправления");
      return;
    }
    setDialog({ fixId: fix.id, busy: false });
  }, [view, currentFinding]);

  useKeyboard((key) => {
    const name = key.name;

    if (error && !result) {
      if (name === "q" || key.ctrl && name === "c") onQuit();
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
    } else if (name === "end") {
      setSelected(Math.max(0, listLength - 1));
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
          <box key={index} height={1} width="100%" paddingLeft={1} paddingRight={1} backgroundColor={isSel ? C.selected : undefined}>
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={severityColor(f.severity)}>{severityIcon(f.severity)} </span>
              <span fg={C.blue}>{cut(f.rule, 15).padEnd(15)} </span>
              <span fg={C.text}>{cut(f.variable ?? "—", 17).padEnd(17)} </span>
              <span fg={C.dim}>{loc}</span>
            </text>
          </box>
        ),
      });
    });
  } else {
    const nameWidth = Math.max(14, Math.min(26, leftInner - 24));
    variables.slice(start, start + visibleRows).forEach((v, i) => {
      const index = start + i;
      const isSel = index === selected;
      const p = v.presence;
      const dots = [
        [p.example, "EX"],
        [p.local, "LC"],
        [p.ci, "CI"],
        [p.compose, "CM"],
        [p.code, "CD"],
      ] as const;
      listRows.push({
        key: `${v.name}:${index}`,
        node: (
          <box key={index} height={1} width="100%" paddingLeft={1} paddingRight={1} backgroundColor={isSel ? C.selected : undefined}>
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={C.text}>{cut(v.name, nameWidth).padEnd(nameWidth)} </span>
              {dots.map(([present], di) => (
                <span key={di} fg={presenceColor(present)}>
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
        variable: undefined,
        file: currentFix.file,
        line: currentFix.line,
        fixId: currentFix.id,
      },
      currentFix,
      root,
      rightInner,
      true,
    );
  } else if (view === "findings" && currentFinding) {
    detailLines = buildFindingDetail(currentFinding, currentFix, root, rightInner, false);
  } else if (view === "variables" && currentVariable) {
    detailLines = buildVariableDetail(currentVariable, findings, rightInner);
  }

  // Reserve one row for the confirmation hint while a fix dialog is open.
  const detailCapacity = Math.max(1, detailRows - (dialog ? 1 : 0));
  const detailOverflow = detailLines.length > detailCapacity;
  const shownDetails = detailOverflow
    ? detailLines.slice(0, Math.max(1, detailCapacity - 1))
    : detailLines;

  const { errors, warnings, infos } = result?.summary ?? {
    errors: 0,
    warnings: 0,
    infos: 0,
  };
  const leftTitle =
    view === "findings"
      ? ` Замечания · ${filteredFindings.length}${filter !== "all" ? ` · фильтр: ${filter}` : ""} `
      : ` Переменные · ${variables.length} `;
  const rightTitle = dialog ? " Подтверждение исправления " : view === "findings" ? " Замечание " : " Переменная ";

  // ---- render ---------------------------------------------------------------
  if (error && !result) {
    return (
      <box flexDirection="column" width={width} height={height} backgroundColor={C.bg}>
        <box height={1} backgroundColor={C.bar} paddingLeft={1}>
          <text fg={C.cyan}>◆ EnvPilot</text>
        </box>
        <box flexGrow={1} flexDirection="column" alignItems="center" justifyContent="center" padding={2}>
          <text fg={C.red}>Не удалось запустить движок анализа</text>
          <text> </text>
          <text wrapMode="word" fg={C.text}>{error}</text>
          <text> </text>
          <text fg={C.dim}>r — повторить · q — выход</text>
        </box>
      </box>
    );
  }

  if (!result) {
    return (
      <box flexDirection="column" width={width} height={height} backgroundColor={C.bg}>
        <box height={1} backgroundColor={C.bar} paddingLeft={1}>
          <text fg={C.cyan}>◆ EnvPilot</text>
        </box>
        <box flexGrow={1} alignItems="center" justifyContent="center">
          <text fg={C.dim}>Анализ проекта…</text>
        </box>
      </box>
    );
  }

  const rightInfo = dialog?.error
    ? `ошибка: ${dialog.error}`
    : notice ?? (watching ? "● live" : "○ watch off");

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={C.bg}>
      <box height={1} flexDirection="row" backgroundColor={C.bar} paddingLeft={1} paddingRight={1}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={C.cyan}>◆ EnvPilot</span>
          <span fg={C.dim}> v{result.engineVersion}  </span>
          <span fg={C.dim}>{cut(root, Math.max(10, width - 46))}</span>
        </text>
        <box flexGrow={1} />
        <text wrapMode="none" truncate fg={C.dim}>
          <span fg={C.green}>●</span> файлы <span fg={C.green}>●</span> код <span fg={C.green}>●</span> CI{" "}
          <span fg={C.green}>●</span> compose
        </text>
      </box>
      <box height={1} flexDirection="row" paddingLeft={1} paddingRight={1} backgroundColor={C.bar}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={C.red}>✖ {errors}</span>
          <span fg={C.dim}> · </span>
          <span fg={C.yellow}>▲ {warnings}</span>
          <span fg={C.dim}> · </span>
          <span fg={C.cyan}>● {infos}</span>
          <span fg={C.dim}>   переменных: {result.summary.variables} · файлов: {result.summary.files} · исправлений: {result.summary.fixes}</span>
        </text>
        <box flexGrow={1} />
        <text wrapMode="none" truncate fg={dialog?.error ? C.red : notice ? C.yellow : watching ? C.green : C.dim}>
          {cut(rightInfo, Math.max(10, Math.floor(width * 0.35)))}
        </text>
      </box>

      <box flexDirection="row" flexGrow={1} padding={0} backgroundColor={C.bg}>
        <box
          width={leftWidth}
          height={mainHeight}
          flexDirection="column"
          border
          borderStyle="rounded"
          borderColor={dialog ? C.border : C.borderFocus}
          title={leftTitle}
          titleColor={C.dim}
          backgroundColor={C.panel}
        >
          <box height={1} width="100%" paddingLeft={2} paddingRight={1} backgroundColor={C.panel}>
            {view === "findings" ? (
              <text wrapMode="none" truncate fg={C.faint}>
                {cut("   ПРАВИЛО         ПЕРЕМЕННАЯ         ФАЙЛ", leftInner)}
              </text>
            ) : (
              <text wrapMode="none" truncate fg={C.faint}>
                {`  ${cut("ПЕРЕМЕННАЯ", Math.max(14, Math.min(26, leftInner - 24))).padEnd(Math.max(14, Math.min(26, leftInner - 24)))}  EX LC CI CM CD  ТИП`}
              </text>
            )}
          </box>
          {listRows.length === 0 ? (
            <box flexGrow={1} paddingLeft={2} paddingTop={1}>
              <text fg={C.dim}>
                {view === "findings"
                  ? filter === "all"
                    ? "Замечаний нет — конфигурация в порядке."
                    : `Нет замечаний уровня ${filter}. Нажмите f, чтобы сменить фильтр.`
                  : "Переменные не найдены."}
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
          backgroundColor={C.panel}
        >
          {shownDetails.length === 0 ? (
            <box paddingLeft={2} paddingTop={1}>
              <text fg={C.dim}>
                {view === "findings" ? "Выберите замечание слева." : "Выберите переменную слева."}
              </text>
            </box>
          ) : (
            shownDetails.map((segments, li) => (
              <box key={li} height={1} paddingLeft={1} paddingRight={1}>
                <text wrapMode="none" truncate fg={C.text}>
                  {segments.length === 0 ? " " : segments.map((seg, si) => (
                    <span key={si} fg={seg.color ?? C.text}>
                      {seg.text}
                    </span>
                  ))}
                </text>
              </box>
            ))
          )}
          {detailOverflow ? (
            <box height={1} paddingLeft={1}>
              <text fg={C.faint}>… показаны не все строки</text>
            </box>
          ) : null}
          {dialog ? (
            <box flexGrow={1} justifyContent="flex-end" paddingLeft={1} paddingRight={1}>
              <text wrapMode="none" truncate>
                {dialog.busy ? (
                  <span fg={C.yellow}>Применение…</span>
                ) : (
                  <>
                    <span fg={C.green}>[y]</span>
                    <span fg={C.text}> применить   </span>
                    <span fg={C.red}>[n]</span>
                    <span fg={C.text}> отменить</span>
                  </>
                )}
              </text>
            </box>
          ) : null}
        </box>
      </box>

      <box height={1} flexDirection="row" backgroundColor={C.bar} paddingLeft={1} paddingRight={1}>
        <text wrapMode="none" truncate fg={C.dim}>
          {dialog
            ? "y применить · n / Esc отменить"
            : "↑↓ / j k — выбор · Tab — раздел · f — фильтр · Enter — исправить · r — обновить · q — выход"}
        </text>
      </box>
    </box>
  );
}
