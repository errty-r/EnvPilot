import type { ThemeColors } from "@envpilot/config";
import type { RuleInfo } from "@envpilot/engine";
import { wrapText } from "../lib/text";
import type { BorderStyle, Fill } from "./types";

export function RuleHelpPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  width: number;
  rule: RuleInfo;
}) {
  const { colors: C, fill, border, height, rule } = props;
  const inner = Math.max(20, props.width - 6);
  const lines: Array<Array<{ text: string; color?: string }>> = [];
  lines.push([{ text: rule.title, color: C.cyan }]);
  lines.push([
    { text: `${rule.id}  ·  ${rule.category}  ·  default severity: `, color: C.dim },
    {
      text: rule.defaultSeverity,
      color:
        rule.defaultSeverity === "error"
          ? C.red
          : rule.defaultSeverity === "warning"
            ? C.yellow
            : C.cyan,
    },
  ]);
  lines.push([]);
  for (const line of wrapText(rule.description, inner)) lines.push([{ text: line, color: C.text }]);
  lines.push([]);
  lines.push([{ text: "How to fix", color: C.dim }]);
  for (const line of wrapText(rule.hint, inner)) lines.push([{ text: `↳ ${line}`, color: C.text }]);
  lines.push([]);
  lines.push([{ text: "Configuration", color: C.dim }]);
  lines.push([{ text: `ignore = ["${rule.id}"]`, color: C.green }]);
  lines.push([{ text: `ignore = ["${rule.id}:VARIABLE_NAME"]`, color: C.green }]);
  lines.push([{ text: `[severity]`, color: C.dim }]);
  lines.push([{ text: `${rule.id} = "${rule.defaultSeverity}"`, color: C.green }]);

  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title=" Rule help "
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={1}
      paddingRight={1}
    >
      <box height={1} />
      {lines.slice(0, Math.max(1, height - 5)).map((segments, li) => (
        <box key={li} height={1} paddingLeft={1} paddingRight={1}>
          <text wrapMode="none" truncate fg={C.text}>
            {segments.length === 0
              ? " "
              : segments.map((segment, si) => (
                  <span key={si} fg={segment.color ?? C.text}>
                    {segment.text}
                  </span>
                ))}
          </text>
        </box>
      ))}
      <box flexGrow={1} />
      <text wrapMode="none" truncate fg={C.faint}>
        Esc or ? — close · i ignores this rule from a finding
      </text>
    </box>
  );
}
