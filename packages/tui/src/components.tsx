import type { ReactNode } from "react";
import type { BorderStyle as UiBorderStyle, ThemeColors } from "@envpilot/config";
import type { Summary } from "@envpilot/engine";
import { displayWidth, padEnd, pluralize, truncate } from "./lib/text";

export type Fill = (color: string) => string | undefined;

export type BorderStyle = "rounded" | "single";

/** Maps the user-facing border preference to an OpenTUI border style. */
export function borderStyleFor(border: UiBorderStyle): BorderStyle {
  return border === "straight" ? "single" : "rounded";
}

export interface Notice {
  text: string;
  tone: "info" | "success" | "warning" | "error";
}

function toneColor(colors: ThemeColors, tone: Notice["tone"]): string {
  switch (tone) {
    case "success":
      return colors.green;
    case "warning":
      return colors.yellow;
    case "error":
      return colors.red;
    default:
      return colors.cyan;
  }
}

export function TopBar(props: {
  colors: ThemeColors;
  fill: Fill;
  root: string;
  version: string;
  watching: boolean;
  width: number;
}) {
  const { colors: C, fill, root, version, watching, width } = props;
  const pathWidth = Math.max(8, width - 36);
  return (
    <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
      <text wrapMode="none" truncate fg={C.text}>
        <span fg={C.cyan}>◆ EnvPilot</span>
        <span fg={C.dim}>{"  "}v{version}{"  "}</span>
        <span fg={C.dim}>{truncate(root, pathWidth)}</span>
      </text>
      <box flexGrow={1} />
      <text wrapMode="none" fg={watching ? C.green : C.faint}>
        {watching ? "● live" : "○ watch off"}
      </text>
    </box>
  );
}

export function SummaryBar(props: {
  colors: ThemeColors;
  fill: Fill;
  summary: Summary;
  notice: Notice | null;
  width: number;
}) {
  const { colors: C, fill, summary, notice, width } = props;
  const stats = `${pluralize(summary.variables, "variable")} · ${pluralize(summary.files, "file")} · ${pluralize(summary.fixes, "fix", "fixes")}`;
  return (
    <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
      <box flexGrow={1} flexShrink={1} height={1}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={summary.errors > 0 ? C.red : C.dim}>✖ {pluralize(summary.errors, "error")}</span>
          <span fg={C.faint}>{"   "}</span>
          <span fg={summary.warnings > 0 ? C.yellow : C.dim}>▲ {pluralize(summary.warnings, "warning")}</span>
          <span fg={C.faint}>{"   "}</span>
          <span fg={summary.infos > 0 ? C.cyan : C.dim}>● {pluralize(summary.infos, "info")}</span>
          <span fg={C.faint}>{"   "}</span>
          <span fg={C.dim}>{stats}</span>
        </text>
      </box>
      {notice
        ? (() => {
            const text = truncate(notice.text, Math.max(10, Math.floor(width * 0.42)));
            return (
              <box width={displayWidth(text)} flexShrink={0} height={1}>
                <text wrapMode="none" fg={toneColor(C, notice.tone)}>
                  {text}
                </text>
              </box>
            );
          })()
        : null}
    </box>
  );
}

export interface KeyHint {
  key: string;
  label: string;
}

export function FooterBar(props: {
  colors: ThemeColors;
  fill: Fill;
  hints: KeyHint[];
  status: string;
}) {
  const { colors: C, fill, hints, status } = props;
  return (
    <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
      <box flexGrow={1} height={1}>
        <text wrapMode="none" truncate fg={C.dim}>
          {hints.map((hint, i) => (
            <span key={`${hint.key}:${i}`}>
              {i > 0 ? <span fg={C.faint}>{"  "}</span> : null}
              <span fg={C.cyan}>{hint.key}</span>
              <span fg={C.dim}> {hint.label}</span>
            </span>
          ))}
        </text>
      </box>
      {status.length > 0 ? (
        <text wrapMode="none" fg={C.faint}>
          {status}
        </text>
      ) : null}
    </box>
  );
}

export function ShortcutRow({ colors: C, keys, label }: { colors: ThemeColors; keys: string; label: string }) {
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
      paddingLeft={2}
      paddingRight={2}
    >
      <box flexDirection="row">
        <box flexDirection="column" width="50%">
          <ShortcutGroup colors={C} title="NAVIGATION">
            {row("↑ / k", "Move up")}
            {row("↓ / j", "Move down")}
            {row("Home / End", "First / last item")}
            {row("Tab", "Switch view")}
            {row("f", "Cycle severity filter")}
          </ShortcutGroup>
          <box height={1} />
          <ShortcutGroup colors={C} title="FIXES">
            {row("Enter", "Open fix confirmation")}
            {row("y", "Apply fix (in dialog)")}
            {row("n / Esc", "Cancel (in dialog)")}
          </ShortcutGroup>
        </box>
        <box flexDirection="column" width="50%">
          <ShortcutGroup colors={C} title="APPEARANCE">
            {row("t", "Next theme")}
            {row("b", "Toggle background")}
            {row("s", "Toggle border style")}
          </ShortcutGroup>
          <box height={1} />
          <ShortcutGroup colors={C} title="GENERAL">
            {row("r", "Refresh analysis")}
            {row("?", "Toggle this help")}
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

export function listColumnHeader(view: "findings" | "variables", nameWidth: number): string {
  if (view === "findings") {
    return `  ${" ".repeat(2)}${padEnd("VARIABLE", 15)} ${padEnd("RULE", 15)} LOCATION`;
  }
  return `  ${padEnd("VARIABLE", nameWidth + 1)}EX LC CI CM CD  TYPE`;
}
