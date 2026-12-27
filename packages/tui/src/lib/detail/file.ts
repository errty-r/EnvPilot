import type { ThemeColors } from "@envpilot/config";
import type { Finding, Severity } from "@envpilot/engine";
import type { FileItem } from "../views";
import { padEnd } from "../text";
import {
  blankLine,
  field,
  pushWrapped,
  sectionTitle,
  severityColor,
  severityIcon,
} from "./primitives";
import type { Seg } from "./types";

export function buildFileDetail(
  item: FileItem,
  findings: Finding[],
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: item.path, color: colors.cyan }]);
  out.push(blankLine());
  out.push(sectionTitle("File", width, colors.border));
  if (item.kind) {
    out.push(field("Kind", item.kind, colors.text, colors));
  }
  if (item.gitIgnored !== undefined) {
    const git =
      item.gitTracked === true
        ? "tracked"
        : item.gitIgnored
          ? "ignored"
          : item.gitTracked === false
            ? "untracked"
            : "not ignored";
    out.push(field("Git", git, item.gitIgnored ? colors.green : colors.text, colors));
  }
  out.push([
    { text: padEnd("Findings", 10), color: colors.dim },
    { text: `✖ ${item.errors} `, color: colors.red },
    { text: `▲ ${item.warnings} `, color: colors.yellow },
    { text: `● ${item.infos}`, color: colors.cyan },
  ]);
  const fileFindings = findings
    .filter((f) => f.file === item.path)
    .toSorted(
      (a, b) =>
        severityRankOf(a.severity) - severityRankOf(b.severity) || (a.line ?? 0) - (b.line ?? 0),
    );
  out.push(blankLine());
  out.push(sectionTitle(`Findings (${fileFindings.length})`, width, colors.border));
  if (fileFindings.length === 0) {
    out.push([{ text: "  none", color: colors.faint }]);
  }
  const limit = Math.max(4, Math.min(fileFindings.length, 12));
  for (const f of fileFindings.slice(0, limit)) {
    out.push([
      { text: `  ${severityIcon(f.severity)} `, color: severityColor(colors, f.severity) },
      { text: `${padEnd(f.rule, 18)} `, color: colors.blue },
      {
        text: `${f.variable ?? "—"}${f.line !== undefined ? `:${f.line}` : ""}`,
        color: colors.text,
      },
    ]);
  }
  if (fileFindings.length > limit) {
    out.push([{ text: `  … ${fileFindings.length - limit} more`, color: colors.faint }]);
  }
  out.push(blankLine());
  pushWrapped(out, "Enter filters Findings by this file.", width, colors.faint);
  return out;
}

function severityRankOf(severity: Severity): number {
  return severity === "error" ? 0 : severity === "warning" ? 1 : 2;
}
