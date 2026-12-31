#!/usr/bin/env bun
import { dirname, resolve } from "node:path";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { applyUiOverrides, loadAppConfig } from "@envpilot/config";
import { EngineClient } from "@envpilot/engine";
import { App } from "./app";
import { parseTuiArgs, TUI_USAGE } from "./lib/args";

function fail(message: string): never {
  console.error(`envpilot-tui: ${message}`);
  process.exit(2);
}

let args;
try {
  args = parseTuiArgs(process.argv.slice(2));
} catch (error) {
  console.error(
    `envpilot-tui: ${error instanceof Error ? error.message : String(error)}\n\n${TUI_USAGE}`,
  );
  process.exit(2);
}
if (args.help) {
  console.log(TUI_USAGE);
  process.exit(0);
}

const loaded = loadAppConfig({ path: args.config });
const ui = applyUiOverrides(loaded.config.ui, {
  theme: args.theme,
  background: args.background,
  border: args.border,
});
const projectConfig = args.projectConfig ? resolve(args.projectConfig) : undefined;
const root = args.workspace
  ? resolve(args.workspace)
  : projectConfig
    ? dirname(projectConfig)
    : resolve(args.root);
const analyzeOptions = {
  ...(projectConfig ? { configPath: projectConfig } : {}),
  ...(args.project ? { project: args.project } : {}),
};

let client: EngineClient;
try {
  client = new EngineClient();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

// The renderer never paints a background itself: the React root either fills the
// screen with the theme background or stays fully transparent, depending on settings.
const renderer = await createCliRenderer({
  exitOnCtrlC: false,
  clearOnShutdown: true,
  backgroundColor: "transparent",
});
const reactRoot = createRoot(renderer);

let quitting = false;
function quit(code = 0): void {
  if (quitting) return;
  quitting = true;
  try {
    renderer.destroy();
  } catch {
    // renderer may already be destroyed
  }
  try {
    client.close();
  } catch {
    // engine may already be gone
  }
  process.exit(code);
}

process.on("SIGINT", () => quit(130));
process.on("SIGTERM", () => quit(143));

reactRoot.render(
  <App
    root={root}
    options={analyzeOptions}
    client={client}
    initialUi={ui}
    configPath={loaded.path}
    warnings={loaded.warnings}
    onQuit={() => quit(0)}
  />,
);
