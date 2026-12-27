import type { AnalysisResult } from "@envpilot/engine";
import { compareText } from "./sorting";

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
