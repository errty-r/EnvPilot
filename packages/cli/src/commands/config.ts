import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Command } from "commander";
import {
  DEFAULT_APP_CONFIG_TOML,
  createDefaultAppConfig,
  defaultConfigPath,
  loadAppConfig,
} from "@envpilot/config";
import { withAnalysis } from "../lib/analysis";
import { projectConfigSchemaText } from "../lib/config-schema";
import { fail } from "../lib/terminal";

export function registerConfigCommand(program: Command): void {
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
      console.log(
        result.created ? `Created ${result.path}` : `Config already exists: ${result.path}`,
      );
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

  configCmd
    .command("validate")
    .description("validate the project's envpilot.toml configuration")
    .argument("[path]", "project root", ".")
    .option("--json", "print configuration findings as JSON", false)
    .action(async (path: string, options: { json: boolean }) => {
      const root = resolve(path);
      const result = await withAnalysis(root);
      const findings = result.findings.filter((finding) => finding.rule === "config-error");
      if (options.json) {
        console.log(JSON.stringify({ ok: findings.length === 0, findings }, null, 2));
        process.exit(findings.length === 0 ? 0 : 1);
      }
      if (findings.length === 0) {
        console.log("Configuration is valid.");
        process.exit(0);
      }
      for (const finding of findings) {
        const location = finding.file ?? "envpilot.toml";
        console.log(`${location}: ${finding.message}`);
      }
      process.exit(1);
    });

  configCmd
    .command("schema")
    .description("print the JSON Schema for envpilot.toml project configuration")
    .action(() => {
      process.stdout.write(projectConfigSchemaText());
    });

  configCmd.action(() => {
    configCmd.outputHelp();
  });
}
