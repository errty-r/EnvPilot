#!/usr/bin/env bun
import { Command } from "commander";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
    console.log(`${paint("•", "cyan", color)} ${paint(fix.title, "bold", color)} ${paint(`[${safety}]`, "dim", color)} ${paint(location, "dim", color)}`);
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

function resolveTuiLaunch(root: string): { command: string; args: string[] } {
  const exe = process.platform === "win32" ? "envpilot-tui.exe" : "envpilot-tui";
  const override = process.env.ENVPILOT_TUI_BIN;
  if (override && existsSync(override)) {
    return { command: override, args: [root] };
  }
  const sibling = join(dirname(process.execPath), exe);
  if (existsSync(sibling)) {
    return { command: sibling, args: [root] };
  }
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const workspaceRoot = resolve(here, "..", "..", "..");
    const devEntry = join(workspaceRoot, "packages", "tui", "src", "index.tsx");
    if (existsSync(devEntry)) {
      return { command: process.execPath, args: ["run", devEntry, root] };
    }
  } catch {
    // compiled binary: no source tree on disk
  }
  return { command: exe, args: [root] };
}

function launchTui(root: string): void {
  const { command, args } = resolveTuiLaunch(root);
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

const program = new Command();

program
  .name("envpilot")
  .description("EnvPilot — контроль конфигурации проектов: .env, CI и Docker Compose")
  .version(VERSION, "-v, --version", "показать версию");

program
  .command("check")
  .description("проанализировать проект и вывести отчёт")
  .argument("[path]", "корень проекта", ".")
  .option("-f, --format <format>", "формат вывода: pretty, json, github, sarif", "pretty")
  .option("--fail-on <level>", "минимальная важность для ненулевого кода выхода: error, warning, info, never", "warning")
  .option("--no-color", "отключить цвета")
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
  .description("показать или применить автоматические исправления")
  .argument("[path]", "корень проекта", ".")
  .option("--write", "применить исправления (по умолчанию только показать)", false)
  .option("--json", "вывести результат в JSON", false)
  .option("--no-color", "отключить цвета")
  .action(async (path: string, options: { write: boolean; json: boolean; color?: boolean }) => {
    const root = resolve(path);
    const color = useColor(options.color);
    const result = await withAnalysis(root);

    if (!options.write) {
      if (options.json) {
        console.log(JSON.stringify(result.fixes, null, 2));
        process.exit(0);
      }
      if (result.fixes.length === 0) {
        console.log("Автоматических исправлений нет.");
        process.exit(0);
      }
      printFixPreview(root, result.fixes, color);
      console.log("");
      console.log(
        paint(
          `Найдено исправлений: ${result.fixes.length}. Запустите \`envpilot fix --write\`, чтобы применить их (перед записью будет создана резервная копия).`,
          "dim",
          color,
        ),
      );
      process.exit(0);
    }

    if (result.fixes.length === 0) {
      if (options.json) console.log(JSON.stringify({ outcome: { applied: 0, files: [], errors: [] }, result }, null, 2));
      else console.log("Автоматических исправлений нет.");
      process.exit(exitCodeFor(result, "warning"));
    }

    let applied;
    try {
      applied = await applyFixesOnce(root, result.fixes.map((f) => f.id), true);
    } catch (error) {
      if (error instanceof EngineError) fail(error.message);
      fail(error instanceof Error ? error.message : String(error));
    }

    if (options.json) {
      console.log(JSON.stringify(applied, null, 2));
    } else {
      const { outcome } = applied;
      console.log(
        `${paint("✔", "green", color)} Применено исправлений: ${outcome.applied} (${outcome.files.join(", ") || "—"})`,
      );
      if (outcome.backupDir) {
        console.log(paint(`Резервная копия: ${outcome.backupDir}`, "dim", color));
      }
      for (const error of outcome.errors) {
        console.error(paint(`! ${error}`, "red", color));
      }
      const remaining = applied.result.findings;
      const errors = remaining.filter((f) => f.severity === "error").length;
      const warnings = remaining.filter((f) => f.severity === "warning").length;
      if (remaining.length > 0) {
        console.log(paint(`Осталось замечаний: ${errors} ошибок, ${warnings} предупреждений. Запустите \`envpilot check\`, чтобы увидеть их.`, "dim", color));
      } else {
        console.log(paint("Замечаний не осталось.", "green", color));
      }
    }

    if (applied.outcome.errors.length > 0) process.exit(2);
    process.exit(exitCodeFor(applied.result, "warning"));
  });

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
  .description("открыть терминальный интерфейс")
  .argument("[path]", "корень проекта", ".")
  .action((path: string) => {
    launchTui(resolve(path));
  });

program.action(() => {
  if (process.stdout.isTTY && !process.env.CI) {
    launchTui(resolve("."));
  } else {
    program.outputHelp();
  }
});

await program.parseAsync(process.argv);
