import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThemeColors } from "@envpilot/config";
import type { Finding, Fix } from "@envpilot/engine";
import { truncate, wrapText } from "../text";
import {
  blankLine,
  field,
  pushWrapped,
  sectionTitle,
  severityColor,
  severityIcon,
} from "./primitives";
import type { Seg } from "./types";

function previewEdits(root: string, fix: Fix, width: number, colors: ThemeColors, out: Seg[][]) {
  let content = "";
  try {
    content = readFileSync(join(root, fix.file), "utf8");
  } catch {
    // The file vanished between analysis and render; skip the preview.
  }
  const usable = Math.max(6, width - 3);
  for (const edit of fix.edits) {
    const removed = content.slice(edit.start, edit.end);
    for (const line of removed.split("\n")) {
      if (line.length === 0) continue;
      wrapText(line, usable).forEach((part, i) => {
        out.push([{ text: `${i === 0 ? "- " : "  "}${part}`, color: colors.red }]);
      });
    }
    for (const line of edit.newText.split("\n")) {
      if (line.length === 0) continue;
      wrapText(line, usable).forEach((part, i) => {
        out.push([{ text: `${i === 0 ? "+ " : "  "}${part}`, color: colors.green }]);
      });
    }
  }
}

export function buildFindingDetail(
  finding: Finding,
  fix: Fix | undefined,
  root: string,
  width: number,
  dialogActive: boolean,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  const accent = severityColor(colors, finding.severity);
  out.push([
    { text: `${severityIcon(finding.severity)} `, color: accent },
    { text: finding.severity.toUpperCase(), color: accent },
    { text: `  ${finding.rule}`, color: colors.blue },
  ]);
  out.push(blankLine());
  pushWrapped(out, finding.message, width, colors.text);
  out.push(blankLine());
  out.push(sectionTitle("Context", width, colors.border));
  if (finding.variable) {
    out.push(field("Variable", finding.variable, colors.cyan, colors));
  }
  const location = finding.file
    ? `${finding.file}${finding.line !== undefined ? `:${finding.line}` : ""}${finding.column !== undefined ? `:${finding.column}` : ""}`
    : "project";
  out.push(field("Location", truncate(location, Math.max(8, width - 10)), colors.text, colors));
  if (finding.project) {
    out.push(field("Project", finding.project, colors.cyan, colors));
  }
  if (finding.configSource) {
    out.push(field("Config", finding.configSource, colors.dim, colors));
  }
  if (finding.source) {
    out.push(field("Source", finding.source, colors.dim, colors));
  }
  if (finding.confidence && finding.confidence !== "confirmed") {
    out.push(field("Confidence", finding.confidence, colors.yellow, colors));
  }
  if (finding.hint) {
    out.push(blankLine());
    pushWrapped(out, finding.hint, width, colors.dim, "↳ ");
  }
  if (fix) {
    out.push(blankLine());
    out.push(
      sectionTitle(
        `Fix · ${fix.safety}`,
        width,
        fix.safety === "safe" ? colors.green : colors.yellow,
      ),
    );
    pushWrapped(out, fix.title, width, colors.text);
    out.push(blankLine());
    previewEdits(root, fix, width, colors, out);
    if (dialogActive) {
      out.push(blankLine());
      out.push([{ text: "Apply this fix?", color: colors.yellow }]);
    }
  }
  return out;
}
