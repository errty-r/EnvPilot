import { Command } from "commander";
import { resolve } from "node:path";
import { launchTui } from "./lib/tui-launch";
import { registerAgentCommand } from "./commands/agent";
import { registerCheckCommand } from "./commands/check";
import { registerCompletionsCommand } from "./commands/completions";
import { registerConfigCommand } from "./commands/config";
import { registerContextCommand } from "./commands/context";
import { registerDiffCommand } from "./commands/diff";
import { registerDoctorCommand } from "./commands/doctor";
import { registerExplainCommand } from "./commands/explain";
import { registerGenerateCommand } from "./commands/generate";
import { registerIgnoreCommand } from "./commands/ignore";
import { registerFixCommand } from "./commands/fix";
import { registerInitCommand } from "./commands/init";
import { registerMcpCommand } from "./commands/mcp";
import { registerRulesCommand } from "./commands/rules";
import { registerSyncCommand } from "./commands/sync";
import { registerThemesCommand } from "./commands/themes";
import { registerTuiCommand } from "./commands/tui";
import pkg from "../package.json";

export function createProgram(): Command {
  const program = new Command();
  program
    .name("envpilot")
    .description("EnvPilot — project configuration linter for .env, CI and Docker Compose")
    .version(pkg.version, "-v, --version", "print the version");

  registerCheckCommand(program);
  registerFixCommand(program);
  registerGenerateCommand(program);
  registerDoctorCommand(program);
  registerDiffCommand(program);
  registerSyncCommand(program);
  registerRulesCommand(program);
  registerExplainCommand(program);
  registerIgnoreCommand(program);
  registerContextCommand(program);
  registerMcpCommand(program);
  registerAgentCommand(program);
  registerInitCommand(program);
  registerTuiCommand(program);
  registerConfigCommand(program);
  registerThemesCommand(program);
  registerCompletionsCommand(program);

  program.action(() => {
    if (process.stdout.isTTY && !process.env.CI) {
      launchTui(resolve("."));
    } else {
      program.outputHelp();
    }
  });
  return program;
}
