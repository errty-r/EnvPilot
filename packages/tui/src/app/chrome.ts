import type { KeyHint, Notice } from "../components";
import type { Overlay } from "./types";

export function footerHints(overlay: Overlay | null, searchOpen: boolean): KeyHint[] {
  if (
    overlay?.kind === "fix" ||
    overlay?.kind === "bulk" ||
    overlay?.kind === "generate" ||
    overlay?.kind === "sync"
  ) {
    return [
      {
        key: "y",
        label: overlay.kind === "generate" ? "add" : overlay.kind === "sync" ? "sync" : "apply",
      },
      { key: "n / Esc", label: "cancel" },
    ];
  }
  if (overlay?.kind === "help") {
    return [
      { key: "? / Esc", label: "close help" },
      { key: "q", label: "quit" },
    ];
  }
  if (overlay?.kind === "details") return [{ key: "Esc", label: "close" }];
  if (overlay?.kind === "palette") {
    return [
      { key: "↑↓", label: "choose" },
      { key: "Enter", label: "run" },
      { key: "Esc", label: "close" },
    ];
  }
  if (overlay?.kind === "settings") {
    return [
      { key: "↑↓", label: "setting" },
      { key: "←→", label: "change" },
      { key: "s", label: "save" },
      { key: "Esc", label: "cancel" },
    ];
  }
  if (searchOpen) {
    return [
      { key: "Enter", label: "apply search" },
      { key: "Esc", label: "cancel" },
    ];
  }
  return [
    { key: "↑↓", label: "move" },
    { key: "Tab", label: "pane" },
    { key: ":", label: "commands" },
    { key: "?", label: "help" },
    { key: "q", label: "quit" },
  ];
}

export function topNoticeFor(overlay: Overlay | null, notice: Notice | null): Notice | null {
  if (
    overlay?.kind === "fix" ||
    overlay?.kind === "bulk" ||
    overlay?.kind === "generate" ||
    overlay?.kind === "sync"
  ) {
    return overlay.error ? { text: `error: ${overlay.error}`, tone: "error" } : null;
  }
  return overlay ? null : notice;
}
