import type { Command } from "commander";
import { fail } from "../lib/terminal";

interface CommandDoc {
  name: string;
  description: string;
  options: Array<[string, string]>;
}

const COMMANDS: CommandDoc[] = [
  {
    name: "check",
    description: "analyze the project and print a report",
    options: [
      ["format", "output format: pretty, json, github, sarif"],
      ["fail-on", "lowest severity that fails the run"],
      ["changed-only", "only report findings in changed files"],
      ["base", "git ref used by --changed-only"],
      ["baseline", "baseline JSON file"],
      ["update-baseline", "write current findings to the baseline"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "fix",
    description: "show or apply automatic fixes",
    options: [
      ["write", "apply the fixes"],
      ["safe", "only include safe fixes"],
      ["json", "print the result as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "generate",
    description: "preview or add missing keys to .env.example",
    options: [
      ["write", "append the missing keys"],
      ["json", "print the result as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "doctor",
    description: "check the project and analysis environment",
    options: [
      ["json", "print the diagnostics as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "diff",
    description: "compare two dotenv files",
    options: [
      ["json", "print the comparison as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "sync",
    description: "preview or append keys missing from a dotenv file",
    options: [
      ["from", "source dotenv file"],
      ["to", "target dotenv file"],
      ["write", "append the missing keys"],
      ["json", "print the result as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "rules",
    description: "list analysis rules",
    options: [
      ["category", "only show rules in this category"],
      ["json", "print the rule catalog as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "explain",
    description: "show documentation for an analysis rule",
    options: [
      ["json", "print the rule as JSON"],
      ["no-color", "disable colored output"],
    ],
  },
  {
    name: "init",
    description: "create a project configuration file",
    options: [
      ["json", "create the legacy envpilot.json format"],
      ["hook", "install a git pre-commit hook"],
      ["force", "overwrite an existing foreign hook"],
    ],
  },
  {
    name: "tui",
    description: "open the terminal interface",
    options: [
      ["theme", "override the configured theme"],
      ["no-background", "transparent terminal background"],
      ["border", "panel borders: rounded or straight"],
      ["config", "use a specific user config file"],
    ],
  },
  {
    name: "config",
    description: "inspect or create the user configuration",
    options: [],
  },
  { name: "themes", description: "list available UI themes", options: [["json", "print as JSON"]] },
  {
    name: "completions",
    description: "print shell completions",
    options: [],
  },
];

const CONFIG_COMMANDS = ["init", "path", "show", "validate"];
const SHELLS = ["bash", "zsh", "fish"];

function bashScript(): string {
  const commands = COMMANDS.map((command) => command.name).join(" ");
  const cases = COMMANDS.filter((command) => command.options.length > 0)
    .map((command) => {
      const options = command.options.map(([name]) => `--${name}`).join(" ");
      return `    ${command.name})\n      opts="${options}"\n      ;;`;
    })
    .join("\n");
  return `# bash completion for envpilot
_envpilot() {
  local cur prev opts
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  local commands="${commands}"

  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "\${commands}" -- "\${cur}") )
    return 0
  fi

  case "\${COMP_WORDS[1]}" in
    config)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${CONFIG_COMMANDS.join(" ")}" -- "\${cur}") )
        return 0
      fi
      ;;
    completions)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${SHELLS.join(" ")}" -- "\${cur}") )
        return 0
      fi
      ;;
    diff|sync|init)
      if [[ "\${cur}" != -* ]]; then
        COMPREPLY=( $(compgen -f -- "\${cur}") )
        return 0
      fi
      ;;
  esac

  if [[ "\${cur}" == -* ]]; then
    case "\${COMP_WORDS[1]}" in
${cases}
      *) opts="--help --version" ;;
    esac
    COMPREPLY=( $(compgen -W "\${opts} --help" -- "\${cur}") )
  fi
}
complete -F _envpilot envpilot
`;
}

function zshScript(): string {
  const descriptions = COMMANDS.map(
    (command) => `    '${command.name}:${command.description.replaceAll("'", "'\\''")}'`,
  ).join("\n");
  const optionCases = COMMANDS.filter((command) => command.options.length > 0)
    .map((command) => {
      const args = command.options
        .map(([name, description]) => `'--${name}[${description.replaceAll("'", "'\\''")}]'`)
        .join(" ");
      return `      ${command.name}) _arguments ${args} '(-h --help)'{-h,--help}'[show help]' ;;`;
    })
    .join("\n");
  return `#compdef envpilot
_envpilot() {
  local -a commands
  commands=(
${descriptions}
  )
  _arguments -C \\
    '1:command:->command' \\
    '*::arg:->args'
  case $state in
    command)
      _describe 'command' commands
      ;;
    args)
      case $words[1] in
        config) _values 'config command' ${CONFIG_COMMANDS.join(" ")} ;;
        completions) _values 'shell' ${SHELLS.join(" ")} ;;
${optionCases}
        *) _files ;;
      esac
      ;;
  esac
}
_envpilot "$@"
`;
}

function fishScript(): string {
  const lines = ["complete -c envpilot -f", "complete -c envpilot -s h -l help -d 'Show help'"];
  for (const command of COMMANDS) {
    lines.push(
      `complete -c envpilot -n "__fish_use_subcommand" -a "${command.name}" -d "${command.description.replaceAll('"', '\\"')}"`,
    );
    for (const [name, description] of command.options) {
      lines.push(
        `complete -c envpilot -n "__fish_seen_subcommand_from ${command.name}" -l ${name} -d "${description.replaceAll('"', '\\"')}"`,
      );
    }
  }
  lines.push(
    `complete -c envpilot -n "__fish_seen_subcommand_from config" -a "${CONFIG_COMMANDS.join(" ")}"`,
  );
  lines.push(
    `complete -c envpilot -n "__fish_seen_subcommand_from completions" -a "${SHELLS.join(" ")}"`,
  );
  return `${lines.join("\n")}\n`;
}

export function registerCompletionsCommand(program: Command): void {
  program
    .command("completions")
    .description("print shell completion script (bash, zsh or fish)")
    .argument("<shell>", "bash, zsh or fish")
    .action((shell: string) => {
      if (shell === "bash") process.stdout.write(bashScript());
      else if (shell === "zsh") process.stdout.write(zshScript());
      else if (shell === "fish") process.stdout.write(fishScript());
      else fail(`unknown shell "${shell}" (expected bash, zsh or fish)`);
    });
}
