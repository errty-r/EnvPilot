import { resolve } from "node:path";
import type { Command } from "commander";
import { isBorderStyle, isThemeId } from "@envpilot/config";
import { fail } from "../lib/terminal";
import { launchTui } from "../lib/tui-launch";

export function registerTuiCommand(program: Command): void {
  program
    .command("tui")
    .description("open the terminal interface")
    .argument("[path]", "project root", ".")
    .option("--theme <name>", "override the configured theme (see `envpilot themes`)")
    .option("--no-background", "do not paint backgrounds (transparent terminal)")
    .option("--border <style>", 'panel borders: "rounded" or "straight"')
    .option("--config <path>", "use a specific user config file")
    .action(
      (
        path: string,
        options: { theme?: string; background?: boolean; border?: string; config?: string },
      ) => {
        if (options.theme && !isThemeId(options.theme)) {
          fail(
            `unknown theme "${options.theme}". Run \`envpilot themes\` to list available themes.`,
          );
        }
        if (options.border !== undefined && !isBorderStyle(options.border)) {
          fail(`unknown border style "${options.border}" (expected "rounded" or "straight").`);
        }
        launchTui(resolve(path), {
          theme: options.theme,
          // Commander sets `background` to true by default for a `--no-` option;
          // only forward it when the user explicitly disabled it.
          background: options.background === false ? false : undefined,
          border: options.border,
          config: options.config,
        });
      },
    );
}
