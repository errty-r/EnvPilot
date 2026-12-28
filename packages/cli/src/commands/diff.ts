import { resolve } from "node:path";
import type { Command } from "commander";
import { EngineError, diffEnvOnce, type EnvDiffResult } from "@envpilot/engine";
import { fail, paint, useColor } from "../lib/terminal";

export function registerDiffCommand(program: Command): void {
  program
    .command("diff")
    .description("compare two dotenv files (secret values are masked)")
    .argument("<left>", "left dotenv file")
    .argument("<right>", "right dotenv file")
    .option("--json", "print the comparison as JSON", false)
    .option("--no-color", "disable colored output")
    .action(async (left: string, right: string, options: { json: boolean; color?: boolean }) => {
      let result: EnvDiffResult;
      try {
        result = await diffEnvOnce(resolve(left), resolve(right));
      } catch (error) {
        if (error instanceof EngineError) fail(error.message);
        fail(error instanceof Error ? error.message : String(error));
      }
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.entries.length > 0 ? 1 : 0);
      }
      const color = useColor(options.color);
      for (const error of result.leftErrors) {
        console.error(paint(`warning: ${left}: ${error}`, "yellow", color));
      }
      for (const error of result.rightErrors) {
        console.error(paint(`warning: ${right}: ${error}`, "yellow", color));
      }
      console.log(`${paint("Env diff:", "bold", color)} ${left} -> ${right}`);
      if (result.entries.length === 0) {
        console.log(paint("No differences.", "green", color));
        process.exit(0);
      }
      for (const entry of result.entries) {
        if (entry.status === "onlyLeft") {
          console.log(
            `${paint("-", "red", color)} ${paint(entry.key, "bold", color)} ${paint(`only in ${left}${entry.leftLine ? ` (line ${entry.leftLine})` : ""}: ${entry.leftValue ?? ""}`, "dim", color)}`,
          );
        } else if (entry.status === "onlyRight") {
          console.log(
            `${paint("+", "green", color)} ${paint(entry.key, "bold", color)} ${paint(`only in ${right}${entry.rightLine ? ` (line ${entry.rightLine})` : ""}: ${entry.rightValue ?? ""}`, "dim", color)}`,
          );
        } else {
          console.log(
            `${paint("~", "yellow", color)} ${paint(entry.key, "bold", color)} ${entry.leftValue ?? ""} -> ${entry.rightValue ?? ""}${entry.masked ? paint(" (masked)", "dim", color) : ""}`,
          );
        }
      }
      process.exit(1);
    });
}
