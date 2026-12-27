import { describe, expect, test } from "bun:test";
import {
  brightness,
  isUsableTerminalPalette,
  modeFromBackground,
  modeFromTerminalPalette,
  parseColor,
  resolveSystemMode,
  resolveTheme,
  themeFromTerminalPalette,
  type TerminalPalette,
  type ThemeColors,
} from "../src/index";

const darkPalette: TerminalPalette = {
  defaultBackground: "#101820",
  defaultForeground: "#e6edf3",
  palette: ["#101820", "#ff5555", "#50fa7b", "#f1fa8c", "#6272a4", "#ff79c6", "#8be9fd", "#f8f8f2"],
};

const lightPalette: TerminalPalette = {
  defaultBackground: "#ffffff",
  defaultForeground: "#1f2328",
  palette: ["#ffffff", "#cf222e", "#116329", "#9a6700", "#0969da", "#8250df", "#1b7c83", "#1f2328"],
};

const colorKeys: Array<keyof ThemeColors> = [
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
];

describe("terminal palette parsing", () => {
  test("parseColor understands 3, 6 and 8 digit hex values", () => {
    expect(parseColor("#abc")).toEqual({ r: 170, g: 187, b: 204 });
    expect(parseColor("#101820")).toEqual({ r: 16, g: 24, b: 32 });
    expect(parseColor("#101820ff")).toEqual({ r: 16, g: 24, b: 32 });
    expect(parseColor("rgb:10/18/20")).toBeNull();
    expect(parseColor("")).toBeNull();
    expect(parseColor(null)).toBeNull();
    expect(parseColor("#12345")).toBeNull();
  });

  test("brightness and background mode detection", () => {
    expect(brightness({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(brightness({ r: 255, g: 255, b: 255 })).toBe(255);
    expect(modeFromBackground("#101820")).toBe("dark");
    expect(modeFromBackground("#ffffff")).toBe("light");
    expect(modeFromBackground("#000000")).toBe("dark");
    expect(modeFromBackground(null)).toBeNull();
  });

  test("modeFromTerminalPalette prefers defaultBackground and falls back to palette[0]", () => {
    expect(modeFromTerminalPalette(darkPalette)).toBe("dark");
    expect(modeFromTerminalPalette(lightPalette)).toBe("light");
    expect(modeFromTerminalPalette({ defaultBackground: null, palette: ["#fafafa"] })).toBe(
      "light",
    );
    expect(modeFromTerminalPalette({ palette: [] })).toBeNull();
    expect(modeFromTerminalPalette(null)).toBeNull();
  });

  test("isUsableTerminalPalette requires both background and foreground", () => {
    expect(isUsableTerminalPalette(darkPalette)).toBe(true);
    expect(isUsableTerminalPalette(lightPalette)).toBe(true);
    expect(isUsableTerminalPalette({ defaultBackground: "#000000" })).toBe(false);
    expect(isUsableTerminalPalette({ defaultForeground: "#ffffff" })).toBe(false);
    expect(
      isUsableTerminalPalette({
        palette: ["#000000", null, null, null, null, null, null, "#ffffff"],
      }),
    ).toBe(true);
    expect(isUsableTerminalPalette({ palette: [] })).toBe(false);
    expect(isUsableTerminalPalette(null)).toBe(false);
  });
});

describe("system mode resolution", () => {
  test("palette background wins over renderer mode and fallback", () => {
    expect(
      resolveSystemMode({ palette: lightPalette, rendererMode: "dark", fallback: "dark" }),
    ).toBe("light");
    expect(
      resolveSystemMode({ palette: darkPalette, rendererMode: "light", fallback: "light" }),
    ).toBe("dark");
  });

  test("renderer mode is used when the palette has no background", () => {
    expect(resolveSystemMode({ palette: {}, rendererMode: "light", fallback: "dark" })).toBe(
      "light",
    );
    expect(resolveSystemMode({ palette: null, rendererMode: "dark", fallback: "light" })).toBe(
      "dark",
    );
  });

  test("fallback and dark default are used last", () => {
    expect(resolveSystemMode({ palette: null, rendererMode: null, fallback: "light" })).toBe(
      "light",
    );
    expect(resolveSystemMode({ palette: null, rendererMode: null, fallback: null })).toBe("dark");
    expect(resolveSystemMode({})).toBe("dark");
  });
});

describe("theme from terminal palette", () => {
  test("returns null for unusable palettes", () => {
    expect(themeFromTerminalPalette({})).toBeNull();
    expect(themeFromTerminalPalette({ defaultBackground: "#000000" })).toBeNull();
  });

  test("builds a complete dark palette from terminal colors", () => {
    const colors = themeFromTerminalPalette(darkPalette, "dark");
    expect(colors).not.toBeNull();
    const c = colors!;
    for (const key of colorKeys) {
      expect(c[key]).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // The terminal background and foreground are used verbatim.
    expect(c.bg).toBe("#101820");
    expect(c.text).toBe("#e6edf3");
    // ANSI accents map to semantic colors.
    expect(c.red).toBe("#ff5555");
    expect(c.green).toBe("#50fa7b");
    expect(c.yellow).toBe("#f1fa8c");
    expect(c.blue).toBe("#6272a4");
    expect(c.magenta).toBe("#ff79c6");
    expect(c.cyan).toBe("#8be9fd");
    // Surfaces remain distinguishable from the background in dark mode.
    for (const key of ["bar", "panel", "selected", "border"] as const) {
      expect(c[key]).not.toBe(c.bg);
    }
    expect(brightness(parseColor(c.bar)!)).toBeGreaterThan(brightness(parseColor(c.bg)!));
    expect(brightness(parseColor(c.panel)!)).toBeGreaterThan(brightness(parseColor(c.bg)!));
    // Dim text sits between the foreground and the background.
    expect(brightness(parseColor(c.dim)!)).toBeLessThan(brightness(parseColor(c.text)!));
    expect(brightness(parseColor(c.dim)!)).toBeGreaterThan(brightness(parseColor(c.bg)!));
  });

  test("builds a light palette from a light terminal", () => {
    const c = themeFromTerminalPalette(lightPalette, "light")!;
    expect(c.bg).toBe("#ffffff");
    expect(c.text).toBe("#1f2328");
    expect(c.red).toBe("#cf222e");
    expect(c.blue).toBe("#0969da");
    // Surfaces are darker than the white background in light mode.
    expect(brightness(parseColor(c.bar)!)).toBeLessThan(brightness(parseColor(c.bg)!));
    expect(brightness(parseColor(c.panel)!)).toBeLessThan(brightness(parseColor(c.bg)!));
    expect(brightness(parseColor(c.selected)!)).toBeLessThan(brightness(parseColor(c.bg)!));
  });

  test("uses fallback ANSI colors when the terminal palette is incomplete", () => {
    const c = themeFromTerminalPalette(
      {
        defaultBackground: "#101010",
        defaultForeground: "#eeeeee",
        palette: ["#101010", null, null, null, null, null, null, null, "#eeeeee"],
      },
      "dark",
    )!;
    for (const key of colorKeys) {
      expect(c[key]).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(c.bg).toBe("#101010");
    expect(c.text).toBe("#eeeeee");
    expect(c.red).not.toBe(c.bg);
  });

  test("boosts accents that would be invisible on the terminal background", () => {
    const c = themeFromTerminalPalette(
      {
        defaultBackground: "#101820",
        defaultForeground: "#e6edf3",
        palette: [
          "#101820",
          "#101820",
          "#101820",
          "#101820",
          "#101820",
          "#101820",
          "#101820",
          "#e6edf3",
        ],
      },
      "dark",
    )!;
    for (const key of [
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "borderFocus",
    ] as const) {
      expect(c[key]).not.toBe(c.bg);
    }
  });

  test("infers the mode from the background when no mode is passed", () => {
    expect(themeFromTerminalPalette(lightPalette)!.bg).toBe("#ffffff");
    expect(themeFromTerminalPalette(darkPalette)!.bg).toBe("#101820");
  });
});

describe("resolveTheme with system palette", () => {
  test("system theme uses the terminal palette when available", () => {
    const dark = resolveTheme("system", "dark", darkPalette);
    expect(dark.id).toBe("system");
    expect(dark.mode).toBe("dark");
    expect(dark.name).toBe("System (dark)");
    expect(dark.colors.bg).toBe("#101820");
    expect(dark.colors.text).toBe("#e6edf3");

    const light = resolveTheme("system", "light", lightPalette);
    expect(light.colors.bg).toBe("#ffffff");
    expect(light.mode).toBe("light");
  });

  test("system theme falls back to built-in palettes without a usable terminal palette", () => {
    const dark = resolveTheme("system", "dark", null);
    expect(dark.colors.bg).toBe("#10131a");
    const light = resolveTheme("system", "light", {});
    expect(light.colors.bg).toBe("#f6f7f9");
  });

  test("explicit themes ignore the terminal palette", () => {
    const nord = resolveTheme("nord", "dark", darkPalette);
    expect(nord.id).toBe("nord");
    expect(nord.colors.bg).toBe("#2e3440");
  });
});
