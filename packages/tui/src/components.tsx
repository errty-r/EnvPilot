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
            const text = truncate(notice.text, Math.max(10, Math.floor(width * 0.55)));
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
            {row("1 – 5", "Jump to a view")}
            {row("Tab", "Switch view")}
            {row("↑ / k", "Move up")}
            {row("↓ / j", "Move down")}
            {row("Home / End", "First / last item")}
            {row("/", "Search current view")}
          </ShortcutGroup>
          <box height={1} />
          <ShortcutGroup colors={C} title="FINDINGS & FIXES">
            {row("f", "Cycle severity filter")}
            {row("o", "Cycle sort order")}
            {row("Esc", "Clear filters")}
            {row("Enter", "Open fix confirmation")}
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

export function listColumnHeader(view: "findings" | "variables", nameWidth: number): string {
  if (view === "findings") {
    return `  ${" ".repeat(2)}${padEnd("VARIABLE", 15)} ${padEnd("RULE", 15)} LOCATION`;
  }
  return `  ${padEnd("VARIABLE", nameWidth + 1)}EX LC CI CM CD DF  TYPE`;
}

// ---------------------------------------------------------------------------
// Views and overlays added for the richer TUI
// ---------------------------------------------------------------------------

import type { RuleInfo } from "@envpilot/engine";
import type { OverviewModel, View } from "./lib/views";
import { VIEW_LABELS } from "./lib/views";
import { wrapText } from "./lib/text";

export function TabsBar(props: {
  colors: ThemeColors;
  fill: Fill;
  active: View;
  items: Array<{ id: View; label?: string; count?: number }>;
  right?: string;
}) {
  const { colors: C, fill, active, items, right } = props;
  return (
    <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
      <box flexGrow={1} flexShrink={1} height={1}>
        <text wrapMode="none" truncate fg={C.dim}>
          {items.map((item, i) => (
            <span key={item.id}>
              {i > 0 ? <span fg={C.faint}>{"   "}</span> : null}
              <span fg={item.id === active ? C.cyan : C.dim}>
                {item.id === active ? "● " : "  "}
                {item.label ?? VIEW_LABELS[item.id]}
              </span>
              {item.count !== undefined ? <span fg={C.faint}> {item.count}</span> : null}
            </span>
          ))}
        </text>
      </box>
      {right && right.length > 0 ? (
        <text wrapMode="none" fg={C.dim}>
          {right}
        </text>
      ) : null}
    </box>
  );
}

function bar(count: number, max: number, width = 14): string {
  if (max <= 0) return "░".repeat(width);
  const filled = Math.min(width, Math.max(count > 0 ? 1 : 0, Math.round((count / max) * width)));
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

function OverviewSection({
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

export function OverviewPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  model: OverviewModel;
}) {
  const { colors: C, fill, border, height, model } = props;
  const innerWidth = Math.max(20, props.width - 8);
  const columnWidth = Math.max(20, Math.floor((innerWidth - 2) / 2));
  const barWidth = Math.max(6, Math.min(14, columnWidth - 26));
  const maxSeverity = Math.max(1, model.bySeverity.error, model.bySeverity.warning, model.bySeverity.info);
  const maxRule = Math.max(1, ...model.topRules.map((r) => r.count));
  const maxFile = Math.max(1, ...model.topFiles.map((f) => f.count));
  const maxCoverage = Math.max(1, ...model.coverage.map((c) => c.total));

  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.border}
      title=" Overview "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={2}
      paddingRight={2}
    >
      <box height={1} />
      <text wrapMode="none" truncate fg={C.text}>
        {pluralize(model.totalFindings, "finding")}
        <span fg={C.dim}>
          {" "}across {pluralize(model.totals.files, "file")} · {pluralize(model.totals.variables, "variable")} ·{" "}
          {pluralize(model.totals.reads, "read")} · {pluralize(model.totals.fixes, "fix", "fixes")}
        </span>
      </text>
      <box height={1} />
      <box flexDirection="row">
        <box flexDirection="column" width={columnWidth}>
          <OverviewSection colors={C} title="Severity">
            <box height={1}>
              <text wrapMode="none" truncate fg={C.text}>
                <span fg={C.red}>✖ errors  </span>
                <span fg={C.red}>{bar(model.bySeverity.error, maxSeverity, barWidth)}</span>
                <span fg={C.text}> {model.bySeverity.error}</span>
              </text>
            </box>
            <box height={1}>
              <text wrapMode="none" truncate fg={C.text}>
                <span fg={C.yellow}>▲ warnings</span>
                <span fg={C.yellow}> {bar(model.bySeverity.warning, maxSeverity, barWidth)}</span>
                <span fg={C.text}> {model.bySeverity.warning}</span>
              </text>
            </box>
            <box height={1}>
              <text wrapMode="none" truncate fg={C.text}>
                <span fg={C.cyan}>● infos   </span>
                <span fg={C.cyan}>{bar(model.bySeverity.info, maxSeverity, barWidth)}</span>
                <span fg={C.text}> {model.bySeverity.info}</span>
              </text>
            </box>
          </OverviewSection>
          <box height={1} />
          <OverviewSection colors={C} title="Top rules">
            {model.topRules.length === 0 ? (
              <text fg={C.faint}>none</text>
            ) : (
              model.topRules.map((rule) => (
                <box key={rule.label} height={1}>
                  <text wrapMode="none" truncate fg={C.text}>
                    <span fg={rule.severity ? (rule.severity === "error" ? C.red : rule.severity === "warning" ? C.yellow : C.cyan) : C.cyan}>
                      {(rule.severity === "error" ? "✖ " : rule.severity === "warning" ? "▲ " : "● ") + truncate(rule.label, 18).padEnd(19)}
                    </span>
                    <span fg={C.blue}>{bar(rule.count, maxRule, barWidth)}</span>
                    <span fg={C.dim}> {rule.count}</span>
                  </text>
                </box>
              ))
            )}
          </OverviewSection>
        </box>
        <box flexDirection="column" width={columnWidth}>
          <OverviewSection colors={C} title="Files with findings">
            {model.topFiles.length === 0 ? (
              <text fg={C.faint}>none</text>
            ) : (
              model.topFiles.map((file) => (
                <box key={file.label} height={1}>
                  <text wrapMode="none" truncate fg={C.text}>
                    <span fg={C.text}>{truncate(file.label, 20).padEnd(21)}</span>
                    <span fg={C.green}>{bar(file.count, maxFile, barWidth)}</span>
                    <span fg={C.dim}> {file.count}</span>
                  </text>
                </box>
              ))
            )}
          </OverviewSection>
          <box height={1} />
          <OverviewSection colors={C} title="Source coverage">
            {model.coverage.map((item) => (
              <box key={item.source} height={1}>
                <text wrapMode="none" truncate fg={C.text}>
                  <span fg={C.dim}>{item.source.padEnd(11)}</span>
                  <span fg={C.cyan}>{bar(item.present, maxCoverage, barWidth)}</span>
                  <span fg={C.dim}> {item.present}/{item.total}</span>
                </text>
              </box>
            ))}
          </OverviewSection>
        </box>
      </box>
      <box flexGrow={1} />
      <box height={1}>
        <text wrapMode="none" truncate fg={C.faint}>
          Tab switches views · Enter opens findings · : or Ctrl+P for commands
        </text>
      </box>
    </box>
  );
}

