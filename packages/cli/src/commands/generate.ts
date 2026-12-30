import { resolve } from "node:path";
import type { Command } from "commander";
import { EngineError, generateExampleOnce, type GenerateApplyResult } from "@envpilot/engine";
import { count, fail, paint, useColor } from "../lib/terminal";

export function registerGenerateCommand(program: Command): void {
  program
    .command("generate")
    .description("preview or add missing keys to .env.example (values are left empty)")
    .argument("[path]", "project root", ".")
    .option("--write", "append the missing keys to the example file", false)
    .option("--json", "print the result as JSON", false)
    .option("--no-color", "disable colored output")
    .action(async (path: string, options: { write: boolean; json: boolean; color?: boolean }) => {
      const root = resolve(path);
      let response: GenerateApplyResult;
      try {
        response = await generateExampleOnce(root, options.write);
      } catch (error) {
        if (error instanceof EngineError) fail(error.message);
        fail(error instanceof Error ? error.message : String(error));
      }
      if (options.json) {
        console.log(JSON.stringify(response, null, 2));
        process.exit(0);
      }
      const color = useColor(options.color);
      const { generation } = response;
      console.log(`${paint("Generate:", "bold", color)} ${generation.target}`);
      if (generation.keys.length === 0) {
        console.log(paint(`No missing keys in ${generation.target}.`, "green", color));
        process.exit(0);
      }
      if (!generation.written) {
        console.log(`${count(generation.keys.length, "key")} missing from ${generation.target}:`);
        for (const key of generation.keys) {
          console.log(`  ${paint("+", "green", color)} ${key}=`);
        }
        console.log(
          paint(
            "Preview only. Re-run with --write to append them (a backup is created before writing).",
            "dim",
            color,
          ),
        );
        process.exit(0);
      }
      console.log(
        paint(
          `Added ${count(generation.keys.length, "key")} to ${generation.target}: ${generation.keys.join(", ")}`,
          "green",
          color,
        ),
      );
      if (generation.backupDir) {
        console.log(paint(`Backup: ${generation.backupDir}`, "dim", color));
      }
      process.exit(0);
    });
}
