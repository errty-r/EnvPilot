import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { fail } from "../lib/terminal";
import { PROJECT_CONFIG_TEMPLATE } from "../templates";

const HOOK_MARKER = "# envpilot pre-commit hook";

function installHook(root: string, force: boolean): void {
  const gitDir = join(root, ".git");
  if (!existsSync(gitDir) || !statSync(gitDir).isDirectory()) {
    fail(`not a git repository: ${root}`);
  }
  const hooksDir = join(gitDir, "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const hookPath = join(hooksDir, "pre-commit");
  if (existsSync(hookPath) && !force) {
    const current = readFileSync(hookPath, "utf8");
    if (!current.includes(HOOK_MARKER)) {
      fail(`${hookPath} already exists; rerun with --force to replace it`);
    }
  }
  writeFileSync(
    hookPath,
    `#!/bin/sh\n${HOOK_MARKER}\nexec envpilot check --changed-only --fail-on warning .\n`,
  );
  if (process.platform !== "win32") chmodSync(hookPath, 0o755);
  console.log(`Installed pre-commit hook: ${hookPath}`);
}

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("create a project configuration file (envpilot.toml)")
    .argument("[path]", "project root", ".")
    .option("--json", "create the legacy envpilot.json format instead", false)
    .option(
      "--hook",
      "also install a git pre-commit hook running `envpilot check --changed-only`",
      false,
    )
    .option("--force", "overwrite an existing foreign pre-commit hook with --hook", false)
    .action((path: string, options: { json: boolean; hook: boolean; force: boolean }) => {
      const root = resolve(path);
      if (options.json) {
        const target = join(root, "envpilot.json");
        if (existsSync(target)) {
          if (!options.hook) fail(`envpilot.json already exists: ${target}`);
          console.log(`Config already exists: ${target}`);
        } else {
          const template = {
            types: {},
            required: [],
            ignore: [],
            severity: {},
            exclude: [],
          };
          writeFileSync(target, `${JSON.stringify(template, null, 2)}\n`);
          console.log(`Created ${target}`);
        }
      } else {
        const target = join(root, "envpilot.toml");
        if (existsSync(target)) {
          if (!options.hook) fail(`envpilot.toml already exists: ${target}`);
          console.log(`Config already exists: ${target}`);
        } else if (existsSync(join(root, "envpilot.json"))) {
          if (!options.hook) {
            fail(
              `envpilot.json already exists in ${root}; envpilot.toml would take precedence over it`,
            );
          }
          console.log(`Config already exists: ${join(root, "envpilot.json")}`);
        } else {
          writeFileSync(target, PROJECT_CONFIG_TEMPLATE);
          console.log(`Created ${target}`);
        }
      }
      if (options.hook) installHook(root, options.force);
    });
}
