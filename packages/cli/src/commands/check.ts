import { resolve } from "node:path";
import type { Command } from "commander";
import { formatResult } from "../format";
import { exitCodeFor, parseFailOn, parseFormat, withAnalysis } from "../lib/analysis";
import { useColor } from "../lib/terminal";

export function registerCheckCommand(program: Command): void {
  program
    .command("check")
    .description("analyze the project and print a report")
    .argument("[path]", "project root", ".")
    .option("-f, --format <format>", "output format: pretty, json, github, sarif", "pretty")
    .option(
      "--fail-on <level>",
      "lowest severity that fails the run: error, warning, info, never",
      "warning",
    )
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
}
