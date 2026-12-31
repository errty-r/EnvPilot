import {
  formatValueType,
  type AnalysisResult,
  type Presence,
  type RuleInfo,
  type Severity,
  type VariableReport,
} from "@envpilot/engine";
import { buildFileItems, sortFileItems } from "./files";
import { filterFindings, sortFindings } from "./findings";
import { matchesQuery } from "./query";
import { buildRuleItems, sortRuleItems } from "./rules";
import type { BarItem } from "./types";
import { sortVariables } from "./variables";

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
  project?: string;
  configSource?: string;
  confidence?: string;
}

export interface OverviewVariable {
  name: string;
  project?: string;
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
    ...(finding.project ? { project: finding.project } : {}),
    ...(finding.configSource ? { configSource: finding.configSource } : {}),
    ...(finding.confidence ? { confidence: finding.confidence } : {}),
    location: finding.file
      ? `${finding.file}${finding.line !== undefined ? `:${finding.line}` : ""}`
      : "project",
  }));
  const rules: BarItem[] = sortRuleItems(
    buildRuleItems(filteredResult, catalog).filter(
      (item) =>
        !trimmed || item.count > 0 || matchesQuery([item.id, item.title, item.category], trimmed),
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
    ...(variable.project ? { project: variable.project } : {}),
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
      present: count((v) => Boolean(v.presence.dockerfile)),
      total: all.length,
    },
    {
      source: "kubernetes",
      present: count((v) => Boolean(v.presence.kubernetes)),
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
