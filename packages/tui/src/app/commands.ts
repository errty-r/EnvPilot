import type { AppCommand } from "./types";

export interface CommandActions {
  cyclePane: (delta: number) => void;
  openSearch: () => void;
  cycleFilters: () => void;
  cycleSort: () => void;
  clearFilters: () => void;
  openSettings: () => void;
  toggleBackground: () => void;
  cycleBorder: () => void;
  nextTheme: () => void;
  refresh: () => void;
  applySelectedFixes: () => void;
  openShortcuts: () => void;
  openRuleHelp: () => void;
  openDoctor: () => void;
  previewGenerate: () => void;
  openGenerateDialog: () => void;
  previewSync: () => void;
  openSyncDialog: () => void;
  showDiff: () => void;
  ignoreSelected: () => void;
  openInEditor: () => void;
  quit: () => void;
}

export function buildCommands(actions: CommandActions): AppCommand[] {
  return [
    {
      id: "focus-pane",
      label: "Focus next pane",
      keys: "Tab",
      keywords: "pane focus variables findings files rules",
      run: () => actions.cyclePane(1),
    },
    {
      id: "search",
      label: "Search all panes",
      keys: "/",
      keywords: "find filter query",
      run: () => actions.openSearch(),
    },
    {
      id: "filter",
      label: "Cycle Findings severity filter",
      keys: "f",
      keywords: "errors warnings infos filter",
      run: () => actions.cycleFilters(),
    },
    {
      id: "sort",
      label: "Cycle sort order (focused pane)",
      keys: "o",
      keywords: "order sort",
      run: () => actions.cycleSort(),
    },
    {
      id: "clear",
      label: "Clear filters",
      keys: "Esc",
      keywords: "reset filters search",
      run: () => actions.clearFilters(),
    },
    {
      id: "settings",
      label: "Open settings & theme picker",
      keys: "",
      keywords: "theme appearance palette border background preferences",
      run: () => actions.openSettings(),
    },
    {
      id: "toggle-bg",
      label: "Toggle background",
      keys: "b",
      keywords: "transparent transparency",
      run: () => actions.toggleBackground(),
    },
    {
      id: "cycle-border",
      label: "Toggle border style",
      keys: "s",
      keywords: "rounded straight frame",
      run: () => actions.cycleBorder(),
    },
    {
      id: "next-theme",
      label: "Next theme",
      keys: "t",
      keywords: "appearance palette",
      run: () => actions.nextTheme(),
    },
    {
      id: "refresh",
      label: "Refresh analysis",
      keys: "r",
      keywords: "reload rescan",
      run: () => actions.refresh(),
    },
    {
      id: "apply-fixes",
      label: "Apply selected / safe fixes",
      keys: "a",
      keywords: "bulk fix all safe",
      run: () => actions.applySelectedFixes(),
    },
    {
      id: "shortcuts",
      label: "Show keyboard shortcuts",
      keys: "F1",
      keywords: "help keys",
      run: () => actions.openShortcuts(),
    },
    {
      id: "rule-help",
      label: "Rule help for selection",
      keys: "",
      keywords: "docs explain rule",
      run: () => actions.openRuleHelp(),
    },
    {
      id: "doctor",
      label: "Run project doctor",
      keys: "",
      keywords: "doctor diagnose diagnostics health check status",
      run: () => actions.openDoctor(),
    },
    {
      id: "preview-generate",
      label: "Preview .env.example additions",
      keys: "",
      keywords: "generate example env preview",
      run: () => actions.previewGenerate(),
    },
    {
      id: "generate",
      label: "Add missing keys to .env.example",
      keys: "",
      keywords: "generate example env keys write missing",
      run: () => actions.openGenerateDialog(),
    },
    {
      id: "preview-sync",
      label: "Preview sync to .env.local",
      keys: "",
      keywords: "sync env local preview missing keys",
      run: () => actions.previewSync(),
    },
    {
      id: "sync",
      label: "Sync missing keys to .env.local",
      keys: "",
      keywords: "sync env local append write missing keys",
      run: () => actions.openSyncDialog(),
    },
    {
      id: "diff",
      label: "Show env file diff",
      keys: "",
      keywords: "diff compare example local env changes",
      run: () => actions.showDiff(),
    },
    {
      id: "ignore",
      label: "Ignore selected finding or rule",
      keys: "i",
      keywords: "suppress ignore config",
      run: () => actions.ignoreSelected(),
    },
    {
      id: "editor",
      label: "Open file in $EDITOR",
      keys: "e",
      keywords: "edit vim neovim code",
      run: () => actions.openInEditor(),
    },
    {
      id: "quit",
      label: "Quit",
      keys: "q",
      keywords: "exit close",
      run: () => actions.quit(),
    },
  ];
}
