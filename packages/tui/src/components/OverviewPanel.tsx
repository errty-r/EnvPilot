import type { ThemeColors } from "@envpilot/config";
import type { Severity } from "@envpilot/engine";
import { columnWidths } from "../lib/layout";
import { padEnd, pluralize, truncate } from "../lib/text";
import type { OverviewModel, Pane } from "../lib/views";
import { gridBorderChars } from "./grid";
import type { BorderStyle, Fill } from "./types";

function bar(count: number, max: number, width = 14): string {
  if (max <= 0) return "░".repeat(width);
  const filled = Math.min(width, Math.max(count > 0 ? 1 : 0, Math.round((count / max) * width)));
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

function marker(isSelected: boolean): string {
  return isSelected ? "▸" : " ";
}

function sevIcon(value: Severity): string {
  return value === "error" ? "✖" : value === "warning" ? "▲" : "●";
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
  const { leftW, rightW } = columnWidths(width);
  // Left-column panes omit their right border; right-column panes own the shared
  // divider as their left border (single-line grid instead of double borders).
  const leftInner = Math.max(14, leftW - 1);
  const rightInner = Math.max(14, rightW - 2);
  const contentWLeft = Math.max(8, leftInner - 1);
  const contentWRight = Math.max(8, rightInner - 1);

  const sevColor = (value: Severity) =>
    value === "error" ? C.red : value === "warning" ? C.yellow : C.cyan;
  const rowBg = (isSel: boolean) => (isSel ? fill(C.selected) : undefined);
  const paneBorder = (pane: Pane) => (active === pane ? C.borderFocus : C.border);
  const paneTitleColor = (pane: Pane) => (active === pane ? C.cyan : C.dim);

  // ---- 1: Variables (top-left) ---------------------------------------------
  const varNameWidth = Math.max(8, Math.min(16, contentWLeft - 24));
  const varTypeWidth = Math.max(4, contentWLeft - (varNameWidth + 19));
  const varHeaderCells = ["EX", "LC", "CI", "CM", "CD", "DF"]
    .map((label) => label.padEnd(3))
    .join("");
  const variableRows = Math.max(1, rowA - 2);
  const variablesWindow = windowView(
    model.variables.length,
    active === "variables" ? selected : 0,
    variableRows,
    active === "variables",
  );

  // ---- 2: Files (top-right) ------------------------------------------------
  // Files and Coverage omit their bottom border: the next pane's top border is
  // the single separator line between stacked sections.
  const minFilesHeight = 4;
  const maxCoverageHeight = Math.max(4, rowA - minFilesHeight);
  const compactRowsNeeded = Math.max(1, Math.ceil(model.coverage.length / 2));
  const coverageCapacity = Math.max(1, maxCoverageHeight - 1);
  const coverageRows = Math.min(compactRowsNeeded, coverageCapacity);
  const showCoverageTotals =
    coverageCapacity > coverageRows && rowA - (coverageRows + 2) >= minFilesHeight;
  const coverageHeight = coverageRows + 1 + (showCoverageTotals ? 1 : 0);
  const filesHeight = Math.max(minFilesHeight, rowA - coverageHeight);
  const fileRowCount = Math.max(1, filesHeight - 1);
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
          border={["top", "left"]}
          customBorderChars={gridBorderChars(border, { topLeft: "├" })}
          borderStyle={border}
          borderColor={paneBorder("variables")}
          title={paneTitle(1, "Variables", model.variables.length, active === "variables")}
          titleColor={paneTitleColor("variables")}
          backgroundColor={fill(C.panel)}
        >
          <box height={1}>
            <text wrapMode="none" truncate fg={C.faint}>
              {" "}
              {padEnd("VARIABLE", varNameWidth + 1)}
              {varHeaderCells}
              {" TYPE"}
            </text>
          </box>
          {model.variables.length === 0 ? (
            <box height={1}>
              <text fg={C.faint}> none</text>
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
                  <box key={`${variable.name}:${index}`} height={1} backgroundColor={rowBg(isSel)}>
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
                {" "}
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
            border={["top", "left", "right"]}
            customBorderChars={gridBorderChars(border, { topLeft: "┼", topRight: "┤" })}
            borderStyle={border}
            borderColor={paneBorder("files")}
            title={paneTitle(2, "Files", model.files.length, active === "files")}
            titleColor={paneTitleColor("files")}
            backgroundColor={fill(C.panel)}
          >
            {model.files.length === 0 ? (
              <box height={1}>
                <text fg={C.faint}> none</text>
              </box>
            ) : (
              model.files
                .slice(filesWindow.start, filesWindow.start + filesWindow.shown)
                .map((file, offset) => {
                  const index = filesWindow.start + offset;
                  const isSel = active === "files" && index === selected;
                  return (
                    <box key={`${file.label}:${index}`} height={1} backgroundColor={rowBg(isSel)}>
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
                  {" "}
                  {filesWindow.indicator}
                </text>
              </box>
            ) : null}
          </box>

          <box
            width={rightW}
            height={coverageHeight}
            flexDirection="column"
            border={["top", "left", "right"]}
            customBorderChars={gridBorderChars(border, { topLeft: "├", topRight: "┤" })}
            borderStyle={border}
            borderColor={paneBorder("coverage")}
            title={paneTitle(3, "Source coverage", null, active === "coverage")}
            titleColor={paneTitleColor("coverage")}
            backgroundColor={fill(C.panel)}
          >
            {Array.from({ length: coverageRows }).map((_, row) => (
              <box key={`cov:${row}`} height={1}>
                <text wrapMode="none" truncate fg={C.text}>
                  <span fg={C.faint}> </span>
                  {[0, 1].map((col) => {
                    const item = model.coverage[row * 2 + col];
                    if (!item) {
                      return (
                        <span key={col}>
                          <span fg={C.faint}>{" ".repeat(coverageCellWidth)}</span>
                          {col === 0 ? <span fg={C.faint}> </span> : null}
                        </span>
                      );
                    }
                    return (
                      <span key={col}>
                        <span fg={C.dim}>
                          {padEnd(truncate(item.source, coverageLabelWidth), coverageLabelWidth)}
                        </span>
                        <span fg={C.faint}> </span>
                        <span fg={item.present > 0 ? C.cyan : C.faint}>
                          {`${item.present}/${item.total}`.padStart(coverageCountWidth)}
                        </span>
                        {col === 0 ? <span fg={C.faint}> </span> : null}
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
          border={["top", "left", "bottom"]}
          customBorderChars={gridBorderChars(border, { topLeft: "├" })}
          borderStyle={border}
          borderColor={paneBorder("findings")}
          title={paneTitle(4, "Findings", model.findings.length, active === "findings")}
          titleColor={paneTitleColor("findings")}
          backgroundColor={fill(C.panel)}
        >
          {model.findings.length === 0 ? (
            <box height={1}>
              <text wrapMode="none" truncate fg={C.green}>
                {" "}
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
                        {padEnd(
                          truncate(finding.rule, findingRuleWidth - 1),
                          findingRuleWidth,
                        )}{" "}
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
                {" "}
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
          customBorderChars={gridBorderChars(border, {
            topLeft: "┼",
            topRight: "┤",
            bottomLeft: "┴",
          })}
          borderStyle={border}
          borderColor={paneBorder("rules")}
          title={paneTitle(5, "Rules", model.rules.length, active === "rules")}
          titleColor={paneTitleColor("rules")}
          backgroundColor={fill(C.panel)}
        >
          {model.rules.length === 0 ? (
            <box height={1}>
              <text fg={C.faint}> none</text>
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
                {" "}
                {rulesWindow.indicator}
              </text>
            </box>
          ) : null}
        </box>
      </box>
    </box>
  );
}
