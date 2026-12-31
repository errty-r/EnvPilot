import { useKeyboard } from "@opentui/react";
import { SYSTEM_THEME_ID, THEME_IDS, nextThemeId, saveAppConfig } from "@envpilot/config";
import { PANES } from "../lib/views";
import type { ActionsState } from "./use-actions";
import type { AppearanceState } from "./use-appearance";
import type { DashboardState } from "./use-dashboard";
import type { EngineState } from "./use-engine";
import type { NoticeState } from "./use-notice";

export interface KeyboardDeps {
  configPath: string;
  engine: EngineState;
  dashboard: DashboardState;
  appearance: AppearanceState;
  notice: NoticeState;
  actions: ActionsState;
  onQuit: () => void;
}

export function useAppKeyboard({
  configPath,
  engine,
  dashboard,
  appearance,
  notice,
  actions,
  onQuit,
}: KeyboardDeps) {
  const { error, result, retry } = engine;
  const {
    activePane,
    search,
    searchDraft,
    searchOpen,
    paneLength,
    switchPane,
    cyclePane,
    cycleFilters,
    clearFilters,
    cycleSort,
    setSearch,
    setSearchDraft,
    setSearchOpen,
    setSelected,
  } = dashboard;
  const { themeId, setThemeId, background, setBackground, border, setBorder } = appearance;
  const { setNotice, setInfo, setGood, setBad } = notice;
  const {
    overlay,
    setOverlay,
    paletteCommands,
    toggleBackground,
    cycleBorder,
    applyTheme,
    refresh,
    openPrimaryAction,
    applyFixDialog,
    applyGenerateDialog,
    applySyncDialog,
    openBulkApply,
    applyBulk,
    toggleSelectFix,
    ignoreSelected,
    openInEditor,
    openPalette,
  } = actions;

  useKeyboard((key) => {
    const name = key.name;
    const ctrl = Boolean(key.ctrl);
    const shifted = Boolean(key.shift);
    const helpKey = name === "?" || (name === "/" && shifted);
    const printable = name.length === 1 && !ctrl && !key.meta;

    if (error && !result) {
      if (name === "q" || (ctrl && name === "c")) onQuit();
      else if (name === "r") retry();
      return;
    }

    if (overlay) {
      if (overlay.kind === "fix") {
        if (name === "y" && !overlay.busy) void applyFixDialog();
        else if ((name === "n" || name === "escape") && !overlay.busy) setOverlay(null);
        return;
      }
      if (overlay.kind === "bulk") {
        if (name === "y" && !overlay.busy) void applyBulk();
        else if ((name === "n" || name === "escape") && !overlay.busy) setOverlay(null);
        return;
      }
      if (overlay.kind === "generate") {
        if (name === "y" && !overlay.busy) void applyGenerateDialog();
        else if ((name === "n" || name === "escape") && !overlay.busy) setOverlay(null);
        return;
      }
      if (overlay.kind === "sync") {
        if (name === "y" && !overlay.busy) void applySyncDialog();
        else if ((name === "n" || name === "escape") && !overlay.busy) setOverlay(null);
        return;
      }
      if (overlay.kind === "help") {
        if (name === "escape" || helpKey || name === "f1") setOverlay(null);
        else if (name === "q" || (ctrl && name === "c")) onQuit();
        return;
      }
      if (overlay.kind === "details") {
        if (helpKey || name === "f1") setOverlay({ kind: "help" });
        else if (name === "escape" || name === "return" || name === "enter") setOverlay(null);
        else if (name === "q" || (ctrl && name === "c")) onQuit();
        return;
      }
      if (overlay.kind === "palette") {
        if (name === "escape" || (ctrl && name === "c")) {
          setOverlay(null);
        } else if (name === "up" || (ctrl && name === "p")) {
          setOverlay({ ...overlay, index: Math.max(0, overlay.index - 1) });
        } else if (name === "down" || (ctrl && name === "n")) {
          setOverlay({
            ...overlay,
            index: Math.min(Math.max(0, paletteCommands.length - 1), overlay.index + 1),
          });
        } else if (name === "return" || name === "enter") {
          const chosen =
            paletteCommands[Math.min(overlay.index, Math.max(0, paletteCommands.length - 1))];
          if (chosen) {
            setOverlay(null);
            chosen.run();
          }
        } else if (name === "backspace") {
          setOverlay({ ...overlay, query: overlay.query.slice(0, -1), index: 0 });
        } else if (name === "space") {
          setOverlay({ ...overlay, query: `${overlay.query} `, index: 0 });
        } else if (printable) {
          setOverlay({ ...overlay, query: overlay.query + name, index: 0 });
        }
        return;
      }
      if (overlay.kind === "settings") {
        if (name === "escape") {
          setThemeId(overlay.original.theme);
          setBackground(overlay.original.background);
          setBorder(overlay.original.border);
          setOverlay(null);
          setNotice(null);
        } else if (name === "q" || (ctrl && name === "c")) {
          onQuit();
        } else if (name === "up" || name === "k") {
          setOverlay({ ...overlay, row: Math.max(0, overlay.row - 1) });
        } else if (name === "down" || name === "j") {
          setOverlay({ ...overlay, row: Math.min(2, overlay.row + 1) });
        } else if (
          name === "left" ||
          name === "h" ||
          name === "right" ||
          name === "l" ||
          name === "space"
        ) {
          const dir = name === "left" || name === "h" ? -1 : 1;
          if (overlay.row === 0) {
            const index = Math.max(0, THEME_IDS.indexOf(themeId));
            const next =
              THEME_IDS[(index + dir + THEME_IDS.length) % THEME_IDS.length] ?? SYSTEM_THEME_ID;
            setThemeId(next);
          } else if (overlay.row === 1) {
            setBorder((previous) => (previous === "rounded" ? "straight" : "rounded"));
          } else {
            setBackground((previous) => !previous);
          }
        } else if (name === "s") {
          try {
            saveAppConfig(configPath, { theme: themeId, background, border });
            setOverlay(null);
            setGood(`Saved settings to ${configPath}`);
          } catch (err) {
            setBad(`Could not save settings: ${err instanceof Error ? err.message : String(err)}`);
          }
        } else if (name === "return" || name === "enter") {
          setOverlay(null);
          setInfo("Settings applied (session only, press s in settings to save)");
        }
        return;
      }
    }

    if (searchOpen) {
      if (name === "escape") {
        setSearchOpen(false);
        setSearchDraft(search);
      } else if (name === "return" || name === "enter") {
        setSearch(searchDraft);
        setSearchOpen(false);
        setSelected(0);
      } else if (name === "backspace") {
        setSearchDraft((draft) => draft.slice(0, -1));
      } else if (name === "space") {
        setSearchDraft((draft) => `${draft} `);
      } else if (ctrl && name === "u") {
        setSearchDraft("");
      } else if (printable) {
        setSearchDraft((draft) => draft + name);
      }
      return;
    }

    if (name === "q" || (ctrl && name === "c")) {
      onQuit();
      return;
    }
    if (ctrl && name === "p") {
      openPalette();
      return;
    }
    if (name === ":" || (name === ";" && shifted)) {
      openPalette();
      return;
    }
    if (helpKey || name === "f1") {
      setOverlay({ kind: "help" });
      setNotice(null);
      return;
    }
    if (name === "/") {
      setSearchDraft(search);
      setSearchOpen(true);
      setNotice(null);
      return;
    }
    if (printable && name >= "1" && name <= "5") {
      const target = PANES[Number(name) - 1];
      if (target) switchPane(target);
      return;
    }
    if (name === "tab") {
      cyclePane(shifted ? -1 : 1);
      return;
    }
    if (name === "escape") {
      clearFilters();
      return;
    }
    if (name === "up" || name === "k") {
      setSelected((value) => Math.max(0, value - 1));
      setNotice(null);
    } else if (name === "down" || name === "j") {
      setSelected((value) => Math.min(Math.max(0, paneLength - 1), value + 1));
      setNotice(null);
    } else if (name === "home") {
      setSelected(0);
      setNotice(null);
    } else if (name === "end") {
      setSelected(Math.max(0, paneLength - 1));
      setNotice(null);
    } else if (name === "f") {
      cycleFilters();
    } else if (name === "o") {
      cycleSort();
    } else if (name === "t") {
      applyTheme(nextThemeId(themeId));
    } else if (name === "b") {
      toggleBackground();
    } else if (name === "s") {
      cycleBorder();
    } else if (name === "r") {
      void refresh();
    } else if (name === "a") {
      openBulkApply();
    } else if (name === "i") {
      void ignoreSelected();
    } else if (name === "e") {
      void openInEditor();
    } else if (name === "space") {
      if (activePane === "findings") toggleSelectFix();
    } else if (name === "return" || name === "enter") {
      openPrimaryAction();
    }
  });
}
