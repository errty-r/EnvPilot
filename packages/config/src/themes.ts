/**
 * Theme registry for the EnvPilot TUI. Pure data, no OpenTUI imports, so the CLI
 * can list themes without pulling the terminal renderer into its binary.
 */

import { themeFromTerminalPalette, type TerminalPalette } from "./terminal-theme";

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

export const THEMES: Theme[] = [
  {
    id: "midnight",
    name: "Midnight",
    mode: "dark",
    colors: {
      bg: "#10131a",
      bar: "#171b26",
      panel: "#12151d",
      selected: "#2a3a5c",
      border: "#2c3447",
      borderFocus: "#4d6aa8",
      text: "#d5dbe8",
      dim: "#7b869e",
      faint: "#4a5368",
      red: "#f7768e",
      yellow: "#e0af68",
      green: "#9ece6a",
      cyan: "#7dcfff",
      magenta: "#bb9af7",
      blue: "#7aa2f7",
    },
  },
  {
    id: "dawn",
    name: "Dawn",
    mode: "light",
    colors: {
      bg: "#f6f7f9",
      bar: "#e9edf3",
      panel: "#fbfcfd",
      selected: "#cddbf5",
      border: "#c3ccda",
      borderFocus: "#4a6fd0",
      text: "#1c2333",
      dim: "#5c677d",
      faint: "#99a3b8",
      red: "#c5304a",
      yellow: "#9a6700",
      green: "#2f7d32",
      cyan: "#0b7285",
      magenta: "#8b3fbf",
      blue: "#2b5fbf",
    },
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    mode: "dark",
    colors: {
      bg: "#1a1b26",
      bar: "#16161e",
      panel: "#1f2335",
      selected: "#33467c",
      border: "#292e42",
      borderFocus: "#7aa2f7",
      text: "#c0caf5",
      dim: "#7982a9",
      faint: "#4b5470",
      red: "#f7768e",
      yellow: "#e0af68",
      green: "#9ece6a",
      cyan: "#7dcfff",
      magenta: "#bb9af7",
      blue: "#7aa2f7",
    },
  },
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    mode: "dark",
    colors: {
      bg: "#1e1e2e",
      bar: "#181825",
      panel: "#24273a",
      selected: "#45475a",
      border: "#313244",
      borderFocus: "#89b4fa",
      text: "#cdd6f4",
      dim: "#a6adc8",
      faint: "#6c7086",
      red: "#f38ba8",
      yellow: "#f9e2af",
      green: "#a6e3a1",
      cyan: "#89dceb",
      magenta: "#cba6f7",
      blue: "#89b4fa",
    },
  },
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    mode: "light",
    colors: {
      bg: "#eff1f5",
      bar: "#e6e9ef",
      panel: "#f7f8fb",
      selected: "#ccd0da",
      border: "#bcc0cc",
      borderFocus: "#1e66f5",
      text: "#4c4f69",
      dim: "#6c6f85",
      faint: "#9ca0b0",
      red: "#d20f39",
      yellow: "#df8e1d",
      green: "#40a02b",
      cyan: "#04a5e5",
      magenta: "#8839ef",
      blue: "#1e66f5",
    },
  },
  {
    id: "dracula",
    name: "Dracula",
    mode: "dark",
    colors: {
      bg: "#282a36",
      bar: "#21222c",
      panel: "#2b2d3a",
      selected: "#44475a",
      border: "#3a3d4d",
      borderFocus: "#bd93f9",
      text: "#f8f8f2",
      dim: "#a4a8bd",
      faint: "#6272a4",
      red: "#ff5555",
      yellow: "#f1fa8c",
      green: "#50fa7b",
      cyan: "#8be9fd",
      magenta: "#ff79c6",
      blue: "#bd93f9",
    },
  },
  {
    id: "nord",
    name: "Nord",
    mode: "dark",
    colors: {
      bg: "#2e3440",
      bar: "#272c36",
      panel: "#333a47",
      selected: "#434c5e",
      border: "#3b4252",
      borderFocus: "#88c0d0",
      text: "#eceff4",
      dim: "#a3adbf",
      faint: "#616e88",
      red: "#bf616a",
      yellow: "#ebcb8b",
      green: "#a3be8c",
      cyan: "#88c0d0",
      magenta: "#b48ead",
      blue: "#81a1c1",
    },
  },
  {
    id: "gruvbox-dark",
    name: "Gruvbox Dark",
    mode: "dark",
    colors: {
      bg: "#282828",
      bar: "#1d2021",
      panel: "#32302f",
      selected: "#504945",
      border: "#3c3836",
      borderFocus: "#fabd2f",
      text: "#ebdbb2",
      dim: "#a89984",
      faint: "#665c54",
      red: "#fb4934",
      yellow: "#fabd2f",
      green: "#b8bb26",
      cyan: "#8ec07c",
      magenta: "#d3869b",
      blue: "#83a598",
    },
  },
  {
    id: "gruvbox-light",
    name: "Gruvbox Light",
    mode: "light",
    colors: {
      bg: "#fbf1c7",
      bar: "#f2e5bc",
      panel: "#f9f5d7",
      selected: "#d5c4a1",
      border: "#d5c4a1",
      borderFocus: "#076678",
      text: "#3c3836",
      dim: "#665c54",
      faint: "#a89984",
      red: "#9d0006",
      yellow: "#b57614",
      green: "#79740e",
      cyan: "#427b58",
      magenta: "#8f3f71",
      blue: "#076678",
    },
  },
  {
    id: "solarized-dark",
    name: "Solarized Dark",
    mode: "dark",
    colors: {
      bg: "#002b36",
      bar: "#073642",
      panel: "#0a3542",
      selected: "#174652",
      border: "#1c4a56",
      borderFocus: "#268bd2",
      text: "#eee8d5",
      dim: "#93a1a1",
      faint: "#586e75",
      red: "#dc322f",
      yellow: "#b58900",
      green: "#859900",
      cyan: "#2aa198",
      magenta: "#d33682",
      blue: "#268bd2",
    },
  },
  {
    id: "solarized-light",
    name: "Solarized Light",
    mode: "light",
    colors: {
      bg: "#fdf6e3",
      bar: "#eee8d5",
      panel: "#fffbf0",
      selected: "#dfd7c0",
      border: "#d3cbb8",
      borderFocus: "#268bd2",
      text: "#073642",
      dim: "#586e75",
      faint: "#93a1a1",
      red: "#dc322f",
      yellow: "#b58900",
      green: "#859900",
      cyan: "#2aa198",
      magenta: "#d33682",
      blue: "#268bd2",
    },
  },
  {
    id: "one-dark",
    name: "One Dark",
    mode: "dark",
    colors: {
      bg: "#282c34",
      bar: "#21252b",
      panel: "#2c313a",
      selected: "#3e4452",
      border: "#3b4048",
      borderFocus: "#61afef",
      text: "#abb2bf",
      dim: "#828997",
      faint: "#5c6370",
      red: "#e06c75",
      yellow: "#e5c07b",
      green: "#98c379",
      cyan: "#56b6c2",
      magenta: "#c678dd",
      blue: "#61afef",
    },
  },
  {
    id: "monokai",
    name: "Monokai",
    mode: "dark",
    colors: {
      bg: "#272822",
      bar: "#1e1f1c",
      panel: "#2f3029",
      selected: "#49483e",
      border: "#3e3d32",
      borderFocus: "#a6e22e",
      text: "#f8f8f2",
      dim: "#a6a69c",
      faint: "#75715e",
      red: "#f92672",
      yellow: "#e6db74",
      green: "#a6e22e",
      cyan: "#66d9ef",
      magenta: "#ae81ff",
      blue: "#66d9ef",
    },
  },
  {
    id: "rose-pine",
    name: "Rose Pine",
    mode: "dark",
    colors: {
      bg: "#191724",
      bar: "#1f1d2e",
      panel: "#26233a",
      selected: "#403d52",
      border: "#2f2b46",
      borderFocus: "#c4a7e7",
      text: "#e0def4",
      dim: "#908caa",
      faint: "#6e6a86",
      red: "#eb6f92",
      yellow: "#f6c177",
      green: "#5fb3a1",
      cyan: "#9ccfd8",
      magenta: "#ebbcba",
      blue: "#c4a7e7",
    },
  },
  {
    id: "everforest",
    name: "Everforest",
    mode: "dark",
    colors: {
      bg: "#2d353b",
      bar: "#272e33",
      panel: "#343f44",
      selected: "#475258",
      border: "#3d484d",
      borderFocus: "#a7c080",
      text: "#d3c6aa",
      dim: "#9da9a0",
      faint: "#7a8478",
      red: "#e67e80",
      yellow: "#dbbc7f",
      green: "#a7c080",
      cyan: "#83c092",
      magenta: "#d699b6",
      blue: "#7fbbb3",
    },
  },
];

