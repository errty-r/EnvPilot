#!/usr/bin/env bun
import { Command } from "commander";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_APP_CONFIG_TOML,
  createDefaultAppConfig,
  defaultConfigPath,
  isBorderStyle,
  isThemeId,
  loadAppConfig,
  themeChoices,
  type BorderStyle,
} from "@envpilot/config";
import {
  EngineError,
  analyzeOnce,
  applyFixesOnce,
  severityRank,
  type AnalysisResult,
  type Fix,
  type Severity,
} from "@envpilot/engine";
import { formatResult, type OutputFormat } from "./format";
import pkg from "../package.json";

const VERSION: string = pkg.version;

const RESET = "\u001b[0m";
const COLOR = {
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  cyan: "\u001b[36m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
};

function useColor(option: boolean | undefined): boolean {
  if (option === false) return false;
  if (process.env.NO_COLOR) return false;
  return Boolean(process.stdout.isTTY);
}

function paint(text: string, color: keyof typeof COLOR, enabled: boolean): string {
  return enabled ? `${COLOR[color]}${text}${RESET}` : text;
}

function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

function fail(message: string): never {
  console.error(`envpilot: ${message}`);
  process.exit(2);
}

async function withAnalysis(root: string): Promise<AnalysisResult> {
  try {
    return await analyzeOnce(root);
  } catch (error) {
    if (error instanceof EngineError) fail(error.message);
    fail(error instanceof Error ? error.message : String(error));
  }
}

function exitCodeFor(result: AnalysisResult, failOn: string): number {
  if (failOn === "never") return 0;
  const threshold = severityRank(failOn as Severity);
  return result.findings.some((f) => severityRank(f.severity) <= threshold) ? 1 : 0;
}

function parseFailOn(value: string): "error" | "warning" | "info" | "never" {
  if (value === "error" || value === "warning" || value === "info" || value === "never") return value;
  fail(`invalid --fail-on value "${value}" (expected error, warning, info or never)`);
}

function parseFormat(value: string): OutputFormat {
  if (value === "pretty" || value === "json" || value === "github" || value === "sarif") return value;
  fail(`invalid --format value "${value}" (expected pretty, json, github or sarif)`);
}

function printFixPreview(root: string, fixes: Fix[], color: boolean): void {
  for (const fix of fixes) {
    const safety = fix.safety === "safe" ? paint("safe", "green", color) : paint("review", "yellow", color);
    const location = fix.line !== undefined ? `${fix.file}:${fix.line}` : fix.file;
    console.log(
      `${paint("•", "cyan", color)} ${paint(fix.title, "bold", color)} ${paint(`[${safety}]`, "dim", color)} ${paint(location, "dim", color)}`,
    );
    let content = "";
    try {
      content = readFileSync(join(root, fix.file), "utf8");
    } catch {
      // The engine already validated the file; nothing to preview if it vanished.
    }
    for (const edit of fix.edits) {
      const removed = content ? content.slice(edit.start, edit.end) : "";
      for (const line of removed.split("\n")) {
        if (line.length > 0) console.log(`    ${paint(`- ${line}`, "red", color)}`);
      }
      for (const line of edit.newText.split("\n")) {
        if (line.length > 0) console.log(`    ${paint(`+ ${line}`, "green", color)}`);
      }
    }
  }
}

interface TuiLaunchOptions {
  theme?: string;
  background?: boolean;
  border?: BorderStyle;
  config?: string;
}

