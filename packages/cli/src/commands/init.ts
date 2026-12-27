import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { fail } from "../lib/terminal";
import { PROJECT_CONFIG_TEMPLATE } from "../templates";

export function registerInitCommand(program: Command): void {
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
        fail(
          `envpilot.json already exists in ${root}; envpilot.toml would take precedence over it`,
        );
      }
      writeFileSync(target, PROJECT_CONFIG_TEMPLATE);
      console.log(`Created ${target}`);
    });
}
