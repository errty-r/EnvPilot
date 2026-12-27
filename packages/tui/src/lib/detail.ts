import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThemeColors } from "@envpilot/config";
import {
  formatValueType,
  type Finding,
  type Fix,
  type RuleInfo,
  type Severity,
  type VariableReport,
} from "@envpilot/engine";
import type { FileItem, RuleItem } from "./views";
import { displayWidth, padEnd, truncate, wrapText } from "./text";

export interface Seg {
  text: string;
  color?: string;
}

export function severityColor(colors: ThemeColors, severity: Severity): string {
  return severity === "error" ? colors.red : severity === "warning" ? colors.yellow : colors.cyan;
}

export function severityIcon(severity: Severity): string {
  return severity === "error" ? "✖" : severity === "warning" ? "▲" : "●";
}

export function blankLine(): Seg[] {
  return [];
}

/** Wraps text to `width` and appends the resulting lines to `out`. */
export function pushWrapped(
  out: Seg[][],
  text: string,
  width: number,
  color?: string,
  prefix = "",
) {
  const lines = wrapText(text, Math.max(4, width - displayWidth(prefix)));
  lines.forEach((line, idx) => {
    out.push([
      {
        text: idx === 0 ? `${prefix}${line}` : `${" ".repeat(displayWidth(prefix))}${line}`,
        color,
      },
    ]);
  });
}

function sectionTitle(label: string, width: number, color: string): Seg[] {
  const lead = `── ${label} `;
  const remaining = Math.max(0, Math.floor(width) - displayWidth(lead));
  return [{ text: `${lead}${"─".repeat(remaining)}`, color }];
}

function field(label: string, value: string, valueColor: string, colors: ThemeColors): Seg[] {
  const labelWidth = 10;
  return [
    { text: padEnd(label, labelWidth), color: colors.dim },
    { text: value, color: valueColor },
  ];
}

function previewEdits(root: string, fix: Fix, width: number, colors: ThemeColors, out: Seg[][]) {
  let content = "";
  try {
    content = readFileSync(join(root, fix.file), "utf8");
  } catch {
    // The file vanished between analysis and render; skip the preview.
  }
  const usable = Math.max(6, width - 3);
  for (const edit of fix.edits) {
    const removed = content.slice(edit.start, edit.end);
    for (const line of removed.split("\n")) {
      if (line.length === 0) continue;
      wrapText(line, usable).forEach((part, i) => {
        out.push([{ text: `${i === 0 ? "- " : "  "}${part}`, color: colors.red }]);
      });
    }
    for (const line of edit.newText.split("\n")) {
      if (line.length === 0) continue;
      wrapText(line, usable).forEach((part, i) => {
        out.push([{ text: `${i === 0 ? "+ " : "  "}${part}`, color: colors.green }]);
      });
    }
  }
}

export function buildFindingDetail(
  finding: Finding,
  fix: Fix | undefined,
  root: string,
  width: number,
  dialogActive: boolean,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  const accent = severityColor(colors, finding.severity);
  out.push([
    { text: `${severityIcon(finding.severity)} `, color: accent },
    { text: finding.severity.toUpperCase(), color: accent },
    { text: `  ${finding.rule}`, color: colors.blue },
  ]);
  out.push(blankLine());
  pushWrapped(out, finding.message, width, colors.text);
  out.push(blankLine());
  out.push(sectionTitle("Context", width, colors.border));
  if (finding.variable) {
    out.push(field("Variable", finding.variable, colors.cyan, colors));
  }
  const location = finding.file
    ? `${finding.file}${finding.line !== undefined ? `:${finding.line}` : ""}${finding.column !== undefined ? `:${finding.column}` : ""}`
    : "project";
  out.push(field("Location", truncate(location, Math.max(8, width - 10)), colors.text, colors));
  if (finding.source) {
    out.push(field("Source", finding.source, colors.dim, colors));
  }
  if (finding.hint) {
    out.push(blankLine());
    pushWrapped(out, finding.hint, width, colors.dim, "↳ ");
  }
  if (fix) {
    out.push(blankLine());
    out.push(sectionTitle(`Fix · ${fix.safety}`, width, fix.safety === "safe" ? colors.green : colors.yellow));
    pushWrapped(out, fix.title, width, colors.text);
    out.push(blankLine());
    previewEdits(root, fix, width, colors, out);
    if (dialogActive) {
      out.push(blankLine());
      out.push([{ text: "Apply this fix?", color: colors.yellow }]);
    }
  }
  return out;
}

