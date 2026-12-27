import type { AnalysisResult, Finding, Severity } from "@envpilot/engine";

export type OutputFormat = "pretty" | "json" | "github" | "sarif";

export interface PrettyOptions {
  color: boolean;
}

const RESET = "\u001b[0m";
const BOLD = "\u001b[1m";
const DIM = "\u001b[2m";

const COLORS: Record<string, string> = {
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  blue: "\u001b[34m",
  magenta: "\u001b[35m",
  cyan: "\u001b[36m",
  gray: "\u001b[90m",
};

function paint(text: string, color: keyof typeof COLORS, enabled: boolean): string {
  return enabled ? `${COLORS[color]}${text}${RESET}` : text;
}

function bold(text: string, enabled: boolean): string {
  return enabled ? `${BOLD}${text}${RESET}` : text;
}

function dim(text: string, enabled: boolean): string {
  return enabled ? `${DIM}${text}${RESET}` : text;
}

function severityColor(severity: Severity): keyof typeof COLORS {
  return severity === "error" ? "red" : severity === "warning" ? "yellow" : "cyan";
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function countLabel(n: number, color: string, one: string, few: string, many: string, enabled: boolean): string {
  return paint(`${n} ${plural(n, one, few, many)}`, color as keyof typeof COLORS, enabled);
}

function groupFindings(findings: Finding[]): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  const sorted = [...findings].sort((a, b) => {
    const fa = a.file ?? "\uffff";
    const fb = b.file ?? "\uffff";
    if (fa !== fb) return fa < fb ? -1 : 1;
    const la = a.line ?? 0;
    const lb = b.line ?? 0;
    if (la !== lb) return la - lb;
    const ca = a.column ?? 0;
    const cb = b.column ?? 0;
    if (ca !== cb) return ca - cb;
    return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0;
  });
  for (const finding of sorted) {
    const key = finding.file ?? "(project)";
    const list = groups.get(key);
    if (list) list.push(finding);
    else groups.set(key, [finding]);
  }
  return groups;
}

export function formatPretty(result: AnalysisResult, options: PrettyOptions): string {
  const c = options.color;
  const lines: string[] = [];
  const { summary } = result;

  lines.push("");
  lines.push(
    `${bold("EnvPilot", c)} ${dim(`v${result.engineVersion}`, c)} ${dim("·", c)} ${result.root}`,
  );
  lines.push("");

  if (result.findings.length === 0) {
    lines.push(`${paint("✔", "green", c)} No problems found.`);
  } else {
    const counts = [
      countLabel(summary.errors, "red", "ошибка", "ошибки", "ошибок", c),
      countLabel(summary.warnings, "yellow", "предупреждение", "предупреждения", "предупреждений", c),
      countLabel(summary.infos, "cyan", "замечание", "замечания", "замечаний", c),
    ].join(dim(" · ", c));
    lines.push(`Найдено: ${counts}`);
    lines.push("");

    for (const [file, findings] of groupFindings(result.findings)) {
      lines.push(bold(file, c));
      for (const f of findings) {
        const loc = `${f.line ?? 1}${f.column !== undefined ? `:${f.column}` : ""}`;
        const sev = paint(f.severity.padEnd(7), severityColor(f.severity), c);
        const rule = dim(f.rule.padEnd(18), c);
        const fix = f.fixId ? paint(" [fix]", "green", c) : "";
        lines.push(`  ${dim(loc.padStart(6), c)}  ${sev} ${rule} ${f.message}${fix}`);
        if (f.hint) {
          lines.push(`  ${" ".repeat(6)}  ${dim(`↳ ${f.hint}`, c)}`);
        }
      }
      lines.push("");
    }
  }

  const stats = [
    `${summary.variables} ${plural(summary.variables, "переменная", "переменные", "переменных")}`,
    `${summary.reads} ${plural(summary.reads, "чтение", "чтения", "чтений")}`,
    `${summary.files} ${plural(summary.files, "файл", "файла", "файлов")}`,
  ].join(dim(" · ", c));
  lines.push(dim(stats, c));

  if (summary.fixes > 0) {
    lines.push("");
    lines.push(
      `${paint("⚡", "green", c)} Доступно исправлений: ${summary.fixes}. ` +
        dim("`envpilot fix --write` применит их, `envpilot tui` покажет дифф.", c),
    );
  }
  if (result.dynamicAccess.length > 0) {
    lines.push(
      dim(
        `Динамический доступ к env в ${result.dynamicAccess.length} ${plural(result.dynamicAccess.length, "месте", "местах", "местах")}: проверка неиспользуемых ключей ослаблена.`,
        c,
      ),
    );
  }
  lines.push("");
  return lines.join("\n");
}

function githubEscapeData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function githubEscapeProperty(value: string): string {
  return githubEscapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function formatGithub(result: AnalysisResult): string {
  const lines: string[] = [];
  for (const f of result.findings) {
    const command = f.severity === "error" ? "error" : f.severity === "warning" ? "warning" : "notice";
    const props: string[] = [];
    if (f.file) props.push(`file=${githubEscapeProperty(f.file)}`);
    if (f.line !== undefined) props.push(`line=${f.line}`);
    if (f.column !== undefined) props.push(`col=${f.column}`);
    if (f.variable) props.push(`title=${githubEscapeProperty(`${f.rule} (${f.variable})`)}`);
    else props.push(`title=${githubEscapeProperty(f.rule)}`);
    const hint = f.hint ? ` — ${f.hint}` : "";
    lines.push(`::${command} ${props.join(",")}::${githubEscapeData(f.message + hint)}`);
  }
  return lines.join("\n");
}

export function formatJson(result: AnalysisResult): string {
  return JSON.stringify(result, null, 2);
}

export function formatSarif(result: AnalysisResult): string {
  const ruleIds = [...new Set(result.findings.map((f) => f.rule))].sort();
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "EnvPilot",
            version: result.engineVersion,
            informationUri: "https://github.com/envpilot/envpilot",
            rules: ruleIds.map((id) => ({ id })),
          },
        },
        results: result.findings.map((f) => {
          const level = f.severity === "error" ? "error" : f.severity === "warning" ? "warning" : "note";
          const finding: Record<string, unknown> = {
            ruleId: f.rule,
            level,
            message: { text: f.hint ? `${f.message} — ${f.hint}` : f.message },
          };
          if (f.file) {
            finding.locations = [
              {
                physicalLocation: {
                  artifactLocation: { uri: f.file },
                  region: {
                    startLine: f.line ?? 1,
                    startColumn: f.column ?? 1,
                  },
                },
              },
            ];
          }
          if (f.variable) {
            finding.partialFingerprints = { "envpilot/variable": `${f.rule}:${f.variable}` };
          }
          return finding;
        }),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2);
}

export function formatResult(result: AnalysisResult, format: OutputFormat, color: boolean): string {
  switch (format) {
    case "json":
      return formatJson(result);
    case "github":
      return formatGithub(result);
    case "sarif":
      return formatSarif(result);
    default:
      return formatPretty(result, { color });
  }
}
