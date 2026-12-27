import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { SYSTEM_THEME_ID, isThemeId, type ThemeMode } from "./themes";

/** Panel border shape. */
export type BorderStyle = "rounded" | "straight";

export function isBorderStyle(value: unknown): value is BorderStyle {
  return value === "rounded" || value === "straight";
}

/** User-facing application settings stored in `~/.config/envpilot/config.toml`. */
export interface UiConfig {
  /** Theme id (`system` or one from `THEMES`). */
  theme: string;
  /** When false the TUI never fills backgrounds, keeping the terminal transparent. */
  background: boolean;
  /** Panel borders: rounded corners or straight lines. */
  border: BorderStyle;
}

export interface AppConfig {
  ui: UiConfig;
}

export const DEFAULT_APP_CONFIG: AppConfig = {
  ui: { theme: SYSTEM_THEME_ID, background: true, border: "rounded" },
};

export const DEFAULT_APP_CONFIG_TOML = `# EnvPilot user configuration.
# Project analysis settings live in envpilot.toml inside the project.

[ui]
# "system" follows your terminal's light/dark mode, or pick a theme from \`envpilot themes\`.
theme = "system"

# Set to false to keep your terminal background (the TUI becomes transparent).
background = true

# Panel borders: "rounded" or "straight".
border = "rounded"
`;

/** Path of the user config: `ENVPILOT_CONFIG`, else `$XDG_CONFIG_HOME/envpilot/config.toml`, else `~/.config/envpilot/config.toml`. */
export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ENVPILOT_CONFIG) return env.ENVPILOT_CONFIG;
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return join(base, "envpilot", "config.toml");
}

export interface LoadedAppConfig {
  config: AppConfig;
  path: string;
  exists: boolean;
  warnings: string[];
}

export interface LoadAppConfigOptions {
  path?: string;
  env?: NodeJS.ProcessEnv;
}

/** Loads the user config. Missing files and bad values fall back to defaults. */
export function loadAppConfig(options: LoadAppConfigOptions = {}): LoadedAppConfig {
  const env = options.env ?? process.env;
  const path = options.path ?? defaultConfigPath(env);
  const warnings: string[] = [];
  const config: AppConfig = { ui: { ...DEFAULT_APP_CONFIG.ui } };

  if (!existsSync(path)) {
    return { config, path, exists: false, warnings };
  }

  try {
    const parsed = parseToml(readFileSync(path, "utf8")) as Record<string, unknown>;
    const ui = parsed.ui;
    if (ui === undefined) {
      return { config, path, exists: true, warnings };
    }
    if (typeof ui !== "object" || ui === null || Array.isArray(ui)) {
      warnings.push(`config: [ui] in ${path} must be a table; using defaults`);
      return { config, path, exists: true, warnings };
    }
    const table = ui as Record<string, unknown>;
    if (table.theme !== undefined) {
      if (typeof table.theme === "string" && isThemeId(table.theme)) {
        config.ui.theme = table.theme;
      } else {
        warnings.push(
          `config: unknown ui.theme ${JSON.stringify(table.theme)} in ${path}; using "${SYSTEM_THEME_ID}" (run \`envpilot themes\`)`,
        );
      }
    }
    if (table.background !== undefined) {
      if (typeof table.background === "boolean") {
        config.ui.background = table.background;
      } else {
        warnings.push(`config: ui.background in ${path} must be true or false; using true`);
      }
    }
    if (table.border !== undefined) {
      if (isBorderStyle(table.border)) {
        config.ui.border = table.border;
      } else {
        warnings.push(
          `config: ui.border in ${path} must be "rounded" or "straight"; using "rounded"`,
        );
      }
    }
  } catch (error) {
    warnings.push(
      `config: cannot parse ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { config, path, exists: true, warnings };
}

/** Renders the canonical commented TOML for the given UI settings. */
export function renderAppConfigToml(ui: UiConfig): string {
  const theme = isThemeId(ui.theme) ? ui.theme : SYSTEM_THEME_ID;
  const border = isBorderStyle(ui.border) ? ui.border : "rounded";
  return `# EnvPilot user configuration.
# Project analysis settings live in envpilot.toml inside the project.

[ui]
# "system" follows your terminal's light/dark mode, or pick a theme from \`envpilot themes\`.
theme = "${theme}"

# Set to false to keep your terminal background (the TUI becomes transparent).
background = ${ui.background ? "true" : "false"}

# Panel borders: "rounded" or "straight".
border = "${border}"
`;
}

/** Atomically writes UI settings to the user config file. */
export function saveAppConfig(path: string, ui: UiConfig): string {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(tmp, renderAppConfigToml(ui));
  renameSync(tmp, path);
  return path;
}

export interface CreateConfigResult {
  created: boolean;
  path: string;
}

/** Writes the commented default config if it does not exist yet. */
export function createDefaultAppConfig(path: string = defaultConfigPath()): CreateConfigResult {
  if (existsSync(path)) {
    return { created: false, path };
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, DEFAULT_APP_CONFIG_TOML);
  return { created: true, path };
}

export interface UiOverrides {
  theme?: string;
  background?: boolean;
  border?: BorderStyle;
}

/** Applies CLI overrides on top of loaded UI settings without mutating the input. */
export function applyUiOverrides(ui: UiConfig, overrides: UiOverrides): UiConfig {
  return {
    theme: overrides.theme !== undefined && isThemeId(overrides.theme) ? overrides.theme : ui.theme,
    background: overrides.background ?? ui.background,
    border: isBorderStyle(overrides.border) ? overrides.border : ui.border,
  };
}

/**
 * Infers the terminal background mode from `COLORFGBG` (as exported by some
 * terminals). Returns null when the value is missing or unparseable.
 */
export function detectModeFromColorFgbg(value: string | undefined): ThemeMode | null {
  if (!value) return null;
  const parts = value.split(";");
  const background = Number(parts[parts.length - 1]);
  if (!Number.isInteger(background) || background < 0 || background > 15) return null;
  // 7 is white and 9-15 are bright colors; 0-6 and 8 are dark.
  return background === 7 || background >= 9 ? "light" : "dark";
}

/** Fallback heuristic used when the terminal does not report its theme mode. */
export function detectSystemMode(env: NodeJS.ProcessEnv = process.env): ThemeMode {
  return detectModeFromColorFgbg(env.COLORFGBG) ?? "dark";
}