export interface PaletteItem {
  id: string;
  label: string;
  keys?: string;
}

export function PalettePanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  query: string;
  items: PaletteItem[];
  index: number;
}) {
  const { colors: C, fill, border, height, width, query, items, index } = props;
  const visibleRows = Math.max(1, height - 6);
  const start = Math.max(
    0,
    Math.min(index - Math.floor(visibleRows / 2), Math.max(0, items.length - visibleRows)),
  );
  const visible = items.slice(start, start + visibleRows);

  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title=" Command palette "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={2}
      paddingRight={2}
    >
      <box height={1} />
      <box height={1} paddingLeft={1}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={C.cyan}>› </span>
          {query.length > 0 ? query : <span fg={C.faint}>Type a command…</span>}
          <span fg={C.cyan}>▌</span>
        </text>
      </box>
      <box height={1}>
        <text wrapMode="none" fg={C.border}>
          {"─".repeat(Math.max(1, width - 8))}
        </text>
      </box>
      {visible.length === 0 ? (
        <box flexGrow={1} paddingLeft={1}>
          <text fg={C.faint}>No matching commands</text>
        </box>
      ) : (
        visible.map((item, i) => {
          const realIndex = start + i;
          const isSel = realIndex === index;
          return (
            <box
              key={item.id}
              height={1}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={isSel ? fill(C.selected) : undefined}
            >
              <text wrapMode="none" truncate fg={C.text}>
                <span fg={isSel ? C.cyan : undefined}>{isSel ? "▸ " : "  "}</span>
                <span fg={C.text}>{item.label}</span>
                {item.keys ? <span fg={C.faint}>{"  "}{item.keys}</span> : null}
              </text>
            </box>
          );
        })
      )}
      <box flexGrow={1} />
      <box height={1}>
        <text wrapMode="none" truncate fg={C.faint}>
          Type to filter · ↑↓ choose · Enter run · Esc close
        </text>
      </box>
    </box>
  );
}

