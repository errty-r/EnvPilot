import { resolve } from "node:path";
import type { Command } from "commander";
import { EngineError, ignoreRuleOnce, rulesOnce, type IgnoreResult } from "@envpilot/engine";
import { fail, paint, useColor } from "../lib/terminal";

function parseEntry(raw: string): { rule: string; variable?: string } {
  const trimmed = raw.trim();
  const separator = trimmed.indexOf(":");
  if (separator === -1) return { rule: trimmed };
  const rule = trimmed.slice(0, separator).trim();
  const variable = trimmed.slice(separator + 1).trim();
  return variable ? { rule, variable } : { rule };
}

export function registerIgnoreCommand(program: Command): void {
  program
    .command("ignore")
    .description("add a rule or rule:VARIABLE entry to the project ignore list")
    .argument("<entry>", "rule id, optionally with :VARIABLE (for example missing-ci:STRIPE_KEY)")
    .argument("[path]", "project root", ".")
    .option("--json", "print the result as JSON", false)
    .option("--no-color", "disable colored output")
    .action(async (entry: string, path: string, options: { json: boolean; color?: boolean }) => {
      const root = resolve(path);
      const { rule, variable } = parseEntry(entry);
      if (!rule) fail("rule id must not be empty");
      let result: IgnoreResult;
      try {
        const rules = await rulesOnce();
        if (!rules.some((candidate) => candidate.id === rule)) {
          fail(`unknown rule "${rule}". Run \`envpilot rules\` to list rules.`);
        }
        result = await ignoreRuleOnce(root, rule, variable);
      } catch (error) {
        if (error instanceof EngineError) fail(error.message);
        fail(error instanceof Error ? error.message : String(error));
      }
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        process.exit(0);
      }
      const color = useColor(options.color);
      const action = result.added ? "Added" : "Already ignored";
      console.log(
        `${paint(action, result.added ? "green" : "yellow", color)} ` +
          `${paint(result.entry, "bold", color)} in ${result.file}`,
      );
      process.exit(0);
    });
}
