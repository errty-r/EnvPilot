import type { AnalysisResult } from "@envpilot/engine";

export function formatJson(result: AnalysisResult): string {
  return JSON.stringify(result, null, 2);
}
