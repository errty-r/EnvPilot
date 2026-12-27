import type { BorderCharacters } from "@opentui/core";
import type { BorderStyle } from "./types";

/** Border characters for a shared single-line dashboard grid. */
export function gridBorderChars(
  style: BorderStyle,
  overrides: Partial<BorderCharacters> = {},
): BorderCharacters {
  const rounded = style === "rounded";
  return {
    topLeft: rounded ? "╭" : "┌",
    topRight: rounded ? "╮" : "┐",
    bottomLeft: rounded ? "╰" : "└",
    bottomRight: rounded ? "╯" : "┘",
    horizontal: "─",
    vertical: "│",
    topT: "┬",
    bottomT: "┴",
    leftT: "├",
    rightT: "┤",
    cross: "┼",
    ...overrides,
  };
}
