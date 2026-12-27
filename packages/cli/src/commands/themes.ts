import type { Command } from "commander";
import { loadAppConfig, themeChoices } from "@envpilot/config";

export function registerThemesCommand(program: Command): void {
  program
    .command("themes")
    .description("list available UI themes")
    .option("--json", "print as JSON", false)
    .action((options: { json: boolean }) => {
      const configured = loadAppConfig().config.ui.theme;
      const choices = themeChoices().map((choice) => ({
        ...choice,
        configured: choice.id === configured,
      }));
      if (options.json) {
        console.log(JSON.stringify(choices, null, 2));
        return;
      }
      for (const choice of choices) {
        const marker = choice.configured ? "*" : " ";
        const id = choice.id.padEnd(20);
        const name = (
          choice.isSystem ? "System (follows the terminal light/dark mode)" : choice.name
        ).padEnd(48);
        const mode = choice.isSystem ? "" : (choice.mode ?? "");
        console.log(`${marker} ${id} ${name} ${mode}`.trimEnd());
      }
      console.log("");
      console.log(
        "* current setting. Pick one with `envpilot tui --theme <name>` or [ui].theme in the config file.",
      );
    });
}
