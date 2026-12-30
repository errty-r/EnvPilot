import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import type {
  AnalysisResult,
  DoctorResult,
  EngineClient,
  Finding,
  Fix,
  FixApplyResult,
  GenerateApplyResult,
  IgnoreResult,
  RuleInfo,
  Summary,
  VariableReport,
} from "@envpilot/engine";
import type { TerminalPalette, UiConfig } from "@envpilot/config";
import { App } from "../../src/app";

export const fixtureRoot = resolve(import.meta.dir, "..", "..", "..", "..", "fixtures", "basic");

export const lightPalette: TerminalPalette = {
  defaultBackground: "#ffffff",
  defaultForeground: "#1f2328",
  palette: ["#ffffff", "#cf222e", "#116329", "#9a6700", "#0969da", "#8250df", "#1b7c83", "#1f2328"],
};
export const darkPalette: TerminalPalette = {
  defaultBackground: "#101820",
  defaultForeground: "#e6edf3",
  palette: ["#101820", "#ff5555", "#50fa7b", "#f1fa8c", "#6272a4", "#ff79c6", "#8be9fd", "#f8f8f2"],
};

export const RULE_CATALOG: RuleInfo[] = [
  {
    id: "invalid-format",
    title: "Invalid value format",
    description: "A value does not match the variable's type.",
    category: "types",
    defaultSeverity: "error",
    hint: "Fix the value or override the type in envpilot.toml.",
  },
  {
    id: "missing-local",
    title: "Missing locally",
    description: "A used variable is declared in .env.example but is not set in local env files.",
    category: "env",
    defaultSeverity: "warning",
    hint: "Copy the variable into .env.local and set a value.",
  },
  {
    id: "weak-default",
    title: "Weak default secret",
    description: "A secret-named variable has a guessable default.",
    category: "security",
    defaultSeverity: "warning",
    hint: "Use a strong unique value.",
  },
  {
    id: "missing-example",
    title: "Missing from .env.example",
    description: "A variable is used but not declared in the example file.",
    category: "env",
    defaultSeverity: "warning",
    hint: "Add the variable to .env.example.",
  },
];

export const addFix: Fix = {
  id: "fix-add-node-env",
  rule: "missing-local",
  title: "Add `NODE_ENV` to .env.local",
  file: ".env.local",
  safety: "safe",
  edits: [{ start: 0, end: 0, newText: "NODE_ENV=development\n" }],
};

export function variable(
  name: string,
  presence: VariableReport["presence"],
  type: VariableReport["valueType"],
): VariableReport {
  return {
    name,
    valueType: type,
    typeSource: "inferred",
    occurrences: [
      {
        file: ".env.example",
        line: 1,
        column: 1,
        source: "example",
        envFile: "example",
        value: "3000",
        valueState: "value",
        secret: false,
      },
    ],
    reads: [{ file: "src/app.ts", line: 1, column: 10, source: "process.env" }],
    presence,
  };
}

export const baseFindings: Finding[] = [
  {
    rule: "invalid-format",
    severity: "error",
    message: "`PORT` is not a valid port: expected a port number between 1 and 65535",
    hint: "Fix the value or override the inferred type in envpilot.toml",
    variable: "PORT",
    file: ".env.local",
    line: 1,
    column: 1,
    source: "env",
  },
  {
    rule: "missing-local",
    severity: "warning",
    message: "`NODE_ENV` is declared in .env.example but not set in local env files",
    hint: "Copy it into .env.local and fill in a value",
    variable: "NODE_ENV",
    file: ".env.example",
    line: 4,
    column: 1,
    source: "example",
    fixId: addFix.id,
  },
];

export function buildResult(
  findings: Finding[] = baseFindings,
  fixes: Fix[] = [addFix],
): AnalysisResult {
  const count = (severity: Finding["severity"]) =>
    findings.filter((f) => f.severity === severity).length;
  const summary: Summary = {
    errors: count("error"),
    warnings: count("warning"),
    infos: count("info"),
    variables: 3,
    files: 2,
    reads: 3,
    fixes: fixes.length,
    dynamicAccess: 0,
  };
  return {
    protocolVersion: 1,
    engineVersion: "0.1.0",
    root: fixtureRoot,
    summary,
    findings,
    variables: [
      variable(
        "NODE_ENV",
        { example: true, local: false, ci: false, compose: false, code: true },
        {
          enum: ["development", "test", "production"],
        },
      ),
      variable(
        "PORT",
        { example: true, local: true, ci: false, compose: false, code: true },
        "port",
      ),
      variable(
        "UNUSED_KEY",
        { example: true, local: false, ci: false, compose: false, code: false },
        "string",
      ),
    ],
    files: [
      { path: ".env.example", kind: "dotenv-example", gitIgnored: false, gitTracked: true },
      { path: ".env.local", kind: "dotenv-local", gitIgnored: true, gitTracked: false },
    ],
    fixes,
    dynamicAccess: [],
  };
}

export class FakeClient {
  result: AnalysisResult;
  applied: Array<{ root: string; ids: string[]; backup: boolean }> = [];
  ignored: Array<{ root: string; rule: string; variable?: string }> = [];
  generationCalls: Array<{ root: string; write: boolean }> = [];
  watchers = new Set<(payload: unknown) => void>();
  analyzeError: Error | null = null;
  applyError: Error | null = null;
  doctorError: Error | null = null;
  generateError: Error | null = null;
  doctorResult: DoctorResult = {
    root: fixtureRoot,
    engineVersion: "0.1.0",
    protocolVersion: 1,
    ok: true,
    checks: [
      {
        id: "engine",
        label: "Engine",
        status: "ok",
        message: "envpilot-engine v0.1.0 · protocol v1",
      },
      {
        id: "analysis",
        label: "Analysis",
        status: "ok",
        message: "0 errors, 0 warnings, 0 infos · 3 variables · 2 files",
      },
    ],
  };