export function buildVariableDetail(
  variable: VariableReport,
  findings: Finding[],
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: variable.name, color: colors.cyan }]);
  out.push(field("Type", formatValueType(variable.valueType), colors.text, colors));
  if (variable.typeSource) {
    out.push(field("Source", variable.typeSource, colors.dim, colors));
  }
  out.push(blankLine());
  out.push(sectionTitle("Presence", width, colors.border));

  const p = variable.presence;
  const presence: Array<[string, boolean]> = [
    ["example", p.example],
    ["local", p.local],
    ["CI", p.ci],
    ["compose", p.compose],
    ["code", p.code],
  ];
  const presenceLine: Seg[] = [{ text: "  ", color: colors.dim }];
  presence.forEach(([label, present], index) => {
    presenceLine.push({ text: `${label} `, color: colors.dim });
    presenceLine.push({
      text: `${present ? "●" : "·"}${index < presence.length - 1 ? "  " : ""}`,
      color: present ? colors.green : colors.faint,
    });
  });
  out.push(presenceLine);
  out.push(blankLine());

  out.push(sectionTitle(`Declarations (${variable.occurrences.length})`, width, colors.border));
  if (variable.occurrences.length === 0) {
    out.push([{ text: "  none", color: colors.faint }]);
  }
  for (const occ of variable.occurrences) {
    let valueText: string;
    if (occ.valueState === "reference") valueText = "(reference)";
    else if (occ.valueState === "unset") valueText = "(unset)";
    else if (!occ.value) valueText = "(empty)";
    else valueText = occ.value;
    const scope = `[${occ.source}${occ.service ? `:${occ.service}` : ""}]`;
    out.push([
      { text: `  ${occ.file}:${occ.line} `, color: colors.text },
      { text: `${scope} `, color: colors.dim },
      { text: truncate(valueText, Math.max(6, width - 26)), color: occ.secret ? colors.magenta : colors.dim },
    ]);
  }
  out.push(blankLine());

  out.push(sectionTitle(`Code reads (${variable.reads.length})`, width, colors.border));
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
    out.push(blankLine());
    out.push(sectionTitle(`Findings (${related.length})`, width, colors.border));
    for (const f of related.slice(0, 6)) {
      out.push([
        { text: `  ${severityIcon(f.severity)} `, color: severityColor(colors, f.severity) },
        { text: f.rule, color: colors.text },
      ]);
    }
    if (related.length > 6) {
      out.push([{ text: `  … ${related.length - 6} more`, color: colors.faint }]);
    }
  }
  return out;
}

export function buildFileDetail(
  item: FileItem,
  findings: Finding[],
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: item.path, color: colors.cyan }]);
  out.push(blankLine());
  out.push(sectionTitle("File", width, colors.border));
  if (item.kind) {
    out.push(field("Kind", item.kind, colors.text, colors));
  }
  if (item.gitIgnored !== undefined) {
    const git = item.gitTracked === true
      ? "tracked"
      : item.gitIgnored
        ? "ignored"
        : item.gitTracked === false
          ? "untracked"
          : "not ignored";
    out.push(field("Git", git, item.gitIgnored ? colors.green : colors.text, colors));
  }
  out.push([
    { text: padEnd("Findings", 10), color: colors.dim },
    { text: `✖ ${item.errors} `, color: colors.red },
    { text: `▲ ${item.warnings} `, color: colors.yellow },
    { text: `● ${item.infos}`, color: colors.cyan },
  ]);
  const fileFindings = findings
    .filter((f) => f.file === item.path)
    .sort(
      (a, b) =>
        severityRankOf(a.severity) - severityRankOf(b.severity) || (a.line ?? 0) - (b.line ?? 0),
    );
  out.push(blankLine());
  out.push(sectionTitle(`Findings (${fileFindings.length})`, width, colors.border));
  if (fileFindings.length === 0) {
    out.push([{ text: "  none", color: colors.faint }]);
  }
  const limit = Math.max(4, Math.min(fileFindings.length, 12));
  for (const f of fileFindings.slice(0, limit)) {
    out.push([
      { text: `  ${severityIcon(f.severity)} `, color: severityColor(colors, f.severity) },
      { text: `${padEnd(f.rule, 18)} `, color: colors.blue },
      { text: `${f.variable ?? "—"}${f.line !== undefined ? `:${f.line}` : ""}`, color: colors.text },
    ]);
  }
  if (fileFindings.length > limit) {
    out.push([{ text: `  … ${fileFindings.length - limit} more`, color: colors.faint }]);
  }
  out.push(blankLine());
  pushWrapped(out, "Enter opens these findings in the Findings view.", width, colors.faint);
  return out;
}

function severityRankOf(severity: Severity): number {
  return severity === "error" ? 0 : severity === "warning" ? 1 : 2;
}

export function buildRuleDetail(
  item: RuleItem,
  info: RuleInfo | undefined,
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([
    { text: `${severityIcon(item.severity)} `, color: severityColor(colors, item.severity) },
    { text: item.severity.toUpperCase(), color: severityColor(colors, item.severity) },
    { text: `  ${item.id}`, color: colors.blue },
  ]);
  out.push(blankLine());
  out.push([{ text: info?.title ?? item.title, color: colors.text }]);
  out.push(field("Category", info?.category ?? item.category, colors.dim, colors));
  out.push([
    { text: padEnd("Occurs", 10), color: colors.dim },
    { text: item.count > 0 ? `${item.count}` : "not detected", color: item.count > 0 ? colors.yellow : colors.faint },
  ]);
  if (info?.description) {
    out.push(blankLine());
    pushWrapped(out, info.description, width, colors.text);
  }
  if (info?.hint) {
    out.push(blankLine());
    pushWrapped(out, info.hint, width, colors.dim, "↳ ");
  }
  out.push(blankLine());
  out.push(sectionTitle("Configuration", width, colors.border));
  pushWrapped(out, `ignore = ["${item.id}"]`, width, colors.green);
  pushWrapped(out, `ignore = ["${item.id}:VARIABLE"]`, width, colors.green);
  out.push(blankLine());
  pushWrapped(out, "Enter filters findings by this rule · i ignores it · ? opens full help.", width, colors.faint);
  return out;
}
