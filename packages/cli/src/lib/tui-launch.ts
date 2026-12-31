import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BorderStyle } from "@envpilot/config";

export interface TuiLaunchOptions {
  theme?: string;
  background?: boolean;
  border?: BorderStyle;
  config?: string;
  workspace?: string;
  project?: string;
  projectConfig?: string;
}

export function resolveTuiLaunch(
  root: string,
  options: TuiLaunchOptions,
): { command: string; args: string[] } {
  const exe = process.platform === "win32" ? "envpilot-tui.exe" : "envpilot-tui";
  const extra: string[] = [root];
  if (options.theme) extra.push("--theme", options.theme);
  if (options.background === false) extra.push("--no-background");
  if (options.border) extra.push("--border", options.border);
  if (options.config) extra.push("--config", options.config);
  if (options.workspace) extra.push("--workspace", options.workspace);
  if (options.project) extra.push("--project", options.project);
  if (options.projectConfig) extra.push("--project-config", options.projectConfig);

  const override = process.env.ENVPILOT_TUI_BIN;
  if (override && existsSync(override)) {
    return { command: override, args: extra };
  }
  const sibling = join(dirname(process.execPath), exe);
  if (existsSync(sibling)) {
    return { command: sibling, args: extra };
  }
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const workspaceRoot = resolve(here, "..", "..", "..");
    const devEntry = join(workspaceRoot, "packages", "tui", "src", "index.tsx");
    if (existsSync(devEntry)) {
      return { command: process.execPath, args: ["run", devEntry, ...extra] };
    }
  } catch {
    // compiled binary: no source tree on disk
  }
  return { command: exe, args: extra };
}

export function launchTui(root: string, options: TuiLaunchOptions = {}): void {
  const { command, args } = resolveTuiLaunch(root, options);
  const child = spawn(command, args, { stdio: "inherit" });
  child.on("error", (error) => {
    console.error(
      `envpilot: cannot start the TUI (${error.message}). Build it with \`bun run build\` or set ENVPILOT_TUI_BIN.`,
    );
    process.exit(2);
  });
  child.on("exit", (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}
