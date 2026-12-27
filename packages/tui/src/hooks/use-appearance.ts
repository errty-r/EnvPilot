import { useCallback, useEffect, useMemo, useState } from "react";
import { CliRenderEvents, type CliRenderer } from "@opentui/core";
import {
  detectSystemMode,
  isUsableTerminalPalette,
  resolveSystemMode,
  resolveThemeSafe,
  type BorderStyle as UiBorderStyle,
  type TerminalPalette,
  type ThemeMode,
  type UiConfig,
} from "@envpilot/config";
import { borderStyleFor } from "../components";

export function useAppearance(initialUi: UiConfig, renderer: CliRenderer) {
  const [themeId, setThemeId] = useState(initialUi.theme);
  const [background, setBackground] = useState(initialUi.background);
  const [border, setBorder] = useState<UiBorderStyle>(initialUi.border);
  const [terminalPalette, setTerminalPalette] = useState<TerminalPalette | null>(null);
  const [rendererMode, setRendererMode] = useState<ThemeMode | null>(
    () => renderer.themeMode ?? null,
  );
  const fallbackMode = useMemo(() => detectSystemMode(), []);
  const systemMode = useMemo(
    () =>
      resolveSystemMode({
        palette: terminalPalette,
        rendererMode,
        fallback: fallbackMode,
      }),
    [terminalPalette, rendererMode, fallbackMode],
  );
  const resolvedTheme = useMemo(
    () => resolveThemeSafe(themeId, systemMode, terminalPalette),
    [themeId, systemMode, terminalPalette],
  );
  const colors = resolvedTheme.colors;
  const transparent = !background;
  const fill = useCallback(
    (color: string): string | undefined => (transparent ? undefined : color),
    [transparent],
  );
  const borderMode = useMemo(() => borderStyleFor(border), [border]);

  // Terminal palette + theme mode detection (OpenCode-style).
  useEffect(() => {
    let cancelled = false;
    const applyPalette = (palette: TerminalPalette | null | undefined) => {
      if (cancelled || !palette) return;
      if (isUsableTerminalPalette(palette)) setTerminalPalette(palette);
    };
    const onPalette = (payload: unknown) => applyPalette(payload as TerminalPalette);
    const onThemeMode = (payload: unknown) => {
      const mode =
        typeof payload === "string" ? payload : (payload as { mode?: unknown } | null)?.mode;
      if (mode === "dark" || mode === "light") setRendererMode(mode);
    };
    renderer.on(CliRenderEvents.PALETTE, onPalette);
    renderer.on(CliRenderEvents.THEME_MODE, onThemeMode);
    try {
      void renderer
        .getPalette({ size: 256 })
        .then(applyPalette)
        .catch(() => {});
    } catch {
      // Renderer cannot query the palette right now.
    }
    void renderer
      .waitForThemeMode(300)
      .then((mode) => {
        if (!cancelled && (mode === "dark" || mode === "light")) setRendererMode(mode);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      renderer.off(CliRenderEvents.PALETTE, onPalette);
      renderer.off(CliRenderEvents.THEME_MODE, onThemeMode);
    };
  }, [renderer]);

  return {
    themeId,
    setThemeId,
    background,
    setBackground,
    border,
    setBorder,
    terminalPalette,
    systemMode,
    resolvedTheme,
    colors,
    fill,
    borderMode,
  };
}

export type AppearanceState = ReturnType<typeof useAppearance>;
