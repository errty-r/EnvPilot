import type { ReactNode } from "react";
import type { ThemeColors } from "@envpilot/config";
import { truncate } from "../lib/text";
import type { BorderStyle, Fill } from "./types";

export function ShortcutRow({
  colors: C,
  keys,
  label,
}: {
  colors: ThemeColors;
  keys: string;
  label: string;
}) {
  return (
    <box height={1} flexDirection="row">
      <box width={12}>
        <text fg={C.cyan}>{keys}</text>
      </box>
      <text fg={C.text}>{label}</text>
    </box>
  );
}

function ShortcutGroup({
  colors: C,
  title,
  children,
}: {
  colors: ThemeColors;
  title: string;
  children: ReactNode;
}) {
  return (
    <box flexDirection="column">
      <text fg={C.dim}>{title}</text>
      {children}
    </box>
  );
}

export function HelpPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  configPath: string;
}) {
  const { colors: C, fill, border, height, configPath } = props;
  const row = (keys: string, label: string) => <ShortcutRow colors={C} keys={keys} label={label} />;
  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.border}
      title=" Keyboard shortcuts "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={1}
      paddingRight={1}
    >
      <box flexDirection="row">
        <box flexDirection="column" width="50%">
          <ShortcutGroup colors={C} title="NAVIGATION">
            {row("1 – 5", "Focus pane by number")}
            {row("Tab", "Focus next pane")}
            {row("↑ / k", "Move selection up")}
            {row("↓ / j", "Move selection down")}
            {row("Home / End", "First / last item")}
            {row("/", "Search all panes")}
          </ShortcutGroup>
          <box height={1} />
          <ShortcutGroup colors={C} title="FINDINGS & FIXES">
            {row("f", "Cycle severity filter")}
            {row("o", "Cycle sort order")}
            {row("Esc", "Clear filters")}
            {row("Enter", "Open fix / details")}
            {row("Space", "Select fix for bulk apply")}
            {row("a", "Apply selected / safe fixes")}
            {row("i", "Ignore finding or rule")}
          </ShortcutGroup>
        </box>
        <box flexDirection="column" width="50%">
          <ShortcutGroup colors={C} title="COMMANDS & CONTEXT">
            {row(": / Ctrl+P", "Command palette")}
            {row("e", "Open file in $EDITOR")}
            {row("?", "Rule help / this help")}
            {row("F1", "Keyboard shortcuts")}
          </ShortcutGroup>
          <box height={1} />
          <ShortcutGroup colors={C} title="APPEARANCE">
            {row("t", "Next theme")}
            {row("b", "Toggle background")}
            {row("s", "Toggle border style")}
          </ShortcutGroup>
          <box height={1} />
          <ShortcutGroup colors={C} title="GENERAL">
            {row("r", "Refresh analysis")}
            {row("q", "Quit")}
          </ShortcutGroup>
        </box>
      </box>
      <box flexGrow={1} />
      <text wrapMode="none" truncate fg={C.faint}>
        Config: {truncate(configPath, 36)} · Esc or ? — close help
      </text>
    </box>
  );
}
