import type { ThemeColors } from "@envpilot/config";
import type { Summary } from "@envpilot/engine";
import { displayWidth, pluralize, truncate } from "../lib/text";
import type { BorderStyle, Fill, Notice } from "./types";

export interface FilterSegment {
  label: string;
  value: string;
  color: string;
}

export interface SearchCounts {
  findings: number;
  files: number;
  variables: number;
  rules: number;
}

export interface TopChromeProps {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  width: number;
  root: string;
  searchOpen: boolean;
  searchDraft: string;
  effectiveSearch: string;
  kindFilter: string;
  fileFilter: string | null;
  ruleFilter: string | null;
  sortLabel: string;
  visibleCount: number;
  searchCounts: SearchCounts;
  notice: Notice | null;
  watching: boolean;
  summary: Summary;
}

export function TopChrome({
  colors: C,
  fill,
  border,
  width,
  root,
  searchOpen,
  searchDraft,
  effectiveSearch,
  kindFilter,
  fileFilter,
  ruleFilter,
  sortLabel,
  visibleCount,
  searchCounts,
  notice,
  watching,
  summary,
}: TopChromeProps) {
  const activeFilterSegs: FilterSegment[] = [];
  if (effectiveSearch) {
    activeFilterSegs.push({ label: "Search: ", value: `"${effectiveSearch}"`, color: C.cyan });
  }
  if (kindFilter !== "all") {
    activeFilterSegs.push({ label: "Kind: ", value: kindFilter, color: C.yellow });
  }
  if (fileFilter) activeFilterSegs.push({ label: "File: ", value: fileFilter, color: C.cyan });
  if (ruleFilter) activeFilterSegs.push({ label: "Rule: ", value: ruleFilter, color: C.blue });
  const filterSegs: FilterSegment[] = [
    ...activeFilterSegs,
    { label: "Sort: ", value: sortLabel, color: sortLabel === "—" ? C.faint : C.text },
    { label: "Visible: ", value: String(visibleCount), color: C.text },
  ];
  const filterText = searchOpen
    ? `Search: ${searchDraft}▌`
    : filterSegs.map((segment) => `${segment.label}${segment.value}`).join("  ");
  const topAvail = Math.max(1, width - 1); // 1-cell gap between the two panes
  const filterPaneWidth = Math.max(
    30,
    Math.min(
      Math.floor(topAvail * 0.56),
      Math.max(Math.floor(topAvail * 0.44), displayWidth(filterText) + 4),
    ),
  );
  const statusPaneWidth = Math.max(24, topAvail - filterPaneWidth);
  const statusPaneTitle = ` Status · ${truncate(root, Math.max(6, statusPaneWidth - 18))} `;
  const toneFg = (tone: Notice["tone"]) =>
    tone === "success"
      ? C.green
      : tone === "warning"
        ? C.yellow
        : tone === "error"
          ? C.red
          : C.cyan;

  return (
    <box flexDirection="row" height={3} backgroundColor={fill(C.bg)}>
      <box
        width={filterPaneWidth}
        height={3}
        border
        borderStyle={border}
        borderColor={searchOpen ? C.borderFocus : C.border}
        title={searchOpen ? " Filter · search " : " Filter "}
        titleColor={searchOpen ? C.cyan : C.dim}
        backgroundColor={fill(C.panel)}
        paddingLeft={1}
      >
        {searchOpen ? (
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={C.dim}>{"Search: "}</span>
            <span fg={C.cyan}>{searchDraft}</span>
            <span fg={C.cyan}>▌</span>
          </text>
        ) : (
          <text wrapMode="none" truncate fg={C.text}>
            {filterSegs.map((segment, index) => (
              <span key={`${segment.label}:${index}`}>
                {index > 0 ? <span fg={C.faint}>{"  "}</span> : null}
                <span fg={C.dim}>{segment.label}</span>
                <span fg={segment.color}>{segment.value}</span>
              </span>
            ))}
          </text>
        )}
      </box>
      <box width={1} height={3} backgroundColor={fill(C.bg)} />
      <box
        width={statusPaneWidth}
        height={3}
        border
        borderStyle={border}
        borderColor={C.border}
        title={statusPaneTitle}
        titleColor={C.dim}
        backgroundColor={fill(C.panel)}
        paddingLeft={1}
      >
        {searchOpen ? (
          searchDraft.trim().length === 0 ? (
            <text wrapMode="none" truncate fg={C.dim}>
              Type to search · Enter apply · Esc cancel
            </text>
          ) : (
            <text wrapMode="none" truncate fg={C.text}>
              <span fg={C.dim}>{"Matches  "}</span>
              <span fg={searchCounts.findings > 0 ? C.cyan : C.faint}>
                {pluralize(searchCounts.findings, "finding")}
              </span>
              <span fg={C.faint}>{" · "}</span>
              <span fg={searchCounts.files > 0 ? C.cyan : C.faint}>
                {pluralize(searchCounts.files, "file")}
              </span>
              <span fg={C.faint}>{" · "}</span>
              <span fg={searchCounts.variables > 0 ? C.cyan : C.faint}>
                {pluralize(searchCounts.variables, "variable")}
              </span>
              <span fg={C.faint}>{" · "}</span>
              <span fg={searchCounts.rules > 0 ? C.cyan : C.faint}>
                {pluralize(searchCounts.rules, "rule")}
              </span>
            </text>
          )
        ) : notice ? (
          <text wrapMode="none" truncate fg={toneFg(notice.tone)}>
            {notice.text}
          </text>
        ) : (
          <text wrapMode="none" truncate fg={C.text}>
            <span fg={watching ? C.green : C.faint}>{watching ? "● live" : "○ watch off"}</span>
            <span fg={C.faint}> </span>
            <span fg={summary.errors > 0 ? C.red : C.dim}>
              ✖ {pluralize(summary.errors, "error")}
            </span>
            <span fg={C.faint}> </span>
            <span fg={summary.warnings > 0 ? C.yellow : C.dim}>
              ▲ {pluralize(summary.warnings, "warning")}
            </span>
            <span fg={C.faint}> </span>
            <span fg={summary.infos > 0 ? C.cyan : C.dim}>
              ● {pluralize(summary.infos, "info")}
            </span>
          </text>
        )}
      </box>
    </box>
  );
}
