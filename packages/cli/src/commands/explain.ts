import type { Command } from "commander";
import { EngineError, rulesOnce, type RuleInfo } from "@envpilot/engine";
import { fail, paint, useColor } from "../lib/terminal";

export function registerExplainCommand(program: Command): void {
  program
    .command("explain")
    .description("show documentation for an analysis rule")
    .argument("<rule>", "rule id (see `envpilot rules`)")
    .option("--json", "print the rule as JSON", false)
    .option("--no-color", "disable colored output")
    .action(async (ruleId: string, options: { json: boolean; color?: boolean }) => {
      let rules: RuleInfo[];
      try {
        rules = await rulesOnce();
      } catch (error) {
        if (error instanceof EngineError) fail(error.message);
        fail(error instanceof Error ? error.message : String(error));
      }
      const rule = rules.find((candidate) => candidate.id === ruleId);
      if (!rule) fail(`unknown rule "${ruleId}". Run \`envpilot rules\` to list rules.`);
      if (options.json) {
        console.log(JSON.stringify(rule, null, 2));
        process.exit(0);
      }
      const color = useColor(options.color);
      console.log(`${paint(rule.title, "bold", color)} ${paint(`(${rule.id})`, "dim", color)}`);
      console.log(`Category: ${rule.category}`);
      console.log(
        `Default severity: ${paint(rule.defaultSeverity, rule.defaultSeverity === "error" ? "red" : rule.defaultSeverity === "warning" ? "yellow" : "cyan", color)}`,
      );
      console.log("");
      console.log(rule.description);
      console.log("");
      console.log(paint("How to fix:", "bold", color));
      console.log(rule.hint);
      console.log("");
      console.log(paint("Configuration:", "bold", color));
      console.log(`  ignore = ["${rule.id}"]`);
      console.log(`  ignore = ["${rule.id}:VARIABLE_NAME"]`);
      console.log("  [severity]");
      console.log(`  ${rule.id} = "${rule.defaultSeverity}"`);
      process.exit(0);
    });
}