const THEME_BY_ID = new Map(THEMES.map((theme) => [theme.id, theme]));
const SYSTEM_DARK = THEME_BY_ID.get("midnight")!;
const SYSTEM_LIGHT = THEME_BY_ID.get("dawn")!;

/** All selectable theme ids, starting with `system`. */
export const THEME_IDS: string[] = [SYSTEM_THEME_ID, ...THEMES.map((theme) => theme.id)];

export function isThemeId(id: string): boolean {
  return id === SYSTEM_THEME_ID || THEME_BY_ID.has(id);
}

/**
 * Resolves a theme id to a concrete palette. `system` follows `systemMode` and,
 * when the terminal reported its palette, derives its colors from that palette
 * (like OpenCode's system theme); otherwise it uses the built-in dark/light base.
 */
export function resolveTheme(
  id: string,
  systemMode: ThemeMode = "dark",
  terminalPalette?: TerminalPalette | null,
): Theme {
  if (id === SYSTEM_THEME_ID) {
    const derived = terminalPalette
      ? themeFromTerminalPalette(terminalPalette, systemMode)
      : null;
    const colors =
      derived ?? (systemMode === "light" ? SYSTEM_LIGHT : SYSTEM_DARK).colors;
    return {
      id: SYSTEM_THEME_ID,
      name: `System (${systemMode})`,
      mode: systemMode,
      colors,
    };
  }
  return (
    THEME_BY_ID.get(id) ??
    resolveTheme(SYSTEM_THEME_ID, systemMode, terminalPalette)
  );
}

/** Resolves a theme id even if it is unknown (falls back to system). */
export function resolveThemeSafe(
  id: string,
  systemMode: ThemeMode = "dark",
  terminalPalette?: TerminalPalette | null,
): Theme {
  return isThemeId(id)
    ? resolveTheme(id, systemMode, terminalPalette)
    : resolveTheme(SYSTEM_THEME_ID, systemMode, terminalPalette);
}

export function nextThemeId(current: string): string {
  const index = THEME_IDS.indexOf(current);
  return THEME_IDS[(index + 1) % THEME_IDS.length] ?? SYSTEM_THEME_ID;
}

export interface ThemeChoice {
  id: string;
  name: string;
  mode: ThemeMode | null;
  isSystem: boolean;
}

/** Human-readable list for `envpilot themes` and docs. */
export function themeChoices(): ThemeChoice[] {
  return [
    { id: SYSTEM_THEME_ID, name: "System", mode: null, isSystem: true },
    ...THEMES.map((theme) => ({
      id: theme.id,
      name: theme.name,
      mode: theme.mode,
      isSystem: false,
    })),
  ];
}
