/**
 * Types of the EnvPilot engine protocol (protocol v1).
 * Mirrors `protocol/schema.json` and the Rust structs in `crates/envpilot-core/src/model.rs`.
 */

export type Severity = "error" | "warning" | "info";

export type ValueType =
  | "string"
  | "int"
  | "port"
  | "url"
  | "bool"
  | "email"
  | "duration"
  | "uuid"
  | "csv"
  | "json"
  | { enum: string[] }
  | { regex: string }
  | { range: { min: number | null; max: number | null } }
  | { stringLength: { min: number | null; max: number | null } };

export interface ReadRef {
  file: string;
  line: number;
  column: number;
  source: string;
}

export interface SourceFile {
  path: string;
  kind: string;
  gitIgnored: boolean;
  gitTracked: boolean | null;
}

export interface Occurrence {
  file: string;
  line: number;
  column: number;
  /** `example`, `env`, `compose`, `github`, `gitlab` */
  source: string;
  envFile?: string;
  value?: string;
  valueState: "value" | "empty" | "placeholder" | "unset" | "reference";
  secret: boolean;
  service?: string;
}

export interface Presence {
  example: boolean;
  local: boolean;
  ci: boolean;
  compose: boolean;
  code: boolean;
  dockerfile?: boolean;
  kubernetes?: boolean;
}

export interface VariableReport {
  name: string;
  project?: string;
  valueType: ValueType | null;
  typeSource: "config" | "code" | "inferred" | null;
  occurrences: Occurrence[];
  reads: ReadRef[];
  presence: Presence;
}

export interface Finding {
  rule: string;
  severity: Severity;
  message: string;
  hint?: string;
  variable?: string;
  file?: string;
  line?: number;
  column?: number;
  source?: string;
  fixId?: string;
  project?: string;
  configSource?: string;
  confidence?: "confirmed" | "inferred" | "unresolved";
}

export interface TextEdit {
  start: number;
  end: number;
  newText: string;
}

export interface Fix {
  id: string;
  rule: string;
  title: string;
  file: string;
  line?: number;
  safety: "safe" | "review";
  edits: TextEdit[];
}

export interface Summary {
  errors: number;
  warnings: number;
  infos: number;
  variables: number;
  files: number;
  reads: number;
  fixes: number;
  dynamicAccess: number;
}

export interface AnalyzeOptions {
  configPath?: string;
  project?: string;
}

export interface AnalysisResult {
  protocolVersion: number;
  engineVersion: string;
  root: string;
  summary: Summary;
  findings: Finding[];
  variables: VariableReport[];
  files: SourceFile[];
  fixes: Fix[];
  dynamicAccess: ReadRef[];
  configSources?: string[];
}

export interface ApplyOutcome {
  applied: number;
  files: string[];
  backupDir?: string;
  errors: string[];
}

export interface FixApplyResult {
  outcome: ApplyOutcome;
  result: AnalysisResult;
}

export interface InitializeResult {
  protocolVersion: number;
  engineVersion: string;
  capabilities: {
    watch: boolean;
    fixApply: boolean;
  };
}

export function formatValueType(valueType: ValueType | null): string {
  if (valueType === null) return "string";
  if (typeof valueType === "string") return valueType;
  if ("enum" in valueType) return `enum(${valueType.enum.join(" | ")})`;
  if ("regex" in valueType) return `regex(/${valueType.regex}/)`;
  if ("range" in valueType) {
    const { min, max } = valueType.range;
    if (min !== null && max !== null) return `range(${min}..=${max})`;
    if (min !== null) return `range(>=${min})`;
    if (max !== null) return `range(<=${max})`;
    return "int";
  }
  const { min, max } = valueType.stringLength;
  if (min !== null && max !== null) return `string(${min}..=${max})`;
  if (min !== null) return `string(>=${min})`;
  if (max !== null) return `string(<=${max})`;
  return "string";
}

export function severityRank(severity: Severity): number {
  return severity === "error" ? 0 : severity === "warning" ? 1 : 2;
}

export interface RuleInfo {
  id: string;
  title: string;
  description: string;
  category: string;
  defaultSeverity: Severity;
  hint: string;
}

export interface IgnoreResult {
  file: string;
  entry: string;
  added: boolean;
  result: AnalysisResult;
}

export interface EnvDiffEntry {
  key: string;
  status: "onlyLeft" | "onlyRight" | "changed";
  leftValue?: string;
  rightValue?: string;
  leftLine?: number;
  rightLine?: number;
  masked: boolean;
}

export interface EnvDiffResult {
  left: string;
  right: string;
  entries: EnvDiffEntry[];
  leftErrors: string[];
  rightErrors: string[];
}

export interface EnvSyncResult {
  source: string;
  target: string;
  keys: string[];
  written: boolean;
  backupDir?: string;
}

export interface EnvGenerateTarget {
  target: string;
  keys: string[];
  written: boolean;
  backupDir?: string;
}

export interface EnvGenerateResult {
  target: string;
  keys: string[];
  written: boolean;
  backupDir?: string;
  targets?: EnvGenerateTarget[];
}

export interface GenerateApplyResult {
  generation: EnvGenerateResult;
  result: AnalysisResult;
}

export interface DoctorCheck {
  id: string;
  label: string;
  status: "ok" | "info" | "warning" | "error";
  message: string;
  hint?: string;
}

export interface DoctorResult {
  root: string;
  engineVersion: string;
  protocolVersion: number;
  ok: boolean;
  checks: DoctorCheck[];
}