  constructor(result: AnalysisResult) {
    this.result = result;
  }

  initialize = async () => ({
    protocolVersion: 1,
    engineVersion: "0.1.0",
    capabilities: { watch: true, fixApply: true },
  });
  rules = async () => RULE_CATALOG;
  analyze = async () => {
    if (this.analyzeError) throw this.analyzeError;
    return this.result;
  };
  startWatch = async () => ({ watching: true, root: fixtureRoot });
  on = (method: string, handler: (payload: unknown) => void) => {
    if (method === "analysis.updated") this.watchers.add(handler);
    return () => this.watchers.delete(handler);
  };
  applyFixes = async (root: string, ids: string[], backup: boolean): Promise<FixApplyResult> => {
    this.applied.push({ root, ids, backup });
    if (this.applyError) throw this.applyError;
    const next = buildResult(
      this.result.findings.filter((f) => !ids.includes(f.fixId ?? "")),
      this.result.fixes.filter((f) => !ids.includes(f.id)),
    );
    this.result = next;
    return {
      outcome: {
        applied: ids.length,
        files: [".env.local"],
        backupDir: "/tmp/envpilot-backup",
        errors: [],
      },
      result: next,
    };
  };
  ignoreRule = async (root: string, rule: string, variableName?: string): Promise<IgnoreResult> => {
    this.ignored.push({ root, rule, variable: variableName });
    const next = buildResult(
      this.result.findings.filter(
        (f) => !(f.rule === rule && (variableName === undefined || f.variable === variableName)),
      ),
      this.result.fixes,
    );
    this.result = next;
    return {
      file: "envpilot.toml",
      entry: variableName ? `${rule}:${variableName}` : rule,
      added: true,
      result: next,
    };
  };
  doctor = async (): Promise<DoctorResult> => {
    if (this.doctorError) throw this.doctorError;
    return this.doctorResult;
  };
  generateExample = async (root: string, write = false): Promise<GenerateApplyResult> => {
    this.generationCalls.push({ root, write });
    if (this.generateError) throw this.generateError;
    const generation = {
      target: ".env.example",
      keys: ["MISSING_VAR"],
      written: write,
      ...(write ? { backupDir: "/tmp/envpilot-backup" } : {}),
    };
    if (!write) return { generation, result: this.result };
    const next = buildResult(
      this.result.findings.filter(
        (finding) => !(finding.rule === "missing-example" && finding.variable === "MISSING_VAR"),
      ),
      this.result.fixes,
    );
    this.result = next;
    return { generation, result: next };
  };
  emit(result: AnalysisResult) {
    this.result = result;
    for (const watcher of this.watchers) watcher(result);
  }
}

export type Setup = Awaited<ReturnType<typeof testRender>>;
export const setups: Setup[] = [];
export const tempDirs: string[] = [];

export async function cleanup(): Promise<void> {
  for (const setup of setups.splice(0)) {
    await setup.dispose();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface RenderOptions {
  width?: number;
  height?: number;
  ui?: Partial<UiConfig>;
  result?: AnalysisResult;
  configPath?: string;
}

export async function renderApp(options: RenderOptions = {}) {
  const fake = new FakeClient(options.result ?? buildResult());
  const ui: UiConfig = {
    theme: "midnight",
    background: true,
    border: "rounded",
    ...options.ui,
  };
  const setup = await testRender(
    <App
      root={fixtureRoot}
      client={fake as unknown as EngineClient}
      initialUi={ui}
      configPath={options.configPath ?? "/tmp/envpilot-config.toml"}
      warnings={[]}
      onQuit={() => {}}
    />,
    { width: options.width ?? 100, height: options.height ?? 32 },
  );
  setups.push(setup);
  return { setup, fake };
}

/** Captures the frame, retrying while the OpenTUI renderer holds its output buffer. */
export async function captureFrame(setup: Setup): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      return setup.captureCharFrame();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("OutputBusy") && !message.includes("acquire_buffer_lease")) {
        throw error;
      }
      await Bun.sleep(15);
    }
  }
  await setup.flush();
  return setup.captureCharFrame();
}

export async function waitForText(setup: Setup, text: string): Promise<string> {
  const deadline = Date.now() + 5000;
  let frame = "";
  while (Date.now() < deadline) {
    await Bun.sleep(15);
    frame = await captureFrame(setup);
    if (frame.includes(text)) return frame;
  }
  throw new Error(`Timed out waiting for frame text "${text}"\n${frame}`);
}

type PaneName = "variables" | "files" | "coverage" | "findings" | "rules";
const PANE_ORDER: PaneName[] = ["variables", "files", "coverage", "findings", "rules"];
const PANE_TITLES: Record<PaneName, { num: number; label: string }> = {
  variables: { num: 1, label: "Variables" },
  files: { num: 2, label: "Files" },
  coverage: { num: 3, label: "Source coverage" },
  findings: { num: 4, label: "Findings" },
  rules: { num: 5, label: "Rules" },
};

/** Focuses a dashboard pane with Tab and waits for its active title marker. */
export async function focusPane(setup: Setup, pane: PaneName): Promise<string> {
  const { num, label } = PANE_TITLES[pane];
  const marker = `▸ ${num}: [${label}]`;
  for (let attempt = 0; attempt < PANE_ORDER.length + 1; attempt++) {
    await Bun.sleep(30);
    const frame = await captureFrame(setup);
    if (frame.includes(marker)) return frame;
    setup.mockInput.pressTab();
  }
  return waitForText(setup, marker);
}

export async function goToFindings(setup: Setup): Promise<string> {
  return focusPane(setup, "findings");
}
