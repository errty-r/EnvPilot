import type { AnalysisResult, Finding, Fix } from "@envpilot/engine";

export interface ContextFinding {
  rule: string;
  severity: Finding["severity"];
  message: string;
  variable?: string;
  file?: string;
  line?: number;
  fixable: boolean;
  project?: string;
  configSource?: string;
  confidence?: string;
}

export interface ContextFix {
  id: string;
  rule: string;
  title: string;
  file: string;
  line?: number;
  safety: string;
}

export interface ContextBrief {
  contextVersion: 1;
  root: string;
  examples: string[];
  locals: string[];
  configSources: string[];
  summary: AnalysisResult["summary"];
  findings: ContextFinding[];
  fixes: ContextFix[];
  nextCommands: string[];
}

function summarizeFixes(fixes: Fix[]): ContextFix[] {
  return fixes.map((fix) => ({
    id: fix.id,
    rule: fix.rule,
    title: fix.title,
    file: fix.file,
    ...(fix.line !== undefined ? { line: fix.line } : {}),
    safety: fix.safety,
  }));
}

function commandArg(value: string): string {
  return /\s/.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : value;
}

export function buildContext(result: AnalysisResult): ContextBrief {
  const findings: ContextFinding[] = result.findings.map((finding) => ({
    rule: finding.rule,
    severity: finding.severity,
    message: finding.message,
    ...(finding.variable ? { variable: finding.variable } : {}),
    ...(finding.file ? { file: finding.file } : {}),
    ...(finding.line !== undefined ? { line: finding.line } : {}),
    fixable: Boolean(finding.fixId),
    ...(finding.project ? { project: finding.project } : {}),
    ...(finding.configSource ? { configSource: finding.configSource } : {}),
    ...(finding.confidence ? { confidence: finding.confidence } : {}),
  }));
  const fixes = summarizeFixes(result.fixes);
  const examples = result.files
    .filter((file) => file.kind === "dotenv-example")
    .map((file) => file.path);
  const locals = result.files
    .filter((file) => file.kind === "dotenv-local")
    .map((file) => file.path);

  const project = commandArg(result.root);
  const nextCommands: string[] = [];
  if (fixes.length > 0) {
    const safe = fixes.filter((fix) => fix.safety === "safe").length;
    nextCommands.push(`envpilot fix ${project}  # preview`);
    nextCommands.push(
      safe > 0 ? `envpilot fix ${project} --write --safe` : `envpilot fix ${project} --write`,
    );
  }
  if (findings.some((f) => f.rule === "missing-example")) {
    nextCommands.push(`envpilot generate ${project} --write`);
  }
  if (examples.length > 0 && locals.length > 0) {
    nextCommands.push(`envpilot sync ${project} --write`);
  }
  if (result.summary.errors + result.summary.warnings + result.summary.infos > 0) {
    nextCommands.push(`envpilot ignore <rule[:VARIABLE]> ${project}`);
    nextCommands.push("envpilot explain <rule>");
  }
  nextCommands.push(`envpilot doctor ${project}`);
  nextCommands.push(`envpilot mcp ${project}`);

  return {
    contextVersion: 1,
    root: result.root,
    examples,
    locals,
    configSources: result.configSources ?? [],
    summary: result.summary,
    findings,
    fixes,
    nextCommands,
  };
}

export function renderContext(brief: ContextBrief): string {
  const { summary } = brief;
  const lines: string[] = [];
  lines.push(`# EnvPilot context · ${brief.root}`);
  lines.push("");
  lines.push(
    `Variables: ${summary.variables} · files: ${summary.files} · reads: ${summary.reads} · ` +
      `fixes: ${summary.fixes}`,
  );
  lines.push(
    `Findings: ${summary.errors} errors, ${summary.warnings} warnings, ${summary.infos} info`,
  );
  lines.push(`Examples: ${brief.examples.join(", ") || "none"}`);
  lines.push(`Local env files: ${brief.locals.join(", ") || "none"}`);
  if (brief.configSources.length > 0) {
    lines.push(`Configs: ${brief.configSources.join(", ")}`);
  }
  lines.push("");
  if (brief.findings.length === 0) {
    lines.push("No findings.");
  } else {
    lines.push("## Findings");
    for (const finding of brief.findings) {
      const location = finding.file
        ? ` (${finding.file}${finding.line !== undefined ? `:${finding.line}` : ""})`
        : "";
      const fixable = finding.fixable ? " [fixable]" : "";
      const confidence =
        finding.confidence && finding.confidence !== "confirmed" ? ` [${finding.confidence}]` : "";
      const project = finding.project ? ` [${finding.project}]` : "";
      lines.push(
        `- ${finding.severity} · ${finding.rule}${finding.variable ? ` · ${finding.variable}` : ""}${location}${project}${fixable}${confidence}: ${finding.message}`,
      );
    }
  }
  if (brief.fixes.length > 0) {
    lines.push("");
    lines.push("## Available fixes");
    for (const fix of brief.fixes) {
      lines.push(`- ${fix.id} (${fix.safety}) ${fix.title}`);
    }
  }
  lines.push("");
  lines.push("## Next commands");
  for (const command of brief.nextCommands) {
    lines.push(`- ${command}`);
  }
  lines.push("");
  lines.push("Rules: run `envpilot rules --json` or `envpilot explain <rule>`.");
  return `${lines.join("\n")}\n`;
}