function resolveTuiLaunch(root: string, options: TuiLaunchOptions): { command: string; args: string[] } {
  const exe = process.platform === "win32" ? "envpilot-tui.exe" : "envpilot-tui";
  const extra: string[] = [root];
  if (options.theme) extra.push("--theme", options.theme);
  if (options.background === false) extra.push("--no-background");
  if (options.border) extra.push("--border", options.border);
  if (options.config) extra.push("--config", options.config);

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

function launchTui(root: string, options: TuiLaunchOptions = {}): void {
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

const PROJECT_CONFIG_TEMPLATE = `# EnvPilot project configuration. Every key is optional.
# UI preferences live in the user config: run \`envpilot config path\`.

# Variables that must be set in local env files.
required = []

# Suppress findings by rule ("unused-example") or rule and variable ("missing-ci:OPTIONAL").
ignore = []

# Paths excluded from code scanning, relative to the project root.
exclude = []

# Value types: "string", "int", "port", "url", "bool", "email", or an enum table:
# [types.NODE_ENV]
# enum = ["development", "test", "production"]
[types]
# PORT = "port"
# API_URL = "url"

# Severity overrides per rule: "error", "warning", "info".
[severity]
# "missing-ci" = "info"
`;

const program = new Command();

program
  .name("envpilot")
  .description("EnvPilot — project configuration linter for .env, CI and Docker Compose")
  .version(VERSION, "-v, --version", "print the version");

program
  .command("check")
  .description("analyze the project and print a report")
  .argument("[path]", "project root", ".")
  .option("-f, --format <format>", "output format: pretty, json, github, sarif", "pretty")
  .option("--fail-on <level>", "lowest severity that fails the run: error, warning, info, never", "warning")
  .option("--no-color", "disable colored output")
  .action(async (path: string, options: { format: string; failOn: string; color?: boolean }) => {
    const format = parseFormat(options.format);
    const failOn = parseFailOn(options.failOn);
    const root = resolve(path);
    const result = await withAnalysis(root);
    const output = formatResult(result, format, useColor(options.color));
    if (output.length > 0) {
      console.log(output);
    }
    process.exit(exitCodeFor(result, failOn));
  });

program
  .command("fix")
  .description("show or apply automatic fixes")
  .argument("[path]", "project root", ".")
  .option("--write", "apply the fixes (preview only by default)", false)
  .option("--safe", "only include fixes marked safe", false)
  .option("--json", "print the result as JSON", false)
  .option("--no-color", "disable colored output")
  .action(async (path: string, options: { write: boolean; safe: boolean; json: boolean; color?: boolean }) => {
    const root = resolve(path);
    const color = useColor(options.color);
    const result = await withAnalysis(root);
    const fixes = options.safe ? result.fixes.filter((fix) => fix.safety === "safe") : result.fixes;
    const noneMessage = options.safe ? "No safe automatic fixes available." : "No automatic fixes available.";

    if (!options.write) {
      if (options.json) {
        console.log(JSON.stringify(fixes, null, 2));
        process.exit(0);
      }
      if (fixes.length === 0) {
        console.log(noneMessage);
        process.exit(0);
      }
      printFixPreview(root, fixes, color);
      console.log("");
      console.log(
        paint(
          `${count(fixes.length, "fix", "fixes")} available. Run \`envpilot fix --write${options.safe ? " --safe" : ""}\` to apply them (a backup is created before writing).`,
          "dim",
          color,
        ),
      );
      process.exit(0);
    }

    if (fixes.length === 0) {
      if (options.json) {
        console.log(JSON.stringify({ outcome: { applied: 0, files: [], errors: [] }, result }, null, 2));
      } else {
        console.log(noneMessage);
      }
      process.exit(exitCodeFor(result, "warning"));
    }

    let applied;
    try {
      applied = await applyFixesOnce(root, fixes.map((f) => f.id), true);
    } catch (error) {
      if (error instanceof EngineError) fail(error.message);
      fail(error instanceof Error ? error.message : String(error));
    }

    if (options.json) {
      console.log(JSON.stringify(applied, null, 2));
    } else {
      const { outcome } = applied;
      console.log(
        `${paint("✔", "green", color)} Applied ${count(outcome.applied, "fix", "fixes")} (${outcome.files.join(", ") || "—"})`,
      );
      if (outcome.backupDir) {
        console.log(paint(`Backup: ${outcome.backupDir}`, "dim", color));
      }
      for (const error of outcome.errors) {
        console.error(paint(`! ${error}`, "red", color));
      }
      const remaining = applied.result.findings;
      const errors = remaining.filter((f) => f.severity === "error").length;
      const warnings = remaining.filter((f) => f.severity === "warning").length;
      if (remaining.length > 0) {
        console.log(
          paint(
            `Remaining findings: ${count(errors, "error")}, ${count(warnings, "warning")}. Run \`envpilot check\` to review them.`,
            "dim",
            color,
          ),
        );
      } else {
        console.log(paint("No findings remaining.", "green", color));
      }
    }

    if (applied.outcome.errors.length > 0) process.exit(2);
    process.exit(exitCodeFor(applied.result, "warning"));
  });

program
  .command("init")
  .description("create a project configuration file (envpilot.toml)")
  .argument("[path]", "project root", ".")
  .option("--json", "create the legacy envpilot.json format instead", false)
  .action((path: string, options: { json: boolean }) => {
    const root = resolve(path);
    if (options.json) {
      const target = join(root, "envpilot.json");
      if (existsSync(target)) {
        fail(`envpilot.json already exists: ${target}`);
      }
      const template = {
        types: {},
        required: [],
        ignore: [],
        severity: {},
        exclude: [],
      };
      writeFileSync(target, `${JSON.stringify(template, null, 2)}\n`);
      console.log(`Created ${target}`);
      return;
    }
    const target = join(root, "envpilot.toml");
    if (existsSync(target)) {
      fail(`envpilot.toml already exists: ${target}`);
    }
    if (existsSync(join(root, "envpilot.json"))) {
      fail(`envpilot.json already exists in ${root}; envpilot.toml would take precedence over it`);
    }
    writeFileSync(target, PROJECT_CONFIG_TEMPLATE);
    console.log(`Created ${target}`);
  });

program
  .command("tui")
  .description("open the terminal interface")
  .argument("[path]", "project root", ".")
  .option("--theme <name>", "override the configured theme (see `envpilot themes`)")
  .option("--no-background", "do not paint backgrounds (transparent terminal)")
  .option("--border <style>", 'panel borders: "rounded" or "straight"')
  .option("--config <path>", "use a specific user config file")
  .action((path: string, options: { theme?: string; background?: boolean; border?: string; config?: string }) => {
    if (options.theme && !isThemeId(options.theme)) {
      fail(`unknown theme "${options.theme}". Run \`envpilot themes\` to list available themes.`);
    }
    if (options.border !== undefined && !isBorderStyle(options.border)) {
      fail(`unknown border style "${options.border}" (expected "rounded" or "straight").`);
    }
    launchTui(resolve(path), {
      theme: options.theme,
      // Commander sets `background` to true by default for a `--no-` option;
      // only forward it when the user explicitly disabled it.
      background: options.background === false ? false : undefined,
      border: options.border,
      config: options.config,
    });
  });

const configCmd = program
  .command("config")
  .description("inspect or create the user configuration (~/.config/envpilot/config.toml)");

configCmd
  .command("path")
  .description("print the user config file path")
  .action(() => {
    console.log(defaultConfigPath());
  });

configCmd
  .command("init")
  .description("create the default user config file")
  .option("--force", "overwrite an existing file", false)
  .action((options: { force: boolean }) => {
    const path = defaultConfigPath();
    if (existsSync(path) && !options.force) {
      fail(`config already exists: ${path} (use --force to overwrite)`);
    }
    if (options.force) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, DEFAULT_APP_CONFIG_TOML);
      console.log(`Wrote ${path}`);
      return;
    }
    const result = createDefaultAppConfig(path);
    console.log(result.created ? `Created ${result.path}` : `Config already exists: ${result.path}`);
  });

