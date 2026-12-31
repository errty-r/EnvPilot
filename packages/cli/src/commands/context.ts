import { resolve } from "node:path";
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
    .action(async (path: string, options: { json: boolean }) => {
      const root = resolve(path);
      let result;
      try {
        result = await analyzeOnce(root);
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
    });
}
