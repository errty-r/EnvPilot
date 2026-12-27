import type { ThemeColors } from "@envpilot/config";
import type { RuleInfo } from "@envpilot/engine";
import { blankLine, pushWrapped, sectionTitle, severityColor } from "./primitives";
import type { Seg } from "./types";

export function buildRuleHelpDetail(info: RuleInfo, width: number, colors: ThemeColors): Seg[][] {
  const out: Seg[][] = [];
  out.push([{ text: info.title, color: colors.cyan }]);
  out.push([
    { text: info.id, color: colors.blue },
    { text: ` · ${info.category} · default severity: `, color: colors.dim },
    { text: info.defaultSeverity, color: severityColor(colors, info.defaultSeverity) },
  ]);
  out.push(blankLine());
  pushWrapped(out, info.description, width, colors.text);
  out.push(blankLine());
  out.push(sectionTitle("How to fix", width, colors.border));
  pushWrapped(out, info.hint, width, colors.dim, "↳ ");
  out.push(blankLine());
  out.push(sectionTitle("Configuration", width, colors.border));
  pushWrapped(out, `ignore = ["${info.id}"]`, width, colors.green);
  pushWrapped(out, `ignore = ["${info.id}:VARIABLE_NAME"]`, width, colors.green);
  pushWrapped(out, `[severity]`, width, colors.dim);
  pushWrapped(out, `${info.id} = "${info.defaultSeverity}"`, width, colors.green);
  out.push(blankLine());
  pushWrapped(
    out,
    "Rule help is available from the command palette. Press Esc to close.",
    width,
    colors.faint,
  );
  return out;
}