export function SettingsPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  row: number;
  themeName: string;
  themeId: string;
  borderValue: UiBorderStyle;
  background: boolean;
  configPath: string;
}) {
  const { colors: C, fill, border, height, row, themeName, themeId, borderValue, background, configPath } = props;
  const rows: Array<{ label: string; value: string; note: string }> = [
    {
      label: "Theme",
      value: `‹ ${themeName} ›`,
      note:
        themeId === "system"
          ? "Follows your terminal palette and light/dark mode. ←→ previews other themes."
          : "Preview applies instantly. Press s to save it to config.toml.",
    },
    {
      label: "Border",
      value: `‹ ${borderValue} ›`,
      note: borderValue === "rounded" ? "Rounded panel corners." : "Straight panel borders.",
    },
    {
      label: "Background",
      value: `‹ ${background ? "on" : "off"} ›`,
      note: background
        ? "Panels and bars paint their backgrounds."
        : "Transparent: no backgrounds are painted, your terminal shows through.",
    },
  ];
  const activeRow = rows[row] ?? rows[0]!;
  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title=" Settings · Theme picker "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={2}
      paddingRight={2}
    >
      <box height={1} />
      {rows.map((item, i) => {
        const isSel = i === row;
        return (
          <box
            key={item.label}
            height={1}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={isSel ? fill(C.selected) : undefined}
          >
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={isSel ? C.cyan : undefined}>{isSel ? "▸ " : "  "}</span>
              <span fg={isSel ? C.text : C.dim}>{padEnd(item.label, 12)}</span>
              <span fg={isSel ? C.cyan : C.text}>{item.value}</span>
            </text>
          </box>
        );
      })}
      <box height={1} />
      <text wrapMode="word" fg={C.dim}>
        {"  "}{activeRow.note}
      </text>
      <box flexGrow={1} />
      <text wrapMode="none" truncate fg={C.faint}>
        Config: {truncate(configPath, 44)}
      </text>
      <box height={1} />
      <text wrapMode="none" truncate fg={C.faint}>
        ↑↓ setting · ←→ change · s save · Enter apply · Esc cancel
      </text>
    </box>
  );
}

export function RuleHelpPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  rule: RuleInfo;
}) {
  const { colors: C, fill, border, height, rule } = props;
  const inner = Math.max(20, props.width - 8);
  const lines: Array<Array<{ text: string; color?: string }>> = [];
  lines.push([{ text: rule.title, color: C.cyan }]);
  lines.push([
    { text: `${rule.id}  ·  ${rule.category}  ·  default severity: `, color: C.dim },
    {
      text: rule.defaultSeverity,
      color: rule.defaultSeverity === "error" ? C.red : rule.defaultSeverity === "warning" ? C.yellow : C.cyan,
    },
  ]);
  lines.push([]);
  for (const line of wrapText(rule.description, inner)) lines.push([{ text: line, color: C.text }]);
  lines.push([]);
  lines.push([{ text: "How to fix", color: C.dim }]);
  for (const line of wrapText(rule.hint, inner)) lines.push([{ text: `↳ ${line}`, color: C.text }]);
  lines.push([]);
  lines.push([{ text: "Configuration", color: C.dim }]);
  lines.push([{ text: `ignore = ["${rule.id}"]`, color: C.green }]);
  lines.push([{ text: `ignore = ["${rule.id}:VARIABLE_NAME"]`, color: C.green }]);
  lines.push([{ text: `[severity]`, color: C.dim }]);
  lines.push([{ text: `${rule.id} = "${rule.defaultSeverity}"`, color: C.green }]);

  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title=" Rule help "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={2}
      paddingRight={2}
    >
      <box height={1} />
      {lines.slice(0, Math.max(1, height - 5)).map((segments, li) => (
        <box key={li} height={1} paddingLeft={1} paddingRight={1}>
          <text wrapMode="none" truncate fg={C.text}>
            {segments.length === 0
              ? " "
              : segments.map((segment, si) => (
                  <span key={si} fg={segment.color ?? C.text}>
                    {segment.text}
                  </span>
                ))}
          </text>
        </box>
      ))}
      <box flexGrow={1} />
      <text wrapMode="none" truncate fg={C.faint}>
        Esc or ? — close · i ignores this rule from a finding
      </text>
    </box>
  );
}

export function BulkFixPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  titles: string[];
  busy: boolean;
  error?: string;
}) {
  const { colors: C, fill, border, height, titles, busy, error } = props;
  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title=" Apply fixes "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={2}
      paddingRight={2}
    >
      <box height={1} />
      <text fg={C.text}>
        Apply {pluralize(titles.length, "fix", "fixes")}?
      </text>
      <box height={1} />
      {titles.slice(0, Math.max(1, height - 9)).map((title, index) => (
        <box key={`${title}:${index}`} height={1} paddingLeft={1}>
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={C.green}>• </span>
            {title}
          </text>
        </box>
      ))}
      {titles.length > Math.max(1, height - 9) ? (
        <text fg={C.faint}>{"  "}… {titles.length - Math.max(1, height - 9)} more</text>
      ) : null}
      <box height={1} />
      <text fg={C.dim}>A backup of every modified file is created before writing.</text>
      {error ? <text fg={C.red}>{error}</text> : null}
      <box flexGrow={1} />
      <box height={1} paddingLeft={1}>
        <text wrapMode="none" truncate>
          {busy ? (
            <span fg={C.yellow}>Applying…</span>
          ) : (
            <>
              <span fg={C.green}>[y]</span>
              <span fg={C.text}> Apply{"   "}</span>
              <span fg={C.red}>[n]</span>
              <span fg={C.text}> Cancel</span>
            </>
          )}
        </text>
      </box>
      <box height={1} />
    </box>
  );
}
