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
  notice?: Notice | null;
}) {
  const { colors: C, fill, hints, status, notice } = props;
  return (
    <box height={1} flexDirection="row" backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
      <box flexGrow={1} flexShrink={1} height={1}>
        {notice ? (
          <text wrapMode="none" truncate fg={toneColor(C, notice.tone)}>
            {notice.text}
          </text>
        ) : (
          <text wrapMode="none" truncate fg={C.dim}>
            {hints.map((hint, i) => (
              <span key={`${hint.key}:${i}`}>
                {i > 0 ? <span fg={C.faint}>{"  "}</span> : null}
                <span fg={C.cyan}>{hint.key}</span>
                <span fg={C.dim}> {hint.label}</span>
              </span>
            ))}
          </text>
        )}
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

export interface SearchCounts {
  findings: number;
  files: number;
  variables: number;
  rules: number;
}

export interface OverviewSearch {
  query: string;
  active: boolean;
  counts: SearchCounts;
}

/** A standalone small Search window. Used inside Overview and as a floating window while typing. */
export function SearchPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  search: OverviewSearch;
}) {
  const { colors: C, fill, border, height, width, search } = props;
  const { query, active, counts } = search;
  const contentRows = Math.max(1, height - 2);
  const hasQuery = query.trim().length > 0;
  const count = (n: number, singular: string, plural = `${singular}s`) => (
    <span fg={n > 0 ? C.cyan : C.faint}>{pluralize(n, singular, plural)}</span>
  );
  return (
    <box
      width={width}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={active ? C.borderFocus : C.border}
      title=" Search "
      titleColor={active ? C.cyan : C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={1}
      paddingRight={1}
    >
      <box height={1}>
        <text wrapMode="none" truncate fg={C.text}>
          <span fg={C.cyan}>› </span>
          {hasQuery ? query : <span fg={C.faint}>Search findings, files, rules, variables…</span>}
          {active ? <span fg={C.cyan}>▌</span> : null}
        </text>
      </box>
      {contentRows >= 2 ? (
        <box height={1}>
          {hasQuery ? (
            <text wrapMode="none" truncate fg={C.faint}>
              <span fg={C.dim}>{"Matches  "}</span>
              {count(counts.findings, "finding")}
              <span fg={C.faint}>{" · "}</span>
              {count(counts.files, "file")}
              <span fg={C.faint}>{" · "}</span>
              {count(counts.variables, "variable")}
              <span fg={C.faint}>{" · "}</span>
              {count(counts.rules, "rule")}
            </text>
          ) : (
            <text wrapMode="none" truncate fg={active ? C.dim : C.faint}>
              {active ? "Type to search…" : "Press / to search across views"}
            </text>
          )}
        </box>
      ) : null}
      {contentRows >= 3 ? (
        <box height={1}>
          <text wrapMode="none" truncate fg={C.faint}>
            {active
              ? "Enter apply · Esc cancel"
              : hasQuery
                ? "Esc clears · / edits · 1–5 open matching views"
                : 'Try "port", "secret" or "missing"'}
          </text>
        </box>
      ) : null}
      {contentRows >= 4 && !active ? (
        <box height={1}>
          <text wrapMode="none" truncate fg={C.faint}>
            Search filters every view
          </text>
        </box>
      ) : null}
    </box>
  );
}

interface Budget {
  shown: number;
  more: boolean;
  lines: number;
}

/** Fits `total` rows into `rows` lines, reserving the last line for a "… N more" hint. */
function fitRows(total: number, rows: number): Budget {
  if (total === 0) return { shown: 0, more: false, lines: 1 };
  if (total <= rows) return { shown: total, more: false, lines: total };
  const shown = Math.max(0, rows - 1);
  return { shown, more: true, lines: shown + 1 };
}

export function OverviewPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  model: OverviewModel;
  search: OverviewSearch;
}) {
  const { colors: C, fill, border, height, model, search } = props;
  const width = Math.max(40, props.width);
  const gap = 1;
  const avail = Math.max(15, height - 2);
  const topHeight = Math.max(5, Math.floor(avail * 0.32));
  const middleHeight = Math.max(5, Math.floor(avail * 0.36));
  const bottomHeight = Math.max(5, avail - topHeight - middleHeight);

  const leftWidth = Math.floor((width - gap) * 0.56);
  const rightWidth = Math.max(20, width - gap - leftWidth);
  const leftTextWidth = Math.max(14, leftWidth - 4);
  const rightTextWidth = Math.max(14, rightWidth - 4);

  const sevColor = (value: Severity) =>
    value === "error" ? C.red : value === "warning" ? C.yellow : C.cyan;
  const sevIcon = (value: Severity) =>
    value === "error" ? "✖" : value === "warning" ? "▲" : "●";

  // ---- Findings window (top-left) ------------------------------------------
  const findingRuleWidth = Math.max(9, Math.min(17, Math.floor(leftTextWidth * 0.34)));
  const findingVarWidth = Math.max(7, Math.min(12, Math.floor(leftTextWidth * 0.24)));
  const findingsRows = Math.max(1, topHeight - 2 - 1); // summary line + rows
  const findingsBudget = fitRows(model.findings.length, findingsRows);

  // ---- Files window (top-right) --------------------------------------------
  const fileBarWidth = Math.max(4, Math.min(10, rightTextWidth - 20));
  const filePathWidth = Math.max(8, rightTextWidth - fileBarWidth - 4);
  const maxFileCount = Math.max(1, ...model.files.map((file) => file.count));
  const filesBudget = fitRows(model.files.length, Math.max(1, topHeight - 2));

  // ---- Variables window (middle-left) --------------------------------------
  const varNameWidth = Math.max(8, Math.min(16, leftTextWidth - 24));
  const varHeaders = ["EX", "LC", "CI", "CM", "CD", "DF"];
  const varHeaderCells = varHeaders.map((label) => label.padEnd(3)).join("");
  const variablesBudget = fitRows(model.variables.length, Math.max(1, middleHeight - 2 - 1));

  // ---- Rules window (middle-right) -----------------------------------------
  const rulesBarWidth = Math.max(3, Math.min(6, rightTextWidth - 22));
  const ruleIdWidth = Math.max(8, rightTextWidth - 2 - rulesBarWidth - 4);
  const maxRuleCount = Math.max(1, ...model.rules.map((rule) => rule.count));
  const rulesBudget = fitRows(model.rules.length, Math.max(1, middleHeight - 2));

  // ---- Source coverage window (bottom-right) -------------------------------
  const coverageRows = Math.max(1, bottomHeight - 2);
  const coverageBarWidth = Math.max(4, Math.min(10, rightTextWidth - 22));
  const maxCoverage = Math.max(1, ...model.coverage.map((item) => item.total));
  const compactCoverage = coverageRows < Math.min(model.coverage.length, 6);
  const compactCoverageRows = Math.ceil(model.coverage.length / 2);

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      {/* Row 1: Findings | Files */}
      <box flexDirection="row" width={width} height={topHeight}>
        <box
          width={leftWidth}
          height={topHeight}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={C.border}
          title={` Findings (${model.findings.length}) `}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          <box height={1}>
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={model.bySeverity.error > 0 ? C.red : C.dim}>
                ✖ {pluralize(model.bySeverity.error, "error")}
              </span>
              <span fg={C.faint}>{"  "}</span>
              <span fg={model.bySeverity.warning > 0 ? C.yellow : C.dim}>
                ▲ {pluralize(model.bySeverity.warning, "warning")}
              </span>
              <span fg={C.faint}>{"  "}</span>
              <span fg={model.bySeverity.info > 0 ? C.cyan : C.dim}>
                ● {pluralize(model.bySeverity.info, "info")}
              </span>
            </text>
          </box>
          {model.findings.length === 0 ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.green}>
                ✓ Configuration looks healthy
              </text>
            </box>
          ) : (
            model.findings.slice(0, findingsBudget.shown).map((finding, index) => (
              <box key={`${finding.rule}:${finding.location}:${index}`} height={1}>
                <text wrapMode="none" truncate fg={C.text}>
                  <span fg={sevColor(finding.severity)}>{sevIcon(finding.severity)} </span>
                  <span fg={C.blue}>
                    {padEnd(truncate(finding.rule, findingRuleWidth - 1), findingRuleWidth)}{" "}
                  </span>
                  <span fg={C.text}>
                    {padEnd(truncate(finding.variable ?? "—", findingVarWidth - 1), findingVarWidth)}{" "}
                  </span>
                  <span fg={C.dim}>{finding.location}</span>
                </text>
              </box>
            ))
          )}
          {findingsBudget.more ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                … {model.findings.length - findingsBudget.shown} more · press 2
              </text>
            </box>
          ) : null}
        </box>

        <box width={gap} height={topHeight} backgroundColor={fill(C.bg)} />

        <box
          width={rightWidth}
          height={topHeight}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={C.border}
          title={` Files (${model.files.length}) `}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          {model.files.length === 0 ? (
            <box height={1}>
              <text fg={C.faint}>none</text>
            </box>
          ) : (
            model.files.slice(0, filesBudget.shown).map((file, index) => (
              <box key={`${file.label}:${index}`} height={1}>
                <text wrapMode="none" truncate fg={C.text}>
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
            ))
          )}
          {filesBudget.more ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                … {model.files.length - filesBudget.shown} more · press 3
              </text>
            </box>
          ) : null}
        </box>
      </box>

      <box height={gap} backgroundColor={fill(C.bg)} />

      {/* Row 2: Variables | Rules */}
      <box flexDirection="row" width={width} height={middleHeight}>
        <box
          width={leftWidth}
          height={middleHeight}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={C.border}
          title={` Variables (${model.variables.length}) `}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          <box height={1}>
            <text wrapMode="none" truncate fg={C.faint}>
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
            model.variables.slice(0, variablesBudget.shown).map((variable, index) => {
              const p = variable.presence;
              const flags = [
                p.example,
                p.local,
                p.ci,
                p.compose,
                p.code,
                Boolean(p.dockerfile),
              ];
              const typeMax = Math.max(4, leftTextWidth - (varNameWidth + 20));
              return (
                <box key={`${variable.name}:${index}`} height={1}>
                  <text wrapMode="none" truncate fg={C.text}>
                    <span fg={C.text}>
                      {padEnd(truncate(variable.name, varNameWidth - 1), varNameWidth)}{" "}
                    </span>
                    {flags.map((present, fi) => (
                      <span key={fi} fg={present ? C.green : C.faint}>
                        {present ? "●" : "·"}
                        {"  "}
                      </span>
                    ))}
                    <span fg={C.cyan}>{truncate(variable.typeLabel, typeMax)}</span>
                  </text>
                </box>
              );
            })
          )}
          {variablesBudget.more ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                … {model.variables.length - variablesBudget.shown} more · press 4
              </text>
            </box>
          ) : null}
        </box>

        <box width={gap} height={middleHeight} backgroundColor={fill(C.bg)} />

        <box
          width={rightWidth}
          height={middleHeight}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={C.border}
          title={` Rules (${model.rules.length}) `}
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          {model.rules.length === 0 ? (
            <box height={1}>
              <text fg={C.faint}>none</text>
            </box>
          ) : (
            model.rules.slice(0, rulesBudget.shown).map((rule) => (
              <box key={rule.label} height={1}>
                <text wrapMode="none" truncate fg={C.text}>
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
            ))
          )}
          {rulesBudget.more ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.faint}>
                … {model.rules.length - rulesBudget.shown} more · press 5
              </text>
            </box>
          ) : null}
        </box>
      </box>

      <box height={gap} backgroundColor={fill(C.bg)} />

      {/* Row 3: Search | Source coverage */}
      <box flexDirection="row" width={width} height={bottomHeight}>
        <SearchPanel
          colors={C}
          fill={fill}
          border={border}
          height={bottomHeight}
          width={leftWidth}
          search={search}
        />

        <box width={gap} height={bottomHeight} backgroundColor={fill(C.bg)} />

        <box
          width={rightWidth}
          height={bottomHeight}
          flexDirection="column"
          border
          borderStyle={border}
          borderColor={C.border}
          title=" Source coverage "
          titleColor={C.dim}
          backgroundColor={fill(C.panel)}
          paddingLeft={1}
          paddingRight={1}
        >
          {compactCoverage ? (
            Array.from({ length: Math.min(compactCoverageRows, coverageRows) }).map((_, row) => {
              const cellWidth = Math.max(10, Math.floor((rightTextWidth - 2) / 2));
              return (
                <box key={`cov:${row}`} height={1}>
                  <text wrapMode="none" truncate fg={C.text}>
                    {[0, 1].map((col) => {
                      const item = model.coverage[row * 2 + col];
                      if (!item) return <span key={col}>{" ".repeat(cellWidth + 2)}</span>;
                      return (
                        <span key={col}>
                          <span fg={C.dim}>
                            {padEnd(truncate(item.source, cellWidth - 4), cellWidth - 3)}
                          </span>
                          <span fg={item.present > 0 ? C.cyan : C.faint}>
                            {item.present}/{item.total}
                          </span>
                          {col === 0 ? <span fg={C.faint}>{"  "}</span> : null}
                        </span>
                      );
                    })}
                  </text>
                </box>
              );
            })
          ) : (
            <>
              {model.coverage.slice(0, coverageRows).map((item) => (
                <box key={item.source} height={1}>
                  <text wrapMode="none" truncate fg={C.text}>
                    <span fg={C.dim}>{padEnd(item.source, 11)}</span>
                    <span fg={item.present > 0 ? C.cyan : C.faint}>
                      {bar(item.present, maxCoverage, coverageBarWidth)}{" "}
                    </span>
                    <span fg={C.dim}>
                      {item.present}/{item.total}
                    </span>
                  </text>
                </box>
              ))}
            </>
          )}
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
