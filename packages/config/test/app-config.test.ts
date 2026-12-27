import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_APP_CONFIG,
  DEFAULT_APP_CONFIG_TOML,
  SYSTEM_THEME_ID,
  THEMES,
  THEME_IDS,
  applyUiOverrides,
  createDefaultAppConfig,
  defaultConfigPath,
  detectModeFromColorFgbg,
  isThemeId,
  loadAppConfig,
  nextThemeId,
  renderAppConfigToml,
  resolveTheme,
  saveAppConfig,
  themeChoices,
} from "../src/index";

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "envpilot-config-test-"));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe("theme registry", () => {
  test("has many themes plus the mandatory system theme", () => {
    expect(THEMES.length).toBeGreaterThanOrEqual(12);
    expect(THEME_IDS[0]).toBe("system");
    expect(isThemeId("system")).toBe(true);
    expect(isThemeId("tokyo-night")).toBe(true);
    expect(isThemeId("nope")).toBe(false);
    const ids = new Set(THEMES.map((t) => t.id));
    expect(ids.size).toBe(THEMES.length);
    expect(themeChoices().length).toBe(THEMES.length + 1);
  });

  test("every theme defines all palette colors as hex values", () => {
    const keys = [
      "bg",
      "bar",
      "panel",
      "selected",
      "border",
      "borderFocus",
      "text",
      "dim",
      "faint",
      "red",
      "yellow",
      "green",
      "cyan",
      "magenta",
      "blue",
    ] as const;
    for (const theme of THEMES) {
      for (const key of keys) {
        expect(theme.colors[key]).toMatch(/^#[0-9a-f]{6}$/i);
      }
      expect(["dark", "light"]).toContain(theme.mode);
    }
    expect(THEMES.some((t) => t.mode === "light")).toBe(true);
    expect(THEMES.some((t) => t.mode === "dark")).toBe(true);
  });

  test("system theme follows light and dark modes", () => {
    const dark = resolveTheme("system", "dark");
    const light = resolveTheme("system", "light");
    expect(dark.id).toBe(SYSTEM_THEME_ID);
    expect(dark.mode).toBe("dark");
    expect(light.mode).toBe("light");
    expect(dark.colors.bg).not.toBe(light.colors.bg);
    expect(resolveTheme("nord", "light").id).toBe("nord");
    expect(resolveTheme("unknown-theme", "dark").id).toBe(SYSTEM_THEME_ID);
  });

  test("nextThemeId cycles through all themes including system", () => {
    let id = SYSTEM_THEME_ID;
    const seen: string[] = [];
    for (let i = 0; i < THEME_IDS.length; i++) {
      seen.push(id);
      id = nextThemeId(id);
    }
    expect(id).toBe(SYSTEM_THEME_ID);
    expect(new Set(seen).size).toBe(THEME_IDS.length);
  });
});

describe("app config", () => {
  test("default path honors ENVPILOT_CONFIG and XDG_CONFIG_HOME", () => {
    expect(defaultConfigPath({ ENVPILOT_CONFIG: "/custom.toml" } as NodeJS.ProcessEnv)).toBe(
      "/custom.toml",
    );
    expect(
      defaultConfigPath({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/u" } as NodeJS.ProcessEnv),
    ).toBe("/xdg/envpilot/config.toml");
    expect(defaultConfigPath({ HOME: "/home/u" } as NodeJS.ProcessEnv)).toBe(
      "/home/u/.config/envpilot/config.toml",
    );
  });

  test("missing config returns defaults", () => {
    const dir = tempDir();
    const loaded = loadAppConfig({ path: join(dir, "config.toml") });
    expect(loaded.exists).toBe(false);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config).toEqual(DEFAULT_APP_CONFIG);
  });

  test("loads theme and background from TOML", () => {
    const dir = tempDir();
    const path = join(dir, "config.toml");
    writeFileSync(path, `[ui]\ntheme = "tokyo-night"\nbackground = false\nborder = "straight"\n`);
    const loaded = loadAppConfig({ path });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.ui.theme).toBe("tokyo-night");
    expect(loaded.config.ui.background).toBe(false);
    expect(loaded.config.ui.border).toBe("straight");
  });

  test("partial config keeps defaults for missing keys", () => {
    const dir = tempDir();
    const path = join(dir, "config.toml");
    writeFileSync(path, `[ui]\ntheme = "nord"\n`);
    const loaded = loadAppConfig({ path });
    expect(loaded.config.ui).toEqual({ theme: "nord", background: true, border: "rounded" });
  });

  test("bad values produce warnings and fall back to defaults", () => {
    const dir = tempDir();
    const path = join(dir, "config.toml");
    writeFileSync(path, `[ui]\ntheme = "does-not-exist"\nbackground = "yes"\nborder = "curvy"\n`);
    const loaded = loadAppConfig({ path });
    expect(loaded.config.ui).toEqual({ theme: "system", background: true, border: "rounded" });
    expect(loaded.warnings.length).toBe(3);
    expect(loaded.warnings[0]).toContain("unknown ui.theme");
    expect(loaded.warnings[1]).toContain("ui.background");
    expect(loaded.warnings[2]).toContain("ui.border");
  });

  test("broken TOML produces a warning instead of throwing", () => {
    const dir = tempDir();
    const path = join(dir, "config.toml");
    writeFileSync(path, `[ui\ntheme = "nord"\n`);
    const loaded = loadAppConfig({ path });
    expect(loaded.config).toEqual(DEFAULT_APP_CONFIG);
    expect(loaded.warnings[0]).toContain("cannot parse");
  });

  test("createDefaultAppConfig writes template and never overwrites", () => {
    const dir = tempDir();
    const path = join(dir, "nested", "config.toml");
    const first = createDefaultAppConfig(path);
    expect(first.created).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(DEFAULT_APP_CONFIG_TOML);
    expect(readFileSync(path, "utf8")).toContain('border = "rounded"');
    expect(loadAppConfig({ path }).config).toEqual(DEFAULT_APP_CONFIG);

    writeFileSync(path, `[ui]\ntheme = "dracula"\n`);
    const second = createDefaultAppConfig(path);
    expect(second.created).toBe(false);
    expect(readFileSync(path, "utf8")).toContain("dracula");
  });

  test("applyUiOverrides applies valid overrides only", () => {
    const base = { theme: "nord", background: true, border: "rounded" as const };
    expect(
      applyUiOverrides(base, { theme: "dracula", background: false, border: "straight" }),
    ).toEqual({
      theme: "dracula",
      background: false,
      border: "straight",
    });
    expect(applyUiOverrides(base, { theme: "bogus" }).theme).toBe("nord");
    expect(applyUiOverrides(base, { background: false }).background).toBe(false);
    expect(applyUiOverrides(base, { border: "curvy" as never }).border).toBe("rounded");
    expect(base.theme).toBe("nord");
  });

  test("loads straight border style from TOML", () => {
    const dir = tempDir();
    const path = join(dir, "config.toml");
    writeFileSync(path, `[ui]\nborder = "straight"\n`);
    const loaded = loadAppConfig({ path });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.ui).toEqual({ theme: "system", background: true, border: "straight" });
  });

  test("renderAppConfigToml and saveAppConfig round-trip UI settings", () => {
    const dir = tempDir();
    const path = join(dir, "nested", "config.toml");
    const ui = { theme: "dracula", background: false, border: "straight" as const };
    const rendered = renderAppConfigToml(ui);
    expect(rendered).toContain('theme = "dracula"');
    expect(rendered).toContain("background = false");
    expect(rendered).toContain('border = "straight"');

    const saved = saveAppConfig(path, ui);
    expect(saved).toBe(path);
    expect(existsSync(path)).toBe(true);
    const loaded = loadAppConfig({ path });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.ui).toEqual(ui);
  });

  test("saveAppConfig normalizes invalid values and leaves no temp files", () => {
    const dir = tempDir();
    const path = join(dir, "config.toml");
    saveAppConfig(path, { theme: "does-not-exist", background: true, border: "curvy" as never });
    const loaded = loadAppConfig({ path });
    expect(loaded.config.ui).toEqual({ theme: "system", background: true, border: "rounded" });
    const files = require("node:fs").readdirSync(dir) as string[];
    expect(files).toEqual(["config.toml"]);
  });

  test("COLORFGBG heuristic", () => {
    expect(detectModeFromColorFgbg("15;0")).toBe("dark");
    expect(detectModeFromColorFgbg("0;15")).toBe("light");
    expect(detectModeFromColorFgbg("0;7")).toBe("light");
    expect(detectModeFromColorFgbg("0;8")).toBe("dark");
    expect(detectModeFromColorFgbg(undefined)).toBeNull();
    expect(detectModeFromColorFgbg("garbage")).toBeNull();
  });
});
