import { resolve } from "node:path";
import type { Command } from "commander";
import { EngineError, doctorOnce, type DoctorCheck } from "@envpilot/engine";
import { fail, paint, useColor, type TerminalColor } from "../lib/terminal";

function checkStyle(check: DoctorCheck): { icon: string; color: TerminalColor } {
  if (check.status === "error") return { icon: "✖", color: "red" };
  if (check.status === "warning") return { icon: "▲", color: "yellow" };
  if (check.status === "info") return { icon: "●", color: "cyan" };
  return { icon: "✔", color: "green" };
}

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .description("check the project, configuration and analysis environment")
    .argument("[path]", "project root", ".")
    .option("--json", "print the diagnostics as JSON", false)
    .option("--no-color", "disable colored output")
    .action(async (path: string, options: { json: boolean; color?: boolean }) => {
      const root = resolve(path);
      let result;
      try {
        result = await doctorOnce(root);
      } catch (error) {
        if (error instanceof EngineError) fail(error.message);
        fail(error instanceof Error ? error.message : String(error));
      }
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
      }
      const color = useColor(options.color);
      console.log(`${paint("EnvPilot doctor", "bold", color)} · ${result.root}`);
      for (const check of result.checks) {
        const { icon, color: tone } = checkStyle(check);
        console.log(`${paint(icon, tone, color)} ${check.label.padEnd(16)} ${check.message}`);
        if (check.hint) {
          console.log(`  ${paint(`↳ ${check.hint}`, "dim", color)}`);
        }
      }
      if (result.ok) {
        const warnings = result.checks.filter((check) => check.status === "warning").length;
        if (warnings > 0) {
          console.log(
            paint(
              `No blocking issues found (${warnings} ${warnings === 1 ? "warning" : "warnings"}).`,
              "yellow",
              color,
            ),
          );
        } else {
          console.log(paint("All checks passed.", "green", color));
        }
      } else {
        console.log(paint("Some checks need attention.", "red", color));
      }
      process.exit(result.ok ? 0 : 1);
    });
}
