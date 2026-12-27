const RESET = "\u001b[0m";

const COLORS = {
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  blue: "\u001b[34m",
  magenta: "\u001b[35m",
  cyan: "\u001b[36m",
  gray: "\u001b[90m",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
} as const;

export type TerminalColor = keyof typeof COLORS;

export function paint(text: string, color: TerminalColor, enabled: boolean): string {
  return enabled ? `${COLORS[color]}${text}${RESET}` : text;
}

export function useColor(option: boolean | undefined): boolean {
  if (option === false) return false;
  if (process.env.NO_COLOR) return false;
  return Boolean(process.stdout.isTTY);
}

export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

export function fail(message: string): never {
  console.error(`envpilot: ${message}`);
  process.exit(2);
}
