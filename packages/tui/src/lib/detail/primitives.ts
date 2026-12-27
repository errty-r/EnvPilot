import type { Severity } from "@envpilot/engine";
import type { ThemeColors } from "@envpilot/config";
import { displayWidth, padEnd, wrapText } from "../text";
import type { Seg } from "./types";

export function severityColor(colors: ThemeColors, severity: Severity): string {
  return severity === "error" ? colors.red : severity === "warning" ? colors.yellow : colors.cyan;
}

export function severityIcon(severity: Severity): string {
  return severity === "error" ? "✖" : severity === "warning" ? "▲" : "●";
}

export function blankLine(): Seg[] {
  return [];
}

/** Wraps text to `width` and appends the resulting lines to `out`. */
export function pushWrapped(
  out: Seg[][],
  text: string,
  width: number,
  color?: string,
  prefix = "",
) {
  const lines = wrapText(text, Math.max(4, width - displayWidth(prefix)));
  lines.forEach((line, idx) => {
    out.push([
      {
        text: idx === 0 ? `${prefix}${line}` : `${" ".repeat(displayWidth(prefix))}${line}`,
        color,
      },
    ]);
  });
}

export function sectionTitle(label: string, width: number, color: string): Seg[] {
  const lead = `── ${label} `;
  const remaining = Math.max(0, Math.floor(width) - displayWidth(lead));
  return [{ text: `${lead}${"─".repeat(remaining)}`, color }];
}

export function field(
  label: string,
  value: string,
  valueColor: string,
  colors: ThemeColors,
): Seg[] {
  const labelWidth = 10;
  return [
    { text: padEnd(label, labelWidth), color: colors.dim },
    { text: value, color: valueColor },
  ];
}
