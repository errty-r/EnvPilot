import { resolve } from "node:path";
import type { Command } from "commander";
import {
  EngineError,
  generateExampleOnce,
  type EnvGenerateTarget,
  type GenerateApplyResult,
} from "@envpilot/engine";
import { count, fail, paint, useColor } from "../lib/terminal";

export function registerGenerateCommand(program: Command): void {
  program
    .command("generate")
    .description("preview or add missing keys to .env.example (values are left empty)")
    .argument("[path]", "project root", ".")
    .option("--write", "append the missing keys to the example file", false)
    .option("--dry-run", "preview only, even with --write", false)
    .option("--json", "print the result as JSON", false)
    .option("--no-color", "disable colored output")
    .action(
      async (
        path: string,
        options: { write: boolean; dryRun: boolean; json: boolean; color?: boolean },
      ) => {
        const root = resolve(path);
        const write = options.write && !options.dryRun;
        let response: GenerateApplyResult;
        try {
          response = await generateExampleOnce(root, write);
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
        const targets: EnvGenerateTarget[] =
          generation.targets && generation.targets.length > 0
            ? generation.targets
            : [
                {
                  target: generation.target,
                  keys: generation.keys,
                  written: generation.written,
                  ...(generation.backupDir ? { backupDir: generation.backupDir } : {}),
                },
              ];
        const totalKeys = targets.reduce((sum, target) => sum + target.keys.length, 0);
        if (totalKeys === 0) {
          console.log(`${paint("Generate:", "bold", color)} ${generation.target}`);
          console.log(paint(`No missing keys in ${generation.target}.`, "green", color));
          process.exit(0);
        }
        if (targets.length === 1) {
          const target = targets[0]!;
          console.log(`${paint("Generate:", "bold", color)} ${target.target}`);
          if (!target.written) {
            console.log(`${count(target.keys.length, "key")} missing from ${target.target}:`);
            for (const key of target.keys) {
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
              `Added ${count(target.keys.length, "key")} to ${target.target}: ${target.keys.join(", ")}`,
              "green",
              color,
            ),
          );
          if (target.backupDir) {
            console.log(paint(`Backup: ${target.backupDir}`, "dim", color));
          }
          process.exit(0);
        }
        console.log(`${paint("Generate:", "bold", color)} ${targets.length} example files`);
        const anyWritten = targets.some((target) => target.written);
        for (const target of targets) {
          if (anyWritten && target.written) {
            console.log(
              paint(`✔ ${target.target}: added ${target.keys.join(", ")}`, "green", color),
            );
            if (target.backupDir) {
              console.log(paint(`  Backup: ${target.backupDir}`, "dim", color));
            }
          } else {
            console.log(
              `${paint("•", "cyan", color)} ${target.target}: ${count(target.keys.length, "key")} missing`,
            );
            for (const key of target.keys) {
              console.log(`    ${paint("+", "green", color)} ${key}=`);
            }
          }
        }
        if (!anyWritten) {
          console.log(
            paint(
              "Preview only. Re-run with --write to append them (a backup is created before writing).",
              "dim",
              color,
            ),
          );
        }
        process.exit(0);
      },
    );
}
