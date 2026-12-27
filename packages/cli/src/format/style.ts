import type { Finding, Severity } from "@envpilot/engine";
import { count, paint, type TerminalColor } from "../lib/terminal";

export function severityColor(severity: Severity): TerminalColor {
  return severity === "error" ? "red" : severity === "warning" ? "yellow" : "cyan";
}

export function groupFindings(findings: Finding[]): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  const sorted = findings.toSorted((a, b) => {
    const fa = a.file ?? "\uffff";
    const fb = b.file ?? "\uffff";
    if (fa !== fb) return fa < fb ? -1 : 1;
    const la = a.line ?? 0;
    const lb = b.line ?? 0;
    if (la !== lb) return la - lb;
    const ca = a.column ?? 0;
    const cb = b.column ?? 0;
    if (ca !== cb) return ca - cb;
    return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0;
  });
  for (const finding of sorted) {
    const key = finding.file ?? "(project)";
    const list = groups.get(key);
    if (list) list.push(finding);
    else groups.set(key, [finding]);
  }
  return groups;
}

export function bold(text: string, enabled: boolean): string {
  return paint(text, "bold", enabled);
}

export function dim(text: string, enabled: boolean): string {
  return paint(text, "dim", enabled);
}

export { count, paint };
