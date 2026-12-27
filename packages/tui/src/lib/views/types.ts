import type { Severity } from "@envpilot/engine";

/** Panes whose rows can be focused, selected and sorted. */
export type DataPane = "findings" | "files" | "variables" | "rules";
/** Every dashboard pane, including the read-only Source coverage summary. */
export type Pane = DataPane | "coverage";
/** Focus order and number shortcuts (1–5) for the single-screen dashboard. */
export const PANES: Pane[] = ["variables", "files", "coverage", "findings", "rules"];

export interface BarItem {
  label: string;
  count: number;
  severity?: Severity;
}
