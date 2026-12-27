import type { ThemeColors } from "@envpilot/config";
import { displayWidth } from "../lib/text";
import type { Fill, KeyHint } from "./types";

export function FooterBar(props: {
  colors: ThemeColors;
  fill: Fill;
  width: number;
  brand: string;
  hints: KeyHint[];
  status: string;
}) {
  const { colors: C, fill, width, brand, hints, status } = props;
  const hintNodes = hints.map((hint, i) => (
    <span key={`${hint.key}:${i}`}>
      {i > 0 ? <span fg={C.faint}>{"  "}</span> : null}
      <span fg={C.cyan}>{hint.key}</span>
      <span fg={C.dim}> {hint.label}</span>
    </span>
  ));
  const hintWidth = hints.reduce(
    (sum, hint, index) =>
      sum + displayWidth(hint.key) + 1 + displayWidth(hint.label) + (index > 0 ? 2 : 0),
    0,
  );
  const brandWidth = displayWidth(brand);
  const statusWidth = status.length > 0 ? displayWidth(status) : 0;
  const sideWidth = Math.max(brandWidth, statusWidth);
  const innerWidth = Math.max(1, width - 2);
  // Equal side boxes put the hints at the exact screen center when there is room;
  // on narrow terminals fall back to natural brand/status widths so hints survive.
  const symmetric = sideWidth * 2 + hintWidth <= innerWidth;
  return (
    <box
      height={1}
      flexDirection="row"
      backgroundColor={fill(C.bar)}
      paddingLeft={1}
      paddingRight={1}
    >
      <box flexShrink={0} height={1} width={symmetric ? sideWidth : undefined}>
        <text wrapMode="none" fg={C.cyan}>
          {brand}
        </text>
      </box>
      <box flexDirection="row" flexGrow={1} flexShrink={1} height={1} justifyContent="center">
        <text wrapMode="none" truncate fg={C.dim}>
          {hintNodes}
        </text>
      </box>
      {status.length > 0 ? (
        <box
          flexShrink={0}
          height={1}
          width={symmetric ? sideWidth : undefined}
          justifyContent="flex-end"
        >
          <text wrapMode="none" fg={C.faint}>
            {status}
          </text>
        </box>
      ) : symmetric ? (
        <box flexShrink={0} height={1} width={sideWidth} />
      ) : null}
    </box>
  );
}
