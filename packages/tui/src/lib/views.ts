import {
  formatValueType,
  type AnalysisResult,
  type Finding,
  type Presence,
  type RuleInfo,
  type Severity,
  type VariableReport,
} from "@envpilot/engine";

export type View = "overview" | "findings" | "files" | "variables" | "rules";

/** Panes whose rows can be focused, selected and sorted. */
export type DataPane = "findings" | "files" | "variables" | "rules";
/** Every dashboard pane, including the read-only Source coverage summary. */
export type Pane = DataPane | "coverage";
/** Focus order and number shortcuts (1–5) for the single-screen dashboard. */
export const PANES: Pane[] = ["variables", "files", "coverage", "findings", "rules"];

export const SORT_MODES: Record<DataPane, readonly string[]> = {
  findings: ["severity", "file", "rule", "variable"],
  variables: ["name", "severity", "type"],
  files: ["severity", "name"],
  rules: ["severity", "count", "id"],
};

export const SORT_LABELS: Record<string, string> = {
  severity: "severity",
  file: "file",
  rule: "rule",
  variable: "variable",
  name: "name",
  type: "type",
  count: "count",
  id: "id",
};

export function nextSortMode(view: DataPane, current: string): string {
  const modes = SORT_MODES[view];
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? modes[0]!;
}

export function defaultSortMode(view: DataPane): string {
  return SORT_MODES[view][0] ?? "severity";
}

function severityRank(severity: Severity): number {
  return severity === "error" ? 0 : severity === "warning" ? 1 : 2;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True when every whitespace-separated term occurs in the joined haystack. */
export function matchesQuery(parts: Array<string | undefined | null>, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = parts.filter(Boolean).join(" ").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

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
    return matchesQuery([f.variable, f.rule, f.file, f.message], filter.search);
  });
}

