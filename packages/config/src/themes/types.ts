export type ThemeMode = "dark" | "light";

export interface ThemeColors {
  /** Screen background. */
  bg: string;
  /** Header, summary and footer bars. */
  bar: string;
  /** Panel fill inside the bordered panes. */
  panel: string;
  /** Selected list row. */
  selected: string;
  border: string;
  borderFocus: string;
  text: string;
  dim: string;
  faint: string;
  red: string;
  yellow: string;
  green: string;
  cyan: string;
  magenta: string;
  blue: string;
}

export interface Theme {
  id: string;
  name: string;
  mode: ThemeMode;
  colors: ThemeColors;
}

export const SYSTEM_THEME_ID = "system";

export interface ThemeChoice {
  id: string;
  name: string;
  mode: ThemeMode | null;
  isSystem: boolean;
}
