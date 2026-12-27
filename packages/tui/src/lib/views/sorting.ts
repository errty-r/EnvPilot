import type { DataPane } from "./types";

export const SORT_MODES: Record<DataPane, readonly string[]> = {
  findings: ["severity", "file", "rule", "variable"],
  variables: ["name", "severity", "type"],
  files: ["severity", "name"],
  rules: ["severity", "count", "id"],
};

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function nextSortMode(view: DataPane, current: string): string {
  const modes = SORT_MODES[view];
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? modes[0]!;
}

export function defaultSortMode(view: DataPane): string {
  return SORT_MODES[view][0] ?? "severity";
}
