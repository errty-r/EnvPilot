import { severityRank, type AnalysisResult, type RuleInfo, type Severity } from "@envpilot/engine";
import { compareText } from "./sorting";

export function titleFromId(id: string): string {
  return id
    .split("-")
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export interface RuleItem {
  id: string;
  title: string;
  category: string;
  severity: Severity;
  count: number;
}

export function sortRuleItems(items: RuleItem[], mode: string): RuleItem[] {
  const sorted = [...items];
  const bySeverity = (a: RuleItem, b: RuleItem) =>
    severityRank(a.severity) - severityRank(b.severity);
  if (mode === "count") {
    sorted.sort((a, b) => b.count - a.count || bySeverity(a, b) || compareText(a.id, b.id));
  } else if (mode === "id") {
    sorted.sort((a, b) => compareText(a.id, b.id));
  } else {
    sorted.sort((a, b) => bySeverity(a, b) || b.count - a.count || compareText(a.id, b.id));
  }
  return sorted;
}

export function buildRuleItems(result: AnalysisResult, catalog: RuleInfo[]): RuleItem[] {
  const byId = new Map<string, RuleItem>();
  for (const rule of catalog) {
    byId.set(rule.id, {
      id: rule.id,
      title: rule.title,
      category: rule.category,
      severity: rule.defaultSeverity,
      count: 0,
    });
  }
  for (const finding of result.findings) {
    let item = byId.get(finding.rule);
    if (!item) {
      item = {
        id: finding.rule,
        title: titleFromId(finding.rule),
        category: "other",
        severity: finding.severity,
        count: 0,
      };
      byId.set(finding.rule, item);
    }
    item.count++;
    if (severityRank(finding.severity) < severityRank(item.severity)) {
      item.severity = finding.severity;
    }
  }
  return sortRuleItems([...byId.values()], "severity");
}
