import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Command } from "commander";
import {
  DEFAULT_APP_CONFIG_TOML,
  createDefaultAppConfig,
  defaultConfigPath,
  loadAppConfig,
} from "@envpilot/config";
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

  configCmd.action(() => {
    configCmd.outputHelp();
  });
}
