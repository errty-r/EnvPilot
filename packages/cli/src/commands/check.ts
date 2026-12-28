import { resolve } from "node:path";
import type { Command } from "commander";
import { formatResult } from "../format";
import { exitCodeFor, parseFailOn, parseFormat, withAnalysis } from "../lib/analysis";
import { applyBaseline, filterResultToFiles, loadBaseline, writeBaseline } from "../lib/baseline";
import { changedFiles } from "../lib/changed";
import { fail, useColor } from "../lib/terminal";

interface CheckOptions {
  format: string;
  failOn: string;
  changedOnly: boolean;
  base: string;
  baseline?: string;
  updateBaseline: boolean;
  color?: boolean;
}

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
    .option("--changed-only", "only report findings in files changed since --base", false)
    .option("--base <ref>", "git ref used by --changed-only", "HEAD")
    .option("--baseline <file>", "suppress findings recorded in a baseline JSON file")
    .option("--update-baseline", "write current findings to --baseline and exit", false)
    .option("--no-color", "disable colored output")
    .action(async (path: string, options: CheckOptions) => {
      const format = parseFormat(options.format);
      const failOn = parseFailOn(options.failOn);
      const root = resolve(path);
      const result = await withAnalysis(root);
      if (options.updateBaseline) {
        if (!options.baseline) fail("--update-baseline requires --baseline <file>");
        const target = resolve(options.baseline);
        const count = writeBaseline(target, result);
        console.log(`Baseline updated: ${count} findings -> ${target}`);
        process.exit(0);
      }
      let report = result;
      if (options.changedOnly) {
        try {
          const files = new Set(changedFiles(root, options.base));
          report = filterResultToFiles(report, files);
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      }
      if (options.baseline) {
        try {
          report = applyBaseline(report, loadBaseline(resolve(options.baseline)));
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      }
      const output = formatResult(report, format, useColor(options.color));
      if (output.length > 0) console.log(output);
      process.exit(exitCodeFor(report, failOn));
    });
}
