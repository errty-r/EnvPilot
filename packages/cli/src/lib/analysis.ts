import {
  EngineError,
  analyzeOnce,
  severityRank,
  type AnalysisResult,
  type AnalyzeOptions,
  type Severity,
} from "@envpilot/engine";
import type { OutputFormat } from "../format";
import { fail } from "./terminal";

export async function withAnalysis(
  root: string,
  options?: AnalyzeOptions,
): Promise<AnalysisResult> {
  try {
    return await analyzeOnce(root, options);
  } catch (error) {
    if (error instanceof EngineError) fail(error.message);
    fail(error instanceof Error ? error.message : String(error));
  }
}

export function exitCodeFor(result: AnalysisResult, failOn: string): number {
  if (failOn === "never") return 0;
  const threshold = severityRank(failOn as Severity);
  return result.findings.some((f) => severityRank(f.severity) <= threshold) ? 1 : 0;
}

export function parseFailOn(value: string): "error" | "warning" | "info" | "never" {
  if (value === "error" || value === "warning" || value === "info" || value === "never")
    return value;
  fail(`invalid --fail-on value "${value}" (expected error, warning, info or never)`);
}

export function parseFormat(value: string): OutputFormat {
  if (value === "pretty" || value === "json" || value === "github" || value === "sarif")
    return value;
  fail(`invalid --format value "${value}" (expected pretty, json, github or sarif)`);
}
