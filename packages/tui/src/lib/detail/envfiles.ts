import type { ThemeColors } from "@envpilot/config";
import type { EnvDiffResult } from "@envpilot/engine";
import { truncate } from "../text";
import { blankLine, pushWrapped, sectionTitle } from "./primitives";
import type { Seg } from "./types";

export function buildDiffDetail(
  result: EnvDiffResult,
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([
    { text: result.left, color: colors.cyan },
    { text: "  ↔  ", color: colors.dim },
    { text: result.right, color: colors.cyan },
  ]);
  out.push(blankLine());
  for (const error of result.leftErrors) {
    out.push([{ text: `warning: ${result.left}: ${error}`, color: colors.yellow }]);
  }
  for (const error of result.rightErrors) {
    out.push([{ text: `warning: ${result.right}: ${error}`, color: colors.yellow }]);
  }
  if (
    result.entries.length === 0 &&
    result.leftErrors.length === 0 &&
    result.rightErrors.length === 0
  ) {
    out.push([{ text: "No differences.", color: colors.green }]);
    return out;
  }
  out.push(sectionTitle(`Differences (${result.entries.length})`, width, colors.border));
  const usable = Math.max(12, width - 4);
  for (const entry of result.entries) {
    const icon = entry.status === "onlyLeft" ? "-" : entry.status === "onlyRight" ? "+" : "~";
    const color =
      entry.status === "onlyLeft"
        ? colors.red
        : entry.status === "onlyRight"
          ? colors.green
          : colors.yellow;
    let detail: string;
    if (entry.status === "onlyLeft") detail = `only in left: ${entry.leftValue ?? ""}`;
    else if (entry.status === "onlyRight") detail = `only in right: ${entry.rightValue ?? ""}`;
    else detail = `${entry.leftValue ?? ""} -> ${entry.rightValue ?? ""}`;
    out.push([
      { text: `${icon} `, color },
      { text: `${entry.key} `, color: colors.text },
      {
        text: truncate(
          `${detail}${entry.masked ? " (masked)" : ""}`,
          Math.max(8, usable - entry.key.length - 3),
        ),
        color: colors.dim,
      },
    ]);
  }
  return out;
}

export function buildSyncDetail(
  source: string,
  target: string,
  keys: string[],
  width: number,
  colors: ThemeColors,
  mode: "preview" | "confirm",
): Seg[][] {
  const out: Seg[][] = [];
  out.push([
    { text: source, color: colors.cyan },
    { text: "  ->  ", color: colors.dim },
    { text: target, color: colors.cyan },
  ]);
  out.push(blankLine());
  if (keys.length === 0) {
    out.push([{ text: "Already in sync.", color: colors.green }]);
    return out;
  }
  out.push(sectionTitle(`Missing keys (${keys.length})`, width, colors.border));
  pushWrapped(
    out,
    "These keys will be appended with empty values (existing lines are preserved):",
    width,
    colors.dim,
  );
  for (const key of keys) {
    out.push([
      { text: "+ ", color: colors.green },
      { text: `${key}=`, color: colors.text },
    ]);
  }
  out.push(blankLine());
  pushWrapped(
    out,
    "A backup is created before writing. Values are never copied from other files.",
    width,
    colors.faint,
  );
  if (mode === "preview") {
    out.push(blankLine());
    pushWrapped(
      out,
      "Preview only. Choose Sync missing keys to .env.local from the palette to apply.",
      width,
      colors.dim,
    );
  }
  return out;
}
