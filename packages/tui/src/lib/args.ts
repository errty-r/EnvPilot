import { isBorderStyle, isThemeId, type BorderStyle } from "@envpilot/config";

export interface ParsedTuiArgs {
  help: boolean;
  root: string;
  theme?: string;
  background?: boolean;
  border?: BorderStyle;
  config?: string;
  workspace?: string;
  project?: string;
  projectConfig?: string;
}

export const TUI_USAGE = `Usage: envpilot-tui [project] [options]

Options:
  --theme <name>      override the configured theme ("system" or any name from \`envpilot themes\`)
  --no-background     do not paint any background (transparent terminal)
  --background        force background painting on
  --border <style>    panel borders: "rounded" or "straight"
  --config <path>     use a specific user config instead of ~/.config/envpilot/config.toml
  --workspace <path>  workspace root to analyze
  --project <name>    restrict analysis to one workspace project
  --project-config <file>  explicit project config file (TOML or JSON)
  -h, --help          show this help

Keys inside the TUI: ↑↓/jk move, Tab focus next pane, f filter, Enter fix, y/n confirm,
t next theme, b toggle background, s toggle border style, ? help, r refresh, q quit.`;

class ArgError extends Error {}

function valueFor(
  argv: string[],
  index: number,
  flag: string,
  inline?: string,
): { value: string; next: number } {
  if (inline !== undefined) {
    if (inline.length === 0) throw new ArgError(`${flag} requires a value`);
    return { value: inline, next: index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    throw new ArgError(`${flag} requires a value`);
  }
  return { value, next: index + 1 };
}

export function parseTuiArgs(argv: string[], cwd: string = process.cwd()): ParsedTuiArgs {
  const result: ParsedTuiArgs = { help: false, root: cwd };
  let positionals = 0;
  let onlyPositional = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (onlyPositional) {
      if (positionals++ > 0) throw new ArgError(`unexpected argument: ${arg}`);
      result.root = arg;
      continue;
    }
    if (arg === "--") {
      onlyPositional = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      result.help = true;
      continue;
    }
    if (arg === "--no-background" || arg === "--transparent") {
      result.background = false;
      continue;
    }
    if (arg === "--background") {
      result.background = true;
      continue;
    }
    if (arg === "--theme" || arg.startsWith("--theme=")) {
      const inline = arg.startsWith("--theme=") ? arg.slice("--theme=".length) : undefined;
      const { value, next } = valueFor(argv, i, "--theme", inline);
      i = next;
      if (!isThemeId(value)) {
        throw new ArgError(
          `unknown theme "${value}". Run \`envpilot themes\` to list available themes.`,
        );
      }
      result.theme = value;
      continue;
    }
    if (arg === "--border" || arg.startsWith("--border=")) {
      const inline = arg.startsWith("--border=") ? arg.slice("--border=".length) : undefined;
      const { value, next } = valueFor(argv, i, "--border", inline);
      i = next;
      if (!isBorderStyle(value)) {
        throw new ArgError(`unknown border style "${value}" (expected "rounded" or "straight")`);
      }
      result.border = value;
      continue;
    }
    if (arg === "--config" || arg.startsWith("--config=")) {
      const inline = arg.startsWith("--config=") ? arg.slice("--config=".length) : undefined;
      const { value, next } = valueFor(argv, i, "--config", inline);
      i = next;
      result.config = value;
      continue;
    }
    if (arg === "--workspace" || arg.startsWith("--workspace=")) {
      const inline = arg.startsWith("--workspace=") ? arg.slice("--workspace=".length) : undefined;
      const { value, next } = valueFor(argv, i, "--workspace", inline);
      i = next;
      result.workspace = value;
      continue;
    }
    if (arg === "--project" || arg.startsWith("--project=")) {
      const inline = arg.startsWith("--project=") ? arg.slice("--project=".length) : undefined;
      const { value, next } = valueFor(argv, i, "--project", inline);
      i = next;
      result.project = value;
      continue;
    }
    if (arg === "--project-config" || arg.startsWith("--project-config=")) {
      const inline = arg.startsWith("--project-config=")
        ? arg.slice("--project-config=".length)
        : undefined;
      const { value, next } = valueFor(argv, i, "--project-config", inline);
      i = next;
      result.projectConfig = value;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new ArgError(`unknown option: ${arg}`);
    }
    if (positionals++ > 0) throw new ArgError(`unexpected argument: ${arg}`);
    result.root = arg;
  }

  return result;
}
