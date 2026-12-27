import type { BorderStyle as UiBorderStyle } from "@envpilot/config";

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

export interface PaletteItem {
  id: string;
  label: string;
  keys?: string;
}
