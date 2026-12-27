import type { ThemeColors } from "@envpilot/config";
import type { RuleInfo } from "@envpilot/engine";
import type { RuleItem } from "../views";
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

export function buildRuleDetail(
  item: RuleItem,
  info: RuleInfo | undefined,
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  out.push([
    { text: `${severityIcon(item.severity)} `, color: severityColor(colors, item.severity) },
    { text: item.severity.toUpperCase(), color: severityColor(colors, item.severity) },
    { text: `  ${item.id}`, color: colors.blue },
  ]);
  out.push(blankLine());
  out.push([{ text: info?.title ?? item.title, color: colors.text }]);
  out.push(field("Category", info?.category ?? item.category, colors.dim, colors));
  out.push([
    { text: padEnd("Occurs", 10), color: colors.dim },
    {
      text: item.count > 0 ? `${item.count}` : "not detected",
      color: item.count > 0 ? colors.yellow : colors.faint,
    },
  ]);
  if (info?.description) {
    out.push(blankLine());
    pushWrapped(out, info.description, width, colors.text);
  }
  if (info?.hint) {
    out.push(blankLine());
    pushWrapped(out, info.hint, width, colors.dim, "↳ ");
  }
  out.push(blankLine());
  out.push(sectionTitle("Configuration", width, colors.border));
  pushWrapped(out, `ignore = ["${item.id}"]`, width, colors.green);
  pushWrapped(out, `ignore = ["${item.id}:VARIABLE"]`, width, colors.green);
  out.push(blankLine());
  pushWrapped(
    out,
    "Enter filters Findings by this rule · i ignores it · ? opens full help.",
    width,
    colors.faint,
  );
  return out;
}
