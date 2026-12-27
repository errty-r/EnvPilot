import type { ReactNode } from "react";
import type { BorderStyle as UiBorderStyle, ThemeColors } from "@envpilot/config";
import type { Severity, Summary } from "@envpilot/engine";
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

export interface KeyHint {
  key: string;
  label: string;
}

export function FooterBar(props: {
  colors: ThemeColors;
  fill: Fill;
  width: number;
  brand: string;
  hints: KeyHint[];
  status: string;
}) {
  const { colors: C, fill, width, brand, hints, status } = props;
  const hintNodes = hints.map((hint, i) => (
    <span key={`${hint.key}:${i}`}>
      {i > 0 ? <span fg={C.faint}>{"  "}</span> : null}
      <span fg={C.cyan}>{hint.key}</span>
      <span fg={C.dim}> {hint.label}</span>
    </span>
  ));
  const hintWidth = hints.reduce(
    (sum, hint, index) =>
      sum +
      displayWidth(hint.key) +
      1 +
      displayWidth(hint.label) +
      (index > 0 ? 2 : 0),
    0,
  );
  const brandWidth = displayWidth(brand);
  const statusWidth = status.length > 0 ? displayWidth(status) : 0;
  const sideWidth = Math.max(brandWidth, statusWidth);
  const innerWidth = Math.max(1, width - 2);
  // Equal side boxes put the hints at the exact screen center when there is room;
  // on narrow terminals fall back to natural brand/status widths so hints survive.
  const symmetric = sideWidth * 2 + hintWidth <= innerWidth;
  return (
    <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
      <box flexShrink={0} height={1} width={symmetric ? sideWidth : undefined}>
        <text wrapMode="none" fg={C.cyan}>
          {brand}
        </text>
      </box>
      <box flexGrow={1} flexShrink={1} height={1} justifyContent="center">
        <text wrapMode="none" truncate fg={C.dim}>
          {hintNodes}
        </text>
      </box>
      {status.length > 0 ? (
        <box
          flexShrink={0}
          height={1}
          width={symmetric ? sideWidth : undefined}
          justifyContent="flex-end"
        >
          <text wrapMode="none" fg={C.faint}>
            {status}
          </text>
        </box>
      ) : symmetric ? (
        <box flexShrink={0} height={1} width={sideWidth} />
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

// ---------------------------------------------------------------------------
// Views and overlays added for the richer TUI
// ---------------------------------------------------------------------------

import type { RuleInfo } from "@envpilot/engine";
import type { OverviewModel, Pane } from "./lib/views";
import { wrapText } from "./lib/text";

function bar(count: number, max: number, width = 14): string {
  if (max <= 0) return "░".repeat(width);
  const filled = Math.min(width, Math.max(count > 0 ? 1 : 0, Math.round((count / max) * width)));
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

interface WindowView {
  start: number;
  shown: number;
  indicator: string | null;
}

/** Slices a pane list around the cursor, reserving the last row for an overflow hint. */
function windowView(total: number, selected: number, rows: number, active: boolean): WindowView {
  if (rows <= 0) return { start: 0, shown: 0, indicator: null };
  if (total <= rows) return { start: 0, shown: total, indicator: null };
  const listRows = Math.max(0, rows - 1);
  if (listRows === 0) return { start: 0, shown: 0, indicator: `… ${total} more` };
  const start = active
    ? Math.max(0, Math.min(selected - Math.floor(listRows / 2), total - listRows))
    : 0;
  const shown = Math.min(listRows, total - start);
  const indicator = active
    ? `${start + 1}–${start + shown} of ${total} · ↑↓`
    : `… ${total - shown} more`;
  return { start, shown, indicator };
}

function paneTitle(num: number, label: string, count: number | null, active: boolean): string {
  const countPart = count === null ? "" : ` · ${count}`;
  return ` ${active ? "▸ " : ""}${num}: [${label}]${countPart} `;
}

export function OverviewPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  model: OverviewModel;
  active: Pane;
  selected: number;
}) {
  const { colors: C, fill, border, height, model, active, selected } = props;
  const width = Math.max(40, props.width);
  const avail = Math.max(20, height);
  const rowA = Math.max(10, Math.min(avail - 10, Math.floor(avail * 0.5)));
  const rowB = Math.max(10, avail - rowA);
  const leftW = Math.floor(width * 0.58);
  const rightW = Math.max(20, width - leftW);
  const leftInner = Math.max(14, leftW - 2);
  const rightInner = Math.max(14, rightW - 2);
  const contentWLeft = Math.max(8, leftInner - 2);
  const contentWRight = Math.max(8, rightInner - 2);

  const sevColor = (value: Severity) =>
    value === "error" ? C.red : value === "warning" ? C.yellow : C.cyan;
  const sevIcon = (value: Severity) =>
    value === "error" ? "✖" : value === "warning" ? "▲" : "●";
  const marker = (isSel: boolean) => (isSel ? "▸ " : "  ");
  const rowBg = (isSel: boolean) => (isSel ? fill(C.selected) : undefined);
  const paneBorder = (pane: Pane) => (active === pane ? C.borderFocus : C.border);
  const paneTitleColor = (pane: Pane) => (active === pane ? C.cyan : C.dim);

  // ---- 1: Variables (top-left) ---------------------------------------------
  const varNameWidth = Math.max(8, Math.min(16, contentWLeft - 24));
  const varTypeWidth = Math.max(4, contentWLeft - (varNameWidth + 19));
  const varHeaderCells = ["EX", "LC", "CI", "CM", "CD", "DF"]
    .map((label) => label.padEnd(3))
    .join("");
  const variableRows = Math.max(1, rowA - 3);
  const variablesWindow = windowView(
    model.variables.length,
    active === "variables" ? selected : 0,
    variableRows,
    active === "variables",
  );

  // ---- 2: Files (top-right) ------------------------------------------------
  const minFilesHeight = 5;
  const maxCoverageHeight = Math.max(5, rowA - minFilesHeight);
  const compactRowsNeeded = Math.max(1, Math.ceil(model.coverage.length / 2));
  const coverageCapacity = Math.max(1, maxCoverageHeight - 2);
  const coverageRows = Math.min(compactRowsNeeded, coverageCapacity);
  const showCoverageTotals =
    coverageCapacity > coverageRows && rowA - (coverageRows + 3) >= minFilesHeight;
  const coverageHeight = coverageRows + 2 + (showCoverageTotals ? 1 : 0);
  const filesHeight = Math.max(minFilesHeight, rowA - coverageHeight);
  const fileRowCount = Math.max(1, filesHeight - 2);
  const fileBarWidth = Math.max(4, Math.min(10, contentWRight - 20));
  const filePathWidth = Math.max(8, contentWRight - fileBarWidth - 4);
  const maxFileCount = Math.max(1, ...model.files.map((file) => file.count));
  const filesWindow = windowView(
    model.files.length,
    active === "files" ? selected : 0,
    fileRowCount,
    active === "files",
  );

  // ---- 3: Source coverage (below Files) ------------------------------------
  const coverageCellWidth = Math.max(10, Math.floor((rightInner - 2) / 2));
  const coverageCountWidth = Math.max(
    3,
    ...model.coverage.map((item) => `${item.present}/${item.total}`.length),
  );
  const coverageLabelWidth = Math.max(4, coverageCellWidth - coverageCountWidth - 1);

  // ---- 4: Findings (bottom-left) -------------------------------------------
  const findingRowCount = Math.max(1, rowB - 2);
  const findingRuleWidth = Math.max(9, Math.min(17, Math.floor(contentWLeft * 0.36)));
  const findingVarWidth = Math.max(7, Math.min(12, Math.floor(contentWLeft * 0.26)));
  const findingsWindow = windowView(
    model.findings.length,
    active === "findings" ? selected : 0,
    findingRowCount,
    active === "findings",
  );

  // ---- 5: Rules (bottom-right) ---------------------------------------------
  const ruleRowCount = Math.max(1, rowB - 2);
  const rulesBarWidth = Math.max(3, Math.min(6, contentWRight - 22));
  const ruleIdWidth = Math.max(8, contentWRight - rulesBarWidth - 6);
  const maxRuleCount = Math.max(1, ...model.rules.map((rule) => rule.count));
  const rulesWindow = windowView(
    model.rules.length,
    active === "rules" ? selected : 0,
    ruleRowCount,
    active === "rules",
  );

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      {/* Top row: Variables | (Files over Source coverage) */}
      <box flexDirection="row" width={width} height={rowA}>
        <box
          width={leftW}
          height={rowA}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={paneBorder("variables")}
          title={paneTitle(1, "Variables", model.variables.length, active === "variables")}
          titleColor={paneTitleColor("variables")}
          backgroundColor={fill(C.panel)}
        >
          <box height={1}>
            <text wrapMode="none" truncate fg={C.faint}>
              {"  "}
              {padEnd("VARIABLE", varNameWidth + 1)}
              {varHeaderCells}
              {" TYPE"}
            </text>
          </box>
          {model.variables.length === 0 ? (
            <box height={1}>
              <text fg={C.faint}>none</text>
            </box>
          ) : (
            model.variables
              .slice(variablesWindow.start, variablesWindow.start + variablesWindow.shown)
              .map((variable, offset) => {
                const index = variablesWindow.start + offset;
                const isSel = active === "variables" && index === selected;
                const p = variable.presence;
                const flags = [
                  p.example,
                  p.local,
                  p.ci,
                  p.compose,
                  p.code,
                  Boolean((p as { dockerfile?: boolean }).dockerfile),
                ];
                return (
                  <box
                    key={`${variable.name}:${index}`}
                    height={1}
                    backgroundColor={rowBg(isSel)}
                  >
                    <text wrapMode="none" truncate fg={C.text}>
                      <span fg={isSel ? C.cyan : C.faint}>{marker(isSel)}</span>
                      <span fg={C.text}>
                        {padEnd(truncate(variable.name, varNameWidth - 1), varNameWidth)}{" "}
                      </span>
                      {flags.map((present, fi) => (
                        <span key={fi} fg={present ? C.green : C.faint}>
                          {present ? "●" : "·"}
                          {"  "}
                        </span>
                      ))}
                      <span fg={C.cyan}>{truncate(variable.typeLabel, varTypeWidth)}</span>
                    </text>
                  </box>
                );
              })
          )}
          {variablesWindow.indicator ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                {variablesWindow.indicator}
              </text>
            </box>
          ) : null}
        </box>

        <box width={rightW} height={rowA} flexDirection="column">
          <box
            width={rightW}
            height={filesHeight}
            flexDirection="column"
            border
            borderStyle={border}
            borderColor={paneBorder("files")}
            title={paneTitle(2, "Files", model.files.length, active === "files")}
            titleColor={paneTitleColor("files")}
            backgroundColor={fill(C.panel)}
          >
            {model.files.length === 0 ? (
              <box height={1}>
                <text fg={C.faint}>none</text>
              </box>
            ) : (
              model.files
                .slice(filesWindow.start, filesWindow.start + filesWindow.shown)
                .map((file, offset) => {
                  const index = filesWindow.start + offset;
                  const isSel = active === "files" && index === selected;
                  return (
                    <box
                      key={`${file.label}:${index}`}
                      height={1}
                      backgroundColor={rowBg(isSel)}
                    >
                      <text wrapMode="none" truncate fg={C.text}>
                        <span fg={isSel ? C.cyan : C.faint}>{marker(isSel)}</span>
                        <span fg={file.count > 0 ? C.text : C.dim}>
                          {padEnd(truncate(file.label, filePathWidth - 1), filePathWidth)}{" "}
                        </span>
                        <span fg={file.count > 0 ? C.green : C.faint}>
                          {bar(file.count, maxFileCount, fileBarWidth)}{" "}
                        </span>
                        <span fg={file.count > 0 ? C.dim : C.faint}>
                          {String(file.count).padStart(2)}
                        </span>
                      </text>
                    </box>
                  );
                })
            )}
            {filesWindow.indicator ? (
              <box height={1}>
                <text wrapMode="none" truncate fg={C.faint}>
                  {filesWindow.indicator}
                </text>
              </box>
            ) : null}
          </box>

          <box
            width={rightW}
            height={coverageHeight}
            flexDirection="column"
            border
            borderStyle={border}
            borderColor={paneBorder("coverage")}
            title={paneTitle(3, "Source coverage", null, active === "coverage")}
            titleColor={paneTitleColor("coverage")}
            backgroundColor={fill(C.panel)}
          >
            {Array.from({ length: coverageRows }).map((_, row) => (
              <box key={`cov:${row}`} height={1}>
                <text wrapMode="none" truncate fg={C.text}>
                  <span fg={C.faint}>{" "}</span>
                  {[0, 1].map((col) => {
                    const item = model.coverage[row * 2 + col];
                    if (!item) {
                      return (
                        <span key={col}>
                          <span fg={C.faint}>{" ".repeat(coverageCellWidth)}</span>
                          {col === 0 ? <span fg={C.faint}>{" "}</span> : null}
                        </span>
                      );
                    }
                    return (
                      <span key={col}>
                        <span fg={C.dim}>
                          {padEnd(truncate(item.source, coverageLabelWidth), coverageLabelWidth)}
                        </span>
                        <span fg={C.faint}>{" "}</span>
                        <span fg={item.present > 0 ? C.cyan : C.faint}>
                          {`${item.present}/${item.total}`.padStart(coverageCountWidth)}
                        </span>
                        {col === 0 ? <span fg={C.faint}>{" "}</span> : null}
                      </span>
                    );
                  })}
                </text>
              </box>
            ))}
            {showCoverageTotals ? (
              <box height={1}>
                <text wrapMode="none" truncate fg={C.faint}>
                  {" "}
                  {pluralize(model.totals.variables, "variable")} ·{" "}
                  {pluralize(model.totals.reads, "read")} ·{" "}
                  {pluralize(model.totals.fixes, "fix", "fixes")}
                </text>
              </box>
            ) : null}
          </box>
        </box>
      </box>

      {/* Bottom row: Findings | Rules */}
      <box flexDirection="row" width={width} height={rowB}>
        <box
          width={leftW}
          height={rowB}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={paneBorder("findings")}
          title={paneTitle(4, "Findings", model.findings.length, active === "findings")}
          titleColor={paneTitleColor("findings")}
          backgroundColor={fill(C.panel)}
        >
          {model.findings.length === 0 ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.green}>
                ✓ No findings · Configuration looks healthy
              </text>
            </box>
          ) : (
            model.findings
              .slice(findingsWindow.start, findingsWindow.start + findingsWindow.shown)
              .map((finding, offset) => {
                const index = findingsWindow.start + offset;
                const isSel = active === "findings" && index === selected;
                return (
                  <box
                    key={`${finding.rule}:${finding.location}:${index}`}
                    height={1}
                    backgroundColor={rowBg(isSel)}
                  >
                    <text wrapMode="none" truncate fg={C.text}>
                      <span fg={isSel ? C.cyan : C.faint}>{marker(isSel)}</span>
                      <span fg={sevColor(finding.severity)}>{sevIcon(finding.severity)} </span>
                      <span fg={C.blue}>
                        {padEnd(truncate(finding.rule, findingRuleWidth - 1), findingRuleWidth)}{" "}
                      </span>
                      <span fg={C.text}>
                        {padEnd(
                          truncate(finding.variable ?? "—", findingVarWidth - 1),
                          findingVarWidth,
                        )}{" "}
                      </span>
                      <span fg={C.dim}>{finding.location}</span>
                    </text>
                  </box>
                );
              })
          )}
          {findingsWindow.indicator ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                {findingsWindow.indicator}
              </text>
            </box>
          ) : null}
        </box>

        <box
          width={rightW}
          height={rowB}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={paneBorder("rules")}
          title={paneTitle(5, "Rules", model.rules.length, active === "rules")}
          titleColor={paneTitleColor("rules")}
          backgroundColor={fill(C.panel)}
        >
          {model.rules.length === 0 ? (
            <box height={1}>
              <text fg={C.faint}>none</text>
            </box>
          ) : (
            model.rules
              .slice(rulesWindow.start, rulesWindow.start + rulesWindow.shown)
              .map((rule, offset) => {
                const index = rulesWindow.start + offset;
                const isSel = active === "rules" && index === selected;
                return (
                  <box key={`${rule.label}:${index}`} height={1} backgroundColor={rowBg(isSel)}>
                    <text wrapMode="none" truncate fg={C.text}>
                      <span fg={isSel ? C.cyan : C.faint}>{marker(isSel)}</span>
                      <span fg={rule.severity ? sevColor(rule.severity) : C.cyan}>
                        {sevIcon(rule.severity ?? "info")}{" "}
                      </span>
                      <span fg={rule.count > 0 ? C.text : C.dim}>
                        {padEnd(truncate(rule.label, ruleIdWidth - 1), ruleIdWidth)}{" "}
                      </span>
                      <span fg={rule.count > 0 ? C.blue : C.faint}>
                        {bar(rule.count, maxRuleCount, rulesBarWidth)}{" "}
                      </span>
                      <span fg={rule.count > 0 ? C.yellow : C.faint}>
                        {String(rule.count).padStart(2)}
                      </span>
                    </text>
                  </box>
                );
              })
          )}
          {rulesWindow.indicator ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                {rulesWindow.indicator}
              </text>
            </box>
          ) : null}
        </box>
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
      paddingLeft={1}
      paddingRight={1}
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
          {"─".repeat(Math.max(1, width - 6))}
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
      paddingLeft={1}
      paddingRight={1}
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
  const inner = Math.max(20, props.width - 6);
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
      paddingLeft={1}
      paddingRight={1}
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

export function DetailsPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  title: string;
  lines: Array<Array<{ text: string; color?: string }>>;
}) {
  const { colors: C, fill, border, height, title, lines } = props;
  const rows = Math.max(1, height - 2);
  const hasOverflow = lines.length > rows;
  const visible = hasOverflow ? lines.slice(0, Math.max(0, rows - 1)) : lines;
  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title={` ${title} `}
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={1}
      paddingRight={1}
    >
      {visible.map((segments, index) => (
        <box key={index} height={1}>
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
      {hasOverflow ? (
        <box height={1}>
          <text wrapMode="none" truncate fg={C.faint}>
            … {lines.length - visible.length} more lines · Esc to close
          </text>
        </box>
      ) : null}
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
      paddingLeft={1}
      paddingRight={1}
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