export function sortFindings(findings: Finding[], mode: string): Finding[] {
  const bySeverity = (a: Finding, b: Finding) =>
    severityRank(a.severity) - severityRank(b.severity);
  const byLocation = (a: Finding, b: Finding) =>
    compareText(a.file ?? "", b.file ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    (a.column ?? 0) - (b.column ?? 0);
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

export interface FileItem {
  path: string;
  kind?: string;
  gitIgnored?: boolean;
  gitTracked?: boolean | null;
  errors: number;
  warnings: number;
  infos: number;
  total: number;
}

export function sortFileItems(items: FileItem[], mode: string): FileItem[] {
  const sorted = [...items];
  if (mode === "name") {
    sorted.sort((a, b) => compareText(a.path, b.path));
  } else {
    sorted.sort((a, b) => b.total - a.total || compareText(a.path, b.path));
  }
  return sorted;
}

export function buildFileItems(result: AnalysisResult): FileItem[] {
  const byPath = new Map<string, FileItem>();
  for (const file of result.files) {
    byPath.set(file.path, {
      path: file.path,
      kind: file.kind,
      gitIgnored: file.gitIgnored,
      gitTracked: file.gitTracked,
      errors: 0,
      warnings: 0,
      infos: 0,
      total: 0,
    });
  }
  for (const finding of result.findings) {
    if (!finding.file) continue;
    let item = byPath.get(finding.file);
    if (!item) {
      item = { path: finding.file, errors: 0, warnings: 0, infos: 0, total: 0 };
      byPath.set(finding.file, item);
    }
    if (finding.severity === "error") item.errors++;
    else if (finding.severity === "warning") item.warnings++;
    else item.infos++;
    item.total++;
  }
  return sortFileItems([...byPath.values()], "severity");
}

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
  const bySeverity = (a: RuleItem, b: RuleItem) => severityRank(a.severity) - severityRank(b.severity);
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

export interface BarItem {
  label: string;
  count: number;
  severity?: Severity;
}

export interface CoverageItem {
  source: string;
  present: number;
  total: number;
}

export interface OverviewFinding {
  severity: Severity;
  rule: string;
  variable?: string;
  location: string;
}

export interface OverviewVariable {
  name: string;
  presence: Presence;
  typeLabel: string;
}

export interface OverviewModel {
  bySeverity: { error: number; warning: number; info: number };
  totalFindings: number;
  findings: OverviewFinding[];
  rules: BarItem[];
  files: BarItem[];
  variables: OverviewVariable[];
  coverage: CoverageItem[];
  totals: {
    variables: number;
    files: number;
    reads: number;
    fixes: number;
    dynamicAccess: number;
  };
}

export interface OverviewOptions {
  severity?: "all" | Severity;
  file?: string | null;
  rule?: string | null;
  sorts?: {
    findings: string;
    variables: string;
    files: string;
    rules: string;
  };
}

export function buildOverview(
  result: AnalysisResult,
  catalog: RuleInfo[],
  query = "",
  options: OverviewOptions = {},
): OverviewModel {
  const trimmed = query.trim();
  const severity = options.severity ?? "all";
  const file = options.file ?? null;
  const rule = options.rule ?? null;
  const sorts = options.sorts ?? {
    findings: "severity",
    variables: "severity",
    files: "severity",
    rules: "count",
  };
  const searchFindings = trimmed
    ? filterFindings(result.findings, {
        severity: "all",
        search: trimmed,
        file: null,
        rule: null,
      })
    : result.findings;
  const filteredResult: AnalysisResult =
    trimmed.length > 0 ? { ...result, findings: searchFindings } : result;

  const findings: OverviewFinding[] = sortFindings(
    filterFindings(result.findings, {
      severity,
      search: trimmed,
      file,
      rule,
    }),
    sorts.findings,
  ).map((finding) => ({
    severity: finding.severity,
    rule: finding.rule,
    ...(finding.variable ? { variable: finding.variable } : {}),
    location: finding.file
      ? `${finding.file}${finding.line !== undefined ? `:${finding.line}` : ""}`
      : "project",
  }));
  const rules: BarItem[] = sortRuleItems(
    buildRuleItems(filteredResult, catalog).filter(
      (item) =>
        !trimmed ||
        item.count > 0 ||
        matchesQuery([item.id, item.title, item.category], trimmed),
    ),
    sorts.rules,
  ).map((item) => ({ label: item.id, count: item.count, severity: item.severity }));
  const files: BarItem[] = sortFileItems(
    buildFileItems(filteredResult).filter(
      (item) => !trimmed || item.total > 0 || matchesQuery([item.path, item.kind], trimmed),
    ),
    sorts.files,
  ).map((item) => ({ label: item.path, count: item.total }));
  const variables: OverviewVariable[] = sortVariables(
    result.variables,
    result.findings,
    trimmed,
    sorts.variables,
  ).map((variable) => ({
    name: variable.name,
    presence: variable.presence,
    typeLabel: formatValueType(variable.valueType),
  }));

  const all = result.variables;
  const count = (pick: (v: VariableReport) => boolean) => all.filter(pick).length;
  const coverage: CoverageItem[] = [
    { source: "example", present: count((v) => v.presence.example), total: all.length },
    { source: "local", present: count((v) => v.presence.local), total: all.length },
    { source: "code", present: count((v) => v.presence.code), total: all.length },
    { source: "ci", present: count((v) => v.presence.ci), total: all.length },
    { source: "compose", present: count((v) => v.presence.compose), total: all.length },
    {
      source: "dockerfile",
      present: count((v) => Boolean((v.presence as { dockerfile?: boolean }).dockerfile)),
      total: all.length,
    },
  ];

  return {
    bySeverity: {
      error: searchFindings.filter((f) => f.severity === "error").length,
      warning: searchFindings.filter((f) => f.severity === "warning").length,
      info: searchFindings.filter((f) => f.severity === "info").length,
    },
    totalFindings: searchFindings.length,
    findings,
    rules,
    files,
    variables,
    coverage,
    totals: {
      variables: result.summary.variables,
      files: result.summary.files,
      reads: result.summary.reads,
      fixes: result.summary.fixes,
      dynamicAccess: result.summary.dynamicAccess,
    },
  };
}

/** Filters command-palette entries by label and keywords (case-insensitive). */
export function filterPalette<T extends { label: string; keywords?: string }>(
  items: T[],
  query: string,
): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return items;
  return items.filter((item) => {
    const haystack = `${item.label} ${item.keywords ?? ""}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
