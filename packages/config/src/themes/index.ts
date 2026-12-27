import { themeFromTerminalPalette, type TerminalPalette } from "../terminal-theme";
import { SYSTEM_THEME_ID, type Theme, type ThemeChoice, type ThemeMode } from "./types";
import { THEMES } from "./palettes";

export * from "./types";
export * from "./palettes";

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
    const derived = terminalPalette ? themeFromTerminalPalette(terminalPalette, systemMode) : null;
    const colors = derived ?? (systemMode === "light" ? SYSTEM_LIGHT : SYSTEM_DARK).colors;
    return {
      id: SYSTEM_THEME_ID,
      name: `System (${systemMode})`,
      mode: systemMode,
      colors,
    };
  }
  return THEME_BY_ID.get(id) ?? resolveTheme(SYSTEM_THEME_ID, systemMode, terminalPalette);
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
