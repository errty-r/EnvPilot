#!/usr/bin/env bun
import { resolve } from "node:path";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { EngineClient } from "@envpilot/engine";
import { App } from "./app";

const root = resolve(process.argv[2] ?? ".");
const client = new EngineClient();
const renderer = await createCliRenderer({ exitOnCtrlC: false, clearOnShutdown: true });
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

reactRoot.render(<App root={root} client={client} onQuit={() => quit(0)} />);
