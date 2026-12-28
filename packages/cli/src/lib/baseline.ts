import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AnalysisResult, Finding } from "@envpilot/engine";

export interface BaselineFinding {
  rule: string;
  message: string;
  variable?: string;
  file?: string;
}

interface BaselineFile {
  version: 1;
  findings: BaselineFinding[];
}

function fingerprint(finding: BaselineFinding): string {
  return JSON.stringify([
    finding.rule,
    finding.file ?? "",
    finding.variable ?? "",
    finding.message,
  ]);
}

/** Rebuilds summary counts and keeps only fixes still referenced by findings. */
export function withFindings(result: AnalysisResult, findings: Finding[]): AnalysisResult {
  const remainingIds = new Set(findings.map((finding) => finding.fixId).filter(Boolean));
  const fixes = result.fixes.filter((fix) => remainingIds.has(fix.id));
  const count = (severity: Finding["severity"]) =>
    findings.filter((finding) => finding.severity === severity).length;
  return {
    ...result,
    summary: {
      ...result.summary,
      errors: count("error"),
      warnings: count("warning"),
      infos: count("info"),
      fixes: fixes.length,
    },
    findings,
    fixes,
  };
}

/** Keeps findings whose file changed (fileless project findings are kept). */
export function filterResultToFiles(result: AnalysisResult, files: Set<string>): AnalysisResult {
  const findings = result.findings.filter(
    (finding) => finding.file === undefined || files.has(finding.file),
  );
  return withFindings(result, findings);
}

export function loadBaseline(path: string): BaselineFinding[] {
  if (!existsSync(path)) {
    throw new Error(`baseline file not found: ${path} (create it with --update-baseline)`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `invalid baseline JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const candidate = parsed as Partial<BaselineFile> | null;
  if (!candidate || candidate.version !== 1 || !Array.isArray(candidate.findings)) {
    throw new Error(`invalid baseline file ${path}: expected {"version":1,"findings":[...]}`);
  }
  for (const entry of candidate.findings) {
    if (
      !entry ||
      typeof entry.rule !== "string" ||
      typeof entry.message !== "string" ||
      (entry.file !== undefined && typeof entry.file !== "string") ||
      (entry.variable !== undefined && typeof entry.variable !== "string")
    ) {
      throw new Error(`invalid finding entry in baseline ${path}`);
    }
  }
  return candidate.findings as BaselineFinding[];
}

function sortBaseline(entries: BaselineFinding[]): BaselineFinding[] {
  return entries.toSorted((a, b) => fingerprint(a).localeCompare(fingerprint(b)));
}

export function writeBaseline(path: string, result: AnalysisResult): number {
  const findings: BaselineFinding[] = result.findings.map((finding) => ({
    rule: finding.rule,
    message: finding.message,
    ...(finding.variable !== undefined ? { variable: finding.variable } : {}),
    ...(finding.file !== undefined ? { file: finding.file } : {}),
  }));
  const payload: BaselineFile = { version: 1, findings: sortBaseline(findings) };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.envpilot-${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`);
  renameSync(tmp, path);
  return findings.length;
}

/** Drops one occurrence per baseline entry so matching is count-aware and line-independent. */
export function applyBaseline(result: AnalysisResult, entries: BaselineFinding[]): AnalysisResult {
  const remaining = new Map<string, number>();
  for (const entry of entries) {
    const key = fingerprint(entry);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  const findings = result.findings.filter((finding) => {
    const key = fingerprint(finding);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
      return false;
    }
    return true;
  });
  return withFindings(result, findings);
}
