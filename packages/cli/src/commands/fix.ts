import { resolve } from "node:path";
import type { Command } from "commander";
import { EngineError, applyFixesOnce } from "@envpilot/engine";
import { exitCodeFor, withAnalysis } from "../lib/analysis";
import { printFixPreview } from "../lib/fix-preview";
import { count, fail, paint, useColor } from "../lib/terminal";

export function registerFixCommand(program: Command): void {
  program
    .command("fix")
    .description("show or apply automatic fixes")
    .argument("[path]", "project root", ".")
    .option("--write", "apply the fixes (preview only by default)", false)
    .option("--dry-run", "preview only, even with --write", false)
    .option("--safe", "only include fixes marked safe", false)
    .option("--json", "print the result as JSON", false)
    .option("--no-color", "disable colored output")
    .action(
      async (
        path: string,
        options: {
          write: boolean;
          dryRun: boolean;
          safe: boolean;
          json: boolean;
          color?: boolean;
        },
      ) => {
        const root = resolve(path);
        const color = useColor(options.color);
        const write = options.write && !options.dryRun;
        const result = await withAnalysis(root);
        const fixes = options.safe
          ? result.fixes.filter((fix) => fix.safety === "safe")
          : result.fixes;
        const noneMessage = options.safe
          ? "No safe automatic fixes available."
          : "No automatic fixes available.";

        if (!write) {
          if (options.json) {
            console.log(JSON.stringify(fixes, null, 2));
            process.exit(0);
          }
          if (fixes.length === 0) {
            console.log(noneMessage);
            process.exit(0);
          }
          printFixPreview(root, fixes, color);
          console.log("");
          console.log(
            paint(
              `${count(fixes.length, "fix", "fixes")} available. Run \`envpilot fix --write${options.safe ? " --safe" : ""}\` to apply them (a backup is created before writing).`,
              "dim",
              color,
            ),
          );
          process.exit(0);
        }

        if (fixes.length === 0) {
          if (options.json) {
            console.log(
              JSON.stringify({ outcome: { applied: 0, files: [], errors: [] }, result }, null, 2),
            );
          } else {
            console.log(noneMessage);
          }
          process.exit(exitCodeFor(result, "warning"));
        }

        let applied;
        try {
          applied = await applyFixesOnce(
            root,
            fixes.map((f) => f.id),
            true,
          );
        } catch (error) {
          if (error instanceof EngineError) fail(error.message);
          fail(error instanceof Error ? error.message : String(error));
        }

        if (options.json) {
          console.log(JSON.stringify(applied, null, 2));
        } else {
          const { outcome } = applied;
          console.log(
            `${paint("✔", "green", color)} Applied ${count(outcome.applied, "fix", "fixes")} (${outcome.files.join(", ") || "—"})`,
          );
          if (outcome.backupDir) {
            console.log(paint(`Backup: ${outcome.backupDir}`, "dim", color));
          }
          for (const error of outcome.errors) {
            console.error(paint(`! ${error}`, "red", color));
          }
          const remaining = applied.result.findings;
          const errors = remaining.filter((f) => f.severity === "error").length;
          const warnings = remaining.filter((f) => f.severity === "warning").length;
          if (remaining.length > 0) {
            console.log(
              paint(
                `Remaining findings: ${count(errors, "error")}, ${count(warnings, "warning")}. Run \`envpilot check\` to review them.`,
                "dim",
                color,
              ),
            );
          } else {
            console.log(paint("No findings remaining.", "green", color));
          }
        }

        if (applied.outcome.errors.length > 0) process.exit(2);
        process.exit(exitCodeFor(applied.result, "warning"));
      },
    );
}
