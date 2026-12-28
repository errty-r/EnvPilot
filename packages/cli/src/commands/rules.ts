import type { Command } from "commander";
import { EngineError, rulesOnce, type RuleInfo } from "@envpilot/engine";
import { fail, paint, useColor } from "../lib/terminal";

export function registerRulesCommand(program: Command): void {
  program
    .command("rules")
    .description("list analysis rules")
    .option("--category <category>", "only show rules in this category")
    .option("--json", "print the rule catalog as JSON", false)
    .option("--no-color", "disable colored output")
    .action(async (options: { category?: string; json: boolean; color?: boolean }) => {
      let rules: RuleInfo[];
      try {
        rules = await rulesOnce();
      } catch (error) {
        if (error instanceof EngineError) fail(error.message);
        fail(error instanceof Error ? error.message : String(error));
      }
      if (options.category) {
        rules = rules.filter((rule) => rule.category === options.category);
      }
      if (options.json) {
        console.log(JSON.stringify(rules, null, 2));
        process.exit(0);
      }
      const color = useColor(options.color);
      if (rules.length === 0) {
        console.log("No rules matched.");
        process.exit(0);
      }
      for (const rule of rules) {
        console.log(
          `${paint(rule.defaultSeverity.padEnd(7), rule.defaultSeverity === "error" ? "red" : rule.defaultSeverity === "warning" ? "yellow" : "cyan", color)} ${rule.id.padEnd(22)} ${paint(rule.category.padEnd(9), "dim", color)} ${rule.title}`,
        );
      }
      process.exit(0);
    });
}
