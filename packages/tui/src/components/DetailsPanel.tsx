import type { ThemeColors } from "@envpilot/config";
import type { BorderStyle, Fill } from "./types";

export function DetailsPanel(props: {
  colors: ThemeColors;
  fill: Fill;
  border: BorderStyle;
  height: number;
  title: string;
  lines: Array<Array<{ text: string; color?: string }>>;
}) {
  const { colors: C, fill, border, height, title, lines } = props;
  const rows = Math.max(1, height - 2);
  const hasOverflow = lines.length > rows;
  const visible = hasOverflow ? lines.slice(0, Math.max(0, rows - 1)) : lines;
  return (
    <box
      flexGrow={1}
      height={height}
      flexDirection="column"
      border
      borderStyle={border}
      borderColor={C.borderFocus}
      title={` ${title} `}
      titleColor={C.dim}
      backgroundColor={fill(C.panel)}
      paddingLeft={1}
      paddingRight={1}
    >
      {visible.map((segments, index) => (
        <box key={index} height={1}>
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
      {hasOverflow ? (
        <box height={1}>
          <text wrapMode="none" truncate fg={C.faint}>
            … {lines.length - visible.length} more lines · Esc to close
          </text>
        </box>
      ) : null}
    </box>
  );
}
