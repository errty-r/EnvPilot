import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import { agentInstructions, upsertAgentInstructions } from "../lib/agent-instructions";
import { fail, paint, useColor } from "../lib/terminal";

export function registerAgentCommand(program: Command): void {
  const agent = program.command("agent").description("agent integration helpers");

  agent
    .command("instructions")
    .description("print or add EnvPilot usage instructions to AGENTS.md")
    .argument("[path]", "project root", ".")
    .option("--write", "add or update the managed block in AGENTS.md", false)
    .option("--no-color", "disable colored output")
    .action((path: string, options: { write: boolean; color?: boolean }) => {
      if (!options.write) {
        process.stdout.write(`${agentInstructions()}\n`);
        process.exit(0);
      }
      const root = resolve(path);
      const file = join(root, "AGENTS.md");
      const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
      const next = upsertAgentInstructions(existing);
      if (next === existing) {
        const color = useColor(options.color);
        console.log(
          paint(`AGENTS.md already contains the EnvPilot instructions (${file}).`, "yellow", color),
        );
        process.exit(0);
      }
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.envpilot-${process.pid}.tmp`;
        writeFileSync(tmp, next, "utf8");
        renameSync(tmp, file);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
      const color = useColor(options.color);
      console.log(paint(`Updated EnvPilot instructions in ${file}.`, "green", color));
      process.exit(0);
    });
}