configCmd
  .command("show")
  .description("show the effective user configuration")
  .action(() => {
    const loaded = loadAppConfig();
    console.log(`Config: ${loaded.path}${loaded.exists ? "" : " (not found, using defaults)"}`);
    console.log(`Theme: ${loaded.config.ui.theme}`);
    console.log(`Background: ${loaded.config.ui.background ? "on" : "off (transparent)"}`);
    console.log(`Border: ${loaded.config.ui.border}`);
    for (const warning of loaded.warnings) {
      console.log(`Warning: ${warning}`);
    }
  });

configCmd.action(() => {
  configCmd.outputHelp();
});

program
  .command("themes")
  .description("list available UI themes")
  .option("--json", "print as JSON", false)
  .action((options: { json: boolean }) => {
    const configured = loadAppConfig().config.ui.theme;
    const choices = themeChoices().map((choice) => ({ ...choice, configured: choice.id === configured }));
    if (options.json) {
      console.log(JSON.stringify(choices, null, 2));
      return;
    }
    for (const choice of choices) {
      const marker = choice.configured ? "*" : " ";
      const id = choice.id.padEnd(20);
      const name = (choice.isSystem ? "System (follows the terminal light/dark mode)" : choice.name).padEnd(48);
      const mode = choice.isSystem ? "" : (choice.mode ?? "");
      console.log(`${marker} ${id} ${name} ${mode}`.trimEnd());
    }
    console.log("");
    console.log("* current setting. Pick one with `envpilot tui --theme <name>` or [ui].theme in the config file.");
  });

program.action(() => {
  if (process.stdout.isTTY && !process.env.CI) {
    launchTui(resolve("."));
  } else {
    program.outputHelp();
  }
});

await program.parseAsync(process.argv);
