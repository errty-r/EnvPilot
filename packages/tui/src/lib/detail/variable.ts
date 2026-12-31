import type { ThemeColors } from "@envpilot/config";
import { formatValueType, type Finding, type VariableReport } from "@envpilot/engine";
import { truncate } from "../text";
import { blankLine, field, sectionTitle, severityColor, severityIcon } from "./primitives";
import type { Seg } from "./types";

export function buildVariableDetail(
  variable: VariableReport,
  findings: Finding[],
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: variable.name, color: colors.cyan }]);
  if (variable.project) {
    out.push(field("Project", variable.project, colors.cyan, colors));
  }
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
    ["docker", Boolean(p.dockerfile)],
    ["k8s", Boolean(p.kubernetes)],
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
      {
        text: truncate(valueText, Math.max(6, width - 26)),
        color: occ.secret ? colors.magenta : colors.dim,
      },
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

  const related = findings.filter(
    (f) =>
      f.variable === variable.name && (f.project ?? undefined) === (variable.project ?? undefined),
  );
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
