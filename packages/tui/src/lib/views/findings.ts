import { severityRank, type Finding, type Severity } from "@envpilot/engine";
import { matchesQuery } from "./query";
import { compareText } from "./sorting";

export interface FindingFilter {
  severity: "all" | Severity;
  search: string;
  file: string | null;
  rule: string | null;
}

export function filterFindings(findings: Finding[], filter: FindingFilter): Finding[] {
  return findings.filter((f) => {
    if (filter.severity !== "all" && f.severity !== filter.severity) return false;
    if (filter.file !== null && f.file !== filter.file) return false;
    if (filter.rule !== null && f.rule !== filter.rule) return false;
    return matchesQuery(
      [f.variable, f.rule, f.file, f.message, f.project, f.configSource, f.confidence],
      filter.search,
    );
  });
}

function bySeverity(a: Finding, b: Finding): number {
  return severityRank(a.severity) - severityRank(b.severity);
}

function byLocation(a: Finding, b: Finding): number {
  return (
    compareText(a.file ?? "", b.file ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    (a.column ?? 0) - (b.column ?? 0)
  );
}

export function sortFindings(findings: Finding[], mode: string): Finding[] {
  const sorted = [...findings];
  switch (mode) {
    case "file":
      sorted.sort((a, b) => byLocation(a, b) || bySeverity(a, b) || compareText(a.rule, b.rule));
      break;
    case "rule":
      sorted.sort(
        (a, b) =>
          compareText(a.rule, b.rule) ||
          compareText(a.variable ?? "", b.variable ?? "") ||
          bySeverity(a, b),
      );
      break;
    case "variable":
      sorted.sort(
        (a, b) =>
          compareText(a.variable ?? "", b.variable ?? "") ||
          compareText(a.rule, b.rule) ||
          bySeverity(a, b),
      );
      break;
    default:
      sorted.sort(
        (a, b) =>
          bySeverity(a, b) ||
          byLocation(a, b) ||
          compareText(a.rule, b.rule) ||
          compareText(a.variable ?? "", b.variable ?? ""),
      );
  }
  return sorted;
}
