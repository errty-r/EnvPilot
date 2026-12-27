import type { AnalysisResult } from "@envpilot/engine";
import { formatGithub } from "./github";
import { formatJson } from "./json";
import { formatPretty } from "./pretty";
import { formatSarif } from "./sarif";
import type { OutputFormat, PrettyOptions } from "./types";

export type { OutputFormat, PrettyOptions };
export { formatGithub, formatJson, formatPretty, formatSarif };

export function formatResult(result: AnalysisResult, format: OutputFormat, color: boolean): string {
  switch (format) {
    case "json":
      return formatJson(result);
    case "github":
      return formatGithub(result);
    case "sarif":
      return formatSarif(result);
    default:
      return formatPretty(result, { color });
  }
}
