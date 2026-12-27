/**
 * Terminal palette helpers. When the terminal reports its colors (OSC 4/10/11
 * via OpenTUI's `renderer.getPalette()`), the `system` theme is derived from the
 * user's actual terminal palette and follows its light/dark mode, similar to how
 * OpenCode's TUI handles its `system` theme. Without a usable palette the TUI
 * falls back to built-in dark/light palettes.
 */
import type { ThemeColors, ThemeMode } from "./themes";

/** Structural subset of OpenTUI's `TerminalColors`. */
export interface TerminalPalette {
  defaultBackground?: string | null;
  defaultForeground?: string | null;
  palette?: Array<string | null>;
}

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Parses `#rgb`, `#rrggbb` or `#rrggbbaa` into RGB; returns null for anything else. */
export function parseColor(input: string | null | undefined): Rgb | null {
  if (!input) return null;
  const value = input.trim();
  if (!/^#[0-9a-fA-F]{3,8}$/.test(value)) return null;
  let hex = value.slice(1);
  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("");
  } else if (hex.length === 4) {
    hex = hex
      .slice(0, 3)
      .split("")
      .map((c) => c + c)
      .join("");
  } else if (hex.length === 8) {
    hex = hex.slice(0, 6);
  }
  if (hex.length !== 6) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function channel(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

export function rgbToHex(color: Rgb): string {
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/** Linear blend: `t = 0` returns `a`, `t = 1` returns `b`. */
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function colorDistance(a: Rgb, b: Rgb): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

/** Perceived brightness (0..255), same weights OpenCode uses for terminal backgrounds. */
export function brightness(color: Rgb): number {
  return (color.r * 299 + color.g * 587 + color.b * 114) / 1000;
}

export function modeFromBackground(background: string | null | undefined): ThemeMode | null {
  const rgb = parseColor(background);
  if (!rgb) return null;
  return brightness(rgb) > 128 ? "light" : "dark";
}

function paletteBackground(palette: TerminalPalette | null | undefined): string | null {
  if (!palette) return null;
  return palette.defaultBackground ?? palette.palette?.[0] ?? null;
}

function paletteForeground(palette: TerminalPalette | null | undefined): string | null {
  if (!palette) return null;
  return palette.defaultForeground ?? palette.palette?.[7] ?? null;
}

/** Infers light/dark mode from the terminal background color. */
export function modeFromTerminalPalette(
  palette: TerminalPalette | null | undefined,
): ThemeMode | null {
  return modeFromBackground(paletteBackground(palette));
}

/** Both a background and a foreground are required to derive a complete theme. */
export function isUsableTerminalPalette(palette: TerminalPalette | null | undefined): boolean {
  if (!palette) return false;
  return Boolean(parseColor(paletteBackground(palette)) && parseColor(paletteForeground(palette)));
}

/**
 * Mirrors OpenCode's priority: terminal palette background, then the renderer's
 * theme mode (DEC mode 2031 / OSC 11), then a caller fallback, then dark.
 */
export function resolveSystemMode(input: {
  palette?: TerminalPalette | null;
  rendererMode?: ThemeMode | null;
  fallback?: ThemeMode | null;
}): ThemeMode {
  return modeFromTerminalPalette(input.palette) ?? input.rendererMode ?? input.fallback ?? "dark";
}

const FALLBACK_WITH_PALETTE_LENGTH = 8;

const FALLBACK_ANSI = {
  dark: {
    red: "#f7768e",
    green: "#9ece6a",
    yellow: "#e0af68",
    blue: "#7aa2f7",
    magenta: "#bb9af7",
    cyan: "#7dcfff",
  },
  light: {
    red: "#c5304a",
    green: "#2f7d32",
    yellow: "#9a6700",
    blue: "#2b5fbf",
    magenta: "#8b3fbf",
    cyan: "#0b7285",
  },
} as const;

function ensureVisible(color: Rgb, background: Rgb, foreground: Rgb): Rgb {
  const minDistance = 60;
  if (colorDistance(color, background) >= minDistance) return color;
  // The accent would disappear into the background: keep its hue but move it
  // toward the terminal foreground until it is readable.
  for (const t of [0.35, 0.5, 0.65, 0.8]) {
    const candidate = mix(color, foreground, t);
    if (colorDistance(candidate, background) >= minDistance) return candidate;
  }
  return foreground;
}

/**
 * Builds a complete TUI palette from the terminal's own colors: the terminal
 * background/foreground become `bg`/`text`, ANSI colors 1-6 become status
 * accents, and surfaces/borders/selection are mixed from background + foreground.
 */
export function themeFromTerminalPalette(
  palette: TerminalPalette,
  mode?: ThemeMode,
): ThemeColors | null {
  if (!isUsableTerminalPalette(palette)) return null;
  const backgroundString = paletteBackground(palette)!;
  const foregroundString = paletteForeground(palette)!;
  const background = parseColor(backgroundString)!;
  const foreground = parseColor(foregroundString)!;
  const resolvedMode = mode ?? modeFromBackground(backgroundString) ?? "dark";
  const dark = resolvedMode === "dark";
  const fallback = FALLBACK_ANSI[resolvedMode];

  const ansi = (index: number, fallbackHex: string): Rgb => {
    const fromTerminal =
      palette.palette && palette.palette.length >= FALLBACK_WITH_PALETTE_LENGTH
        ? parseColor(palette.palette[index] ?? null)
        : null;
    return ensureVisible(fromTerminal ?? parseColor(fallbackHex)!, background, foreground);
  };

  const red = ansi(1, fallback.red);
  const green = ansi(2, fallback.green);
  const yellow = ansi(3, fallback.yellow);
  const blue = ansi(4, fallback.blue);
  const magenta = ansi(5, fallback.magenta);
  const cyan = ansi(6, fallback.cyan);

  const surface = (t: number) => mix(background, foreground, t);
  const selectedBase = mix(background, blue, dark ? 0.3 : 0.22);
  const selected =
    colorDistance(selectedBase, background) >= 30 ? selectedBase : surface(dark ? 0.22 : 0.16);

  return {
    bg: rgbToHex(background),
    bar: rgbToHex(surface(dark ? 0.08 : 0.055)),
    panel: rgbToHex(surface(dark ? 0.04 : 0.03)),
    selected: rgbToHex(selected),
    border: rgbToHex(surface(dark ? 0.2 : 0.16)),
    borderFocus: rgbToHex(blue),
    text: rgbToHex(foreground),
    dim: rgbToHex(mix(foreground, background, 0.38)),
    faint: rgbToHex(mix(foreground, background, 0.58)),
    red: rgbToHex(red),
    yellow: rgbToHex(yellow),
    green: rgbToHex(green),
    cyan: rgbToHex(cyan),
    magenta: rgbToHex(magenta),
    blue: rgbToHex(blue),
  };
}
