import { formatValueType, severityRank, type Finding, type VariableReport } from "@envpilot/engine";
import { matchesQuery } from "./query";
import { compareText } from "./sorting";

export function sortVariables(
  variables: VariableReport[],
  findings: Finding[],
  query: string,
  mode: string,
): VariableReport[] {
  const filtered = variables.filter((v) =>
    matchesQuery([v.name, formatValueType(v.valueType), v.typeSource], query),
  );

  const stats = new Map<string, { rank: number; first: number }>();
  findings.forEach((finding, index) => {
    if (!finding.variable) return;
    const current = stats.get(finding.variable);
    const rank = severityRank(finding.severity);
    if (!current) {
      stats.set(finding.variable, { rank, first: index });
    } else {
      current.rank = Math.min(current.rank, rank);
      current.first = Math.min(current.first, index);
    }
  });

  const sorted = [...filtered];
  switch (mode) {
    case "severity":
      sorted.sort((a, b) => {
        const sa = stats.get(a.name) ?? { rank: 3, first: Number.MAX_SAFE_INTEGER };
        const sb = stats.get(b.name) ?? { rank: 3, first: Number.MAX_SAFE_INTEGER };
        return sa.rank - sb.rank || sa.first - sb.first || compareText(a.name, b.name);
      });
      break;
    case "type":
      sorted.sort(
        (a, b) =>
          compareText(formatValueType(a.valueType), formatValueType(b.valueType)) ||
          compareText(a.name, b.name),
      );
      break;
    default:
      sorted.sort((a, b) => compareText(a.name, b.name));
  }
  return sorted;
}
