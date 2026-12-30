import type { ThemeColors } from "@envpilot/config";
import { pluralize } from "../text";
import { blankLine, pushWrapped, sectionTitle } from "./primitives";
import type { Seg } from "./types";

export interface GenerateTargetInfo {
  target: string;
  keys: string[];
}

export function buildGenerateDetail(
  targets: GenerateTargetInfo[],
  width: number,
  colors: ThemeColors,
  mode: "preview" | "confirm",
): Seg[][] {
  const out: Seg[][] = [];
  for (const [index, { target, keys }] of targets.entries()) {
    if (index > 0) out.push(blankLine());
    out.push([{ text: target, color: colors.cyan }]);
    if (keys.length === 0) {
      out.push([
        { text: "No missing keys — the example file is up to date.", color: colors.green },
      ]);
      continue;
    }
    out.push(blankLine());
    out.push(
      sectionTitle(
        targets.length > 1 ? `Additions · ${target}` : "Additions",
        width,
        colors.border,
      ),
    );
    pushWrapped(
      out,
      `${pluralize(keys.length, "key")} will be appended with empty values:`,
      width,
      colors.dim,
    );
    for (const key of keys) {
      out.push([
        { text: "+ ", color: colors.green },
        { text: `${key}=`, color: colors.text },
      ]);
    }
  }
  out.push(blankLine());
  pushWrapped(
    out,
    "Existing lines are preserved and a backup is created before writing. Secret values are never copied.",
    width,
    colors.faint,
  );
  if (mode === "preview") {
    out.push(blankLine());
    pushWrapped(
      out,
      "Preview only. Run `envpilot generate --write` or choose Add missing keys to .env.example from the palette.",
      width,
      colors.dim,
    );
  }
  return out;
}
