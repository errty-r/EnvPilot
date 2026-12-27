import type { AnalysisResult } from "@envpilot/engine";

function githubEscapeData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function githubEscapeProperty(value: string): string {
  return githubEscapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function formatGithub(result: AnalysisResult): string {
  const lines: string[] = [];
  for (const f of result.findings) {
    const command =
      f.severity === "error" ? "error" : f.severity === "warning" ? "warning" : "notice";
    const props: string[] = [];
    if (f.file) props.push(`file=${githubEscapeProperty(f.file)}`);
    if (f.line !== undefined) props.push(`line=${f.line}`);
    if (f.column !== undefined) props.push(`col=${f.column}`);
    if (f.variable) props.push(`title=${githubEscapeProperty(`${f.rule} (${f.variable})`)}`);
    else props.push(`title=${githubEscapeProperty(f.rule)}`);
    const hint = f.hint ? ` — ${f.hint}` : "";
    lines.push(`::${command} ${props.join(",")}::${githubEscapeData(f.message + hint)}`);
  }
  return lines.join("\n");
}
