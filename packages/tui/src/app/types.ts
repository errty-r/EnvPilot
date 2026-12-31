import type { UiConfig } from "@envpilot/config";
import type { AnalysisResult, AnalyzeOptions, EngineClient, Severity } from "@envpilot/engine";
import type { PaletteItem } from "../components";
import type { Seg } from "../lib/detail";
import { defaultSortMode, type DataPane } from "../lib/views";

export type Filter = "all" | Severity;
export const FILTERS: Filter[] = ["all", "error", "warning", "info"];
export const MIN_WIDTH = 64;
export const MIN_HEIGHT = 24;

export type Overlay =
  | { kind: "fix"; fixId: string; busy: boolean; error?: string }
  | { kind: "bulk"; ids: string[]; titles: string[]; busy: boolean; error?: string }
  | {
      kind: "generate";
      targets: Array<{ target: string; keys: string[] }>;
      busy: boolean;
      error?: string;
      base: AnalysisResult;
    }
  | {
      kind: "sync";
      source: string;
      target: string;
      keys: string[];
      busy: boolean;
      error?: string;
      base: AnalysisResult;
    }
  | { kind: "details"; title: string; lines: Seg[][] }
  | { kind: "help" }
  | { kind: "palette"; query: string; index: number }
  | { kind: "settings"; row: number; original: UiConfig };

export interface AppCommand extends PaletteItem {
  keywords?: string;
  run: () => void;
}

export type SortState = Record<DataPane, string>;

export const INITIAL_SORTS: SortState = {
  findings: defaultSortMode("findings"),
  variables: defaultSortMode("variables"),
  files: defaultSortMode("files"),
  rules: "count",
};

export interface AppProps {
  root: string;
  options?: AnalyzeOptions;
  client: EngineClient;
  initialUi: UiConfig;
  configPath: string;
  warnings: string[];
  onQuit: () => void;
}
