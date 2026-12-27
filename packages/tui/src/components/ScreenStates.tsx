import type { ThemeColors } from "@envpilot/config";
import { truncate, wrapText } from "../lib/text";
import type { Fill } from "./types";

export function TooSmallScreen({
  colors: C,
  fill,
  width,
  height,
  minWidth,
  minHeight,
}: {
  colors: ThemeColors;
  fill: Fill;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
}) {
  return (
    <box
      flexDirection="column"
      width={width}
      height={height}
      backgroundColor={fill(C.bg)}
      alignItems="center"
      justifyContent="center"
    >
      <text fg={C.cyan}>◆ EnvPilot</text>
      <text> </text>
      <text fg={C.yellow}>Terminal too small</text>
      <text fg={C.text}>
        EnvPilot needs at least {minWidth} × {minHeight} cells
      </text>
      <text fg={C.dim}>
        (current {width} × {height})
      </text>
      <text> </text>
      <text fg={C.dim}>
        <span fg={C.cyan}>q</span> quit
      </text>
    </box>
  );
}

export function EngineErrorScreen({
  colors: C,
  fill,
  width,
  height,
  error,
}: {
  colors: ThemeColors;
  fill: Fill;
  width: number;
  height: number;
  error: string;
}) {
  const errorLines = wrapText(error, Math.max(20, Math.min(width - 12, 76)));
  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      <box height={1} backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
        <text fg={C.cyan}>◆ EnvPilot</text>
      </box>
      <box
        flexGrow={1}
        flexDirection="column"
        alignItems="center"
        justifyContent="center"
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={C.red}>✖ Could not start the analysis engine</text>
        <text> </text>
        {errorLines.map((line, index) => (
          <text key={index} wrapMode="none" fg={C.dim}>
            {line}
          </text>
        ))}
        <text> </text>
        <text fg={C.dim}>
          <span fg={C.cyan}>r</span> retry{"   "}
          <span fg={C.cyan}>q</span> quit
        </text>
      </box>
    </box>
  );
}

export function LoadingScreen({
  colors: C,
  fill,
  width,
  height,
  root,
}: {
  colors: ThemeColors;
  fill: Fill;
  width: number;
  height: number;
  root: string;
}) {
  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      <box height={1} backgroundColor={fill(C.bar)} paddingLeft={1} paddingRight={1}>
        <text fg={C.cyan}>◆ EnvPilot</text>
      </box>
      <box
        flexGrow={1}
        flexDirection="column"
        alignItems="center"
        justifyContent="center"
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={C.cyan}>◆</text>
        <text fg={C.text}>Analyzing project…</text>
        <text fg={C.dim}>{truncate(root, Math.max(10, width - 6))}</text>
      </box>
    </box>
  );
}
