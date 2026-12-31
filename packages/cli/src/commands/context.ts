import { dirname, resolve } from "node:path";
import type { Command } from "commander";
import { analyzeOnce, EngineError } from "@envpilot/engine";
import { buildContext, renderContext } from "../lib/context";
import { fail } from "../lib/terminal";

export function registerContextCommand(program: Command): void {
  program
    .command("context")
    .description("print a compact project brief for coding agents")
    .argument("[path]", "project root", ".")
    .option("--json", "print the context brief as JSON", false)
    .option("--workspace <path>", "workspace root to analyze")
    .option("--project <name>", "only include findings for this workspace project")
    .option("--config <file>", "explicit project config file (TOML or JSON)")
    .action(
      async (
        path: string,
        options: { json: boolean; workspace?: string; project?: string; config?: string },
      ) => {
        const configPath = options.config ? resolve(options.config) : undefined;
        const workspace = options.workspace ? resolve(options.workspace) : undefined;
        const root = workspace ?? (configPath ? dirname(configPath) : resolve(path));
        let result;
        try {
          result = await analyzeOnce(root, {
            ...(configPath ? { configPath } : {}),
            ...(options.project ? { project: options.project } : {}),
          });
        } catch (error) {
          if (error instanceof EngineError) fail(error.message);
          fail(error instanceof Error ? error.message : String(error));
        }
        const brief = buildContext(result);
        if (options.json) {
          console.log(JSON.stringify(brief, null, 2));
        } else {
          process.stdout.write(renderContext(brief));
        }
        process.exit(0);
      },
    );
}
