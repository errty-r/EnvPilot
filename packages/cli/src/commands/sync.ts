import { resolve } from "node:path";
import type { Command } from "commander";
import { EngineError, syncEnvOnce, type EnvSyncResult } from "@envpilot/engine";
import { resolveInsideRoot } from "../lib/project-path";
import { fail, paint, useColor } from "../lib/terminal";

export function registerSyncCommand(program: Command): void {
  program
    .command("sync")
    .description("preview or append keys missing from the target dotenv file")
    .argument("[path]", "project root", ".")
    .option("--from <file>", "source dotenv file", ".env.example")
    .option("--to <file>", "target dotenv file", ".env.local")
    .option("--write", "append the missing keys to the target", false)
    .option("--dry-run", "preview only, even with --write", false)
    .option("--json", "print the result as JSON", false)
    .option("--no-color", "disable colored output")
    .action(
      async (
        path: string,
        options: {
          from: string;
          to: string;
          write: boolean;
          dryRun: boolean;
          json: boolean;
          color?: boolean;
        },
      ) => {
        const root = resolve(path);
        const write = options.write && !options.dryRun;
        let source: string;
        let target: string;
        try {
          source = resolveInsideRoot(root, options.from, "--from");
          target = resolveInsideRoot(root, options.to, "--to");
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
        if (source === target) fail("--from and --to must be different files");
        let result: EnvSyncResult;
        try {
          result = await syncEnvOnce(source, target, write);
        } catch (error) {
          if (error instanceof EngineError) fail(error.message);
          fail(error instanceof Error ? error.message : String(error));
        }
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          process.exit(0);
        }
        const color = useColor(options.color);
        console.log(`${paint("Env sync:", "bold", color)} ${options.from} -> ${options.to}`);
        if (result.keys.length === 0) {
          console.log(paint("Already in sync.", "green", color));
          process.exit(0);
        }
        const noun = result.keys.length === 1 ? "key" : "keys";
        console.log(`${result.keys.length} missing ${noun}: ${result.keys.join(", ")}`);
        if (!result.written) {
          console.log(paint("Preview only. Re-run with --write to append them.", "dim", color));
        } else {
          console.log(
            paint(`Appended ${result.keys.length} ${noun} to ${options.to}.`, "green", color),
          );
          if (result.backupDir) console.log(paint(`Backup: ${result.backupDir}`, "dim", color));
        }
        process.exit(0);
      },
    );
}
