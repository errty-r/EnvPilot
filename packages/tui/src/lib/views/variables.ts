import { formatValueType, severityRank, type Finding, type VariableReport } from "@envpilot/engine";
import { matchesQuery } from "./query";
import { compareText } from "./sorting";

export function variableKey(name: string, project?: string): string {
  return project ? `${project}:${name}` : name;
}

export function sortVariables(
  variables: VariableReport[],
  findings: Finding[],
  query: string,
  mode: string,
): VariableReport[] {
  const filtered = variables.filter((v) =>
    matchesQuery([v.name, v.project, formatValueType(v.valueType), v.typeSource], query),
  );

  const stats = new Map<string, { rank: number; first: number }>();
  findings.forEach((finding, index) => {
    if (!finding.variable) return;
    const key = variableKey(finding.variable, finding.project);
    const current = stats.get(key);
    const rank = severityRank(finding.severity);
    if (!current) {
      stats.set(key, { rank, first: index });
    } else {
      current.rank = Math.min(current.rank, rank);
      current.first = Math.min(current.first, index);
    }
  });

  const sorted = [...filtered];
  switch (mode) {
    case "severity":
      sorted.sort((a, b) => {
        const sa = stats.get(variableKey(a.name, a.project)) ?? {
          rank: 3,
          first: Number.MAX_SAFE_INTEGER,
        };
        const sb = stats.get(variableKey(b.name, b.project)) ?? {
          rank: 3,
          first: Number.MAX_SAFE_INTEGER,
        };
        return (
          sa.rank - sb.rank ||
          sa.first - sb.first ||
          compareText(a.name, b.name) ||
          compareText(a.project ?? "", b.project ?? "")
        );
      });
      break;
    case "type":
      sorted.sort(
        (a, b) =>
          compareText(formatValueType(a.valueType), formatValueType(b.valueType)) ||
          compareText(a.name, b.name) ||
          compareText(a.project ?? "", b.project ?? ""),
      );
      break;
    default:
      sorted.sort(
        (a, b) => compareText(a.name, b.name) || compareText(a.project ?? "", b.project ?? ""),
      );
  }
  return sorted;
}
