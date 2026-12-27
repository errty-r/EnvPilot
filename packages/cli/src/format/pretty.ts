import type { AnalysisResult } from "@envpilot/engine";
import { paint } from "../lib/terminal";
import type { PrettyOptions } from "./types";
import { bold, count, dim, groupFindings, severityColor } from "./style";

export function formatPretty(result: AnalysisResult, options: PrettyOptions): string {
  const c = options.color;
  const lines: string[] = [];
  const { summary } = result;

  lines.push("");
  lines.push(
    `${bold("EnvPilot", c)} ${dim(`v${result.engineVersion}`, c)} ${dim("·", c)} ${result.root}`,
  );
  lines.push("");

  if (result.findings.length === 0) {
    lines.push(`${paint("✔", "green", c)} No problems found.`);
  } else {
    const counts = [
      paint(count(summary.errors, "error"), "red", c),
      paint(count(summary.warnings, "warning"), "yellow", c),
      paint(count(summary.infos, "info"), "cyan", c),
    ].join(dim(" · ", c));
    lines.push(`Found: ${counts}`);
    lines.push("");

    for (const [file, findings] of groupFindings(result.findings)) {
      lines.push(bold(file, c));
      for (const f of findings) {
        const loc = `${f.line ?? 1}${f.column !== undefined ? `:${f.column}` : ""}`;
        const sev = paint(f.severity.padEnd(7), severityColor(f.severity), c);
        const rule = dim(f.rule.padEnd(18), c);
        const fix = f.fixId ? paint(" [fix]", "green", c) : "";
        lines.push(`  ${dim(loc.padStart(6), c)}  ${sev} ${rule} ${f.message}${fix}`);
        if (f.hint) {
          lines.push(`  ${" ".repeat(6)}  ${dim(`↳ ${f.hint}`, c)}`);
        }
      }
      lines.push("");
    }
  }

  const stats = [
    count(summary.variables, "variable"),
    count(summary.reads, "read"),
    count(summary.files, "file"),
  ].join(dim(" · ", c));
  lines.push(dim(stats, c));

  if (summary.fixes > 0) {
    lines.push("");
    lines.push(
      `${paint("⚡", "green", c)} ${count(summary.fixes, "fix", "fixes")} available. ` +
        `Run ${dim("`envpilot fix --write`", c)} to apply them, or ${dim("`envpilot tui`", c)} to review each diff.`,
    );
  }
  if (result.dynamicAccess.length > 0) {
    lines.push(
      dim(
        `Dynamic environment access at ${count(result.dynamicAccess.length, "location")}: unused-key checks are relaxed.`,
        c,
      ),
    );
  }
  lines.push("");
  return lines.join("\n");
}
