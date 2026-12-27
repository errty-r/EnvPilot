import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CliRenderEvents } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import type {
  AnalysisResult,
  EngineClient,
  Finding,
  Fix,
  FixApplyResult,
  IgnoreResult,
  RuleInfo,
  Summary,
  VariableReport,
} from "@envpilot/engine";
import type { TerminalPalette, UiConfig } from "@envpilot/config";
import { App } from "../src/app";

const fixtureRoot = resolve(import.meta.dir, "..", "..", "..", "fixtures", "basic");

const lightPalette: TerminalPalette = {
  defaultBackground: "#ffffff",
  defaultForeground: "#1f2328",
  palette: ["#ffffff", "#cf222e", "#116329", "#9a6700", "#0969da", "#8250df", "#1b7c83", "#1f2328"],
};
const darkPalette: TerminalPalette = {
  defaultBackground: "#101820",
  defaultForeground: "#e6edf3",
  palette: ["#101820", "#ff5555", "#50fa7b", "#f1fa8c", "#6272a4", "#ff79c6", "#8be9fd", "#f8f8f2"],
};

const RULE_CATALOG: RuleInfo[] = [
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

const addFix: Fix = {
  id: "fix-add-node-env",
  rule: "missing-local",
  title: "Add `NODE_ENV` to .env.local",
  file: ".env.local",
  safety: "safe",
  edits: [{ start: 0, end: 0, newText: "NODE_ENV=development\n" }],
};

function variable(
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

const baseFindings: Finding[] = [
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

function buildResult(findings: Finding[] = baseFindings, fixes: Fix[] = [addFix]): AnalysisResult {
  const count = (severity: Finding["severity"]) => findings.filter((f) => f.severity === severity).length;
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
      variable("NODE_ENV", { example: true, local: false, ci: false, compose: false, code: true }, {
        enum: ["development", "test", "production"],
      }),
      variable("PORT", { example: true, local: true, ci: false, compose: false, code: true }, "port"),
      variable("UNUSED_KEY", { example: true, local: false, ci: false, compose: false, code: false }, "string"),
    ],
    files: [
      { path: ".env.example", kind: "dotenv-example", gitIgnored: false, gitTracked: true },
      { path: ".env.local", kind: "dotenv-local", gitIgnored: true, gitTracked: false },
    ],
    fixes,
    dynamicAccess: [],
  };
}

class FakeClient {
  result: AnalysisResult;
  applied: Array<{ root: string; ids: string[]; backup: boolean }> = [];
  ignored: Array<{ root: string; rule: string; variable?: string }> = [];
  watchers = new Set<(payload: unknown) => void>();
  analyzeError: Error | null = null;
  applyError: Error | null = null;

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
      outcome: { applied: ids.length, files: [".env.local"], backupDir: "/tmp/envpilot-backup", errors: [] },
      result: next,
    };
  };
  ignoreRule = async (root: string, rule: string, variable?: string): Promise<IgnoreResult> => {
    this.ignored.push({ root, rule, variable });
    const next = buildResult(
      this.result.findings.filter(
        (f) => !(f.rule === rule && (variable === undefined || f.variable === variable)),
      ),
      this.result.fixes,
    );
    this.result = next;
    return {
      file: "envpilot.toml",
      entry: variable ? `${rule}:${variable}` : rule,
      added: true,
      result: next,
    };
  };
  emit(result: AnalysisResult) {
    this.result = result;
    for (const watcher of this.watchers) watcher(result);
  }
}

type Setup = Awaited<ReturnType<typeof testRender>>;
const setups: Setup[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const setup of setups.splice(0)) {
    await setup.dispose();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface RenderOptions {
  width?: number;
  height?: number;
  ui?: Partial<UiConfig>;
  result?: AnalysisResult;
  configPath?: string;
}

async function renderApp(options: RenderOptions = {}) {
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

async function waitForText(setup: Setup, text: string): Promise<string> {
  await Bun.sleep(30);
  const current = setup.captureCharFrame();
  if (current.includes(text)) return current;
  return setup.waitForFrame((frame) => frame.includes(text));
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
async function focusPane(setup: Setup, pane: PaneName): Promise<string> {
  const { num, label } = PANE_TITLES[pane];
  const marker = `▸ ${num}: [${label}]`;
  for (let attempt = 0; attempt < PANE_ORDER.length + 1; attempt++) {
    await Bun.sleep(30);
    const frame = setup.captureCharFrame();
    if (frame.includes(marker)) return frame;
    setup.mockInput.pressTab();
  }
  return waitForText(setup, marker);
}

async function goToFindings(setup: Setup): Promise<string> {
  return focusPane(setup, "findings");
}

describe("EnvPilot TUI shell", () => {
  test("lands on the single-screen dashboard with swapped panes and no view switching", async () => {
    const { setup } = await renderApp();
    const frame = await waitForText(setup, "Source coverage");
    expect(frame).toContain("◆ EnvPilot");
    expect(frame).toContain("v0.1.0");
    // Full-bleed chrome: Filter / Status panes and the grid start at column 1.
    expect(frame.split("\n")[0]!.startsWith("╭─ Filter ─")).toBe(true);
    expect(frame).toContain("╭─ Status · ");
    expect(frame).toContain("Sort: name");
    expect(frame).toContain("Visible: 3");
    expect(frame).toContain("● live");
    expect(frame).toContain("1 error");
    expect(frame).toContain("1 warning");
    expect(frame).toContain("0 infos");
    // Five sections, swapped so Variables is top-left and Findings bottom-left.
    const lines = frame.split("\n");
    expect(lines[3]!.startsWith("╭─ ▸ 1: [Variables] · 3 ─")).toBe(true);
    expect(lines[3]).toContain("╮╭─ 2: [Files] · 2 ─");
    expect(frame).toContain("╭─ 3: [Source coverage] ─");
    expect(frame).toContain("╭─ 4: [Findings] · 2 ─");
    expect(frame).toContain("╭─ 5: [Rules] · 4 ─");
    expect((frame.match(/╭/g) ?? []).length).toBeGreaterThanOrEqual(7);
    // No separate Search window and no leftover view screens/tabs.
    expect(frame).not.toContain("[Search]");
    expect(frame).not.toContain("[Details]");
    expect(frame).not.toContain("Search findings, files, rules, variables…");
    expect(frame).toContain("invalid-format");
    expect(frame).toContain("missing-local");
    expect(frame).toContain("weak-default");
    expect(frame).toContain(".env.example");
    expect(frame).toContain(".env.local");
    expect(frame).toContain("UNUSED_KEY");
    expect(frame).toContain("EX LC CI CM CD DF");
    // Zero gaps between sections: top-row panes butt together and no blank rows.
    expect(lines[2]).toContain("╯╰");
    expect(lines[3]).toContain("╮╭");
    expect(lines.slice(0, -1).every((line) => line.trim().length > 0)).toBe(true);
    expect(frame).toContain("↑↓ move");
    expect(frame).toContain("Tab pane");
    expect(frame).toContain(": commands");
    expect(frame).toContain("? help");
    expect(frame).toContain("Midnight · rounded · bg on");
    // Footer hints sit in the center between brand and right status.
    const footerLine = lines.find((line) => line.includes("◆ EnvPilot v0.1.0"))!;
    const hintStart = footerLine.indexOf("↑↓ move");
    const hintEnd = footerLine.indexOf("q quit") + "q quit".length;
    expect(Math.abs((hintStart + hintEnd) / 2 - 50)).toBeLessThanOrEqual(1);
    expect(frame).not.toMatch(/[А-Яа-яЁё]/);
  });

  test("80x24 keeps the full dashboard with compact coverage and Filter/Status panes", async () => {
    const { setup } = await renderApp({ width: 80, height: 24 });
    const frame = await waitForText(setup, "Source coverage");
    expect(frame).not.toContain("Terminal too small");
    expect(frame).toContain("╭─ ▸ 1: [Variables] · 3 ─");
    expect(frame).toContain("╭─ 2: [Files] · 2 ─");
    expect(frame).toContain("╭─ 3: [Source coverage] ─");
    expect(frame).toContain("╭─ 4: [Findings] · 2 ─");
    expect(frame).toContain("╭─ 5: [Rules] · 4 ─");
    // Compact two-column coverage keeps every source visible even on 24 rows.
    expect(frame).toContain("dockerfile");
    expect(frame).toContain("example");
    expect(frame).toContain("1/3");
    expect(frame).toContain("╭─ Filter ─");
    expect(frame).toContain("╭─ Status · ");
    expect(frame).toContain("◆ EnvPilot v0.1.0");
  });

  test("number keys focus panes and Tab cycles through Source coverage too", async () => {
    const { setup } = await renderApp();
    const start = await waitForText(setup, "Source coverage");
    expect(start).toContain("▸ 1: [Variables]");
    expect(start).toContain("Sort: name");
    expect(start).toContain("Visible: 3");

    // Numbers map to the pane labels: 1 Variables, 2 Files, 3 Coverage, 4 Findings, 5 Rules.
    setup.mockInput.pressKey("4");
    const findings = await waitForText(setup, "▸ 4: [Findings]");
    expect(findings).toContain("Sort: severity");
    expect(findings).toContain("Visible: 2");
    expect(findings).toContain("╭─ Filter ─");
    expect(findings).not.toContain("2: [Details]");

    setup.mockInput.pressKey("3");
    const coverage = await waitForText(setup, "▸ 3: [Source coverage]");
    expect(coverage).toContain("Sort: —");
    expect(coverage).toContain("Visible: 6");
    // Coverage is informational: arrows/sort keys do not move off it or crash.
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressKey("o");
    await Bun.sleep(30);
    const stillCoverage = setup.captureCharFrame();
    expect(stillCoverage).toContain("▸ 3: [Source coverage]");
    expect(stillCoverage).toContain("Sort: —");

    setup.mockInput.pressKey("1");
    const variables = await waitForText(setup, "▸ 1: [Variables]");
    expect(variables).toContain("Sort: name");
    setup.mockInput.pressKey("2");
    const files = await waitForText(setup, "▸ 2: [Files]");
    expect(files).toContain("Sort: severity");
    expect(files).toContain("Visible: 2");
    setup.mockInput.pressKey("5");
    const rules = await waitForText(setup, "▸ 5: [Rules]");
    expect(rules).toContain("Sort: count");
    expect(rules).toContain("Visible: 4");

    // Tab follows the same 1→5 order, including Source coverage.
    setup.mockInput.pressTab();
    const wrapped = await waitForText(setup, "▸ 1: [Variables]");
    expect(wrapped).toContain("Sort: name");
    setup.mockInput.pressTab();
    await waitForText(setup, "▸ 2: [Files]");
    setup.mockInput.pressTab();
    const coverageTab = await waitForText(setup, "▸ 3: [Source coverage]");
    expect(coverageTab).toContain("Visible: 6");
    setup.mockInput.pressTab();
    await waitForText(setup, "▸ 4: [Findings]");
    setup.mockInput.pressTab();
    await waitForText(setup, "▸ 5: [Rules]");
  });

  test("uses rounded borders by default and straight borders when configured", async () => {
    const rounded = await renderApp({ ui: { border: "rounded" } });
    const roundedFrame = await waitForText(rounded.setup, "Source coverage");
    expect(roundedFrame).toContain("╭");
    expect(roundedFrame).not.toContain("┌");

    const straight = await renderApp({ ui: { border: "straight" } });
    const straightFrame = await waitForText(straight.setup, "Source coverage");
    expect(straightFrame).toContain("┌");
    expect(straightFrame).not.toContain("╭");
    expect(straightFrame).toContain("┌─ ▸ 1: [Variables] · 3 ─");
    expect(straightFrame).toContain("┌─ 2: [Files] · 2 ─");
    expect(straightFrame).toContain("Midnight · straight · bg on");
  });

  test("s toggles border style and b toggles background", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");

    setup.mockInput.pressKey("s");
    const straight = await waitForText(setup, "Border: straight");
    expect(straight).toContain("┌");
    expect(straight).toContain("Midnight · straight · bg on");

    setup.mockInput.pressKey("b");
    const transparent = await waitForText(setup, "Background: off (transparent terminal)");
    expect(transparent).toContain("Midnight · straight · bg off");
  });

  test("t cycles to the next theme and shows it in the footer", async () => {
    const { setup } = await renderApp({ ui: { theme: "system" } });
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("t");
    const frame = await waitForText(setup, "Theme: Midnight");
    expect(frame).toContain("Midnight · rounded · bg on");
  });

  test("F1 opens keyboard shortcuts and Escape closes them", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("F1");
    const help = await waitForText(setup, "Keyboard shortcuts");
    expect(help).toContain("Focus pane by number");
    expect(help).toContain("Focus next pane");
    expect(help).toContain("Cycle severity filter");
    expect(help).toContain("Open fix / details");
    expect(help).toContain("Command palette");
    expect(help).toContain("Next theme");
    expect(help).toContain("Toggle background");
    expect(help).toContain("Toggle border style");
    expect(help).toContain("close help");

    setup.mockInput.pressEscape();
    await Bun.sleep(30);
    const after = setup.captureCharFrame();
    expect(after).not.toContain("Keyboard shortcuts");
    expect(after).toContain("Source coverage");
  });

  test("shows a minimum-size message and recovers after resize", async () => {
    const { setup } = await renderApp({ width: 56, height: 14 });
    const small = await waitForText(setup, "Terminal too small");
    expect(small).toContain("at least 64 × 24");
    expect(small).toContain("q quit");

    setup.resize(100, 32);
    const restored = await waitForText(setup, "Source coverage");
    expect(restored).not.toContain("Terminal too small");
  });

  test("transparent mode paints no cell backgrounds at all", async () => {
    const { setup } = await renderApp({ ui: { background: false } });
    await waitForText(setup, "Source coverage");
    const spans = setup.captureSpans();
    const opaqueBackgrounds = spans.lines
      .flatMap((line) => line.spans)
      .filter((span) => span.text.length > 0 && span.bg.a > 0);
    expect(opaqueBackgrounds).toHaveLength(0);
  });

  test("normal mode does paint backgrounds", async () => {
    const { setup } = await renderApp({ ui: { background: true } });
    await waitForText(setup, "Source coverage");
    const spans = setup.captureSpans();
    const opaqueBackgrounds = spans.lines
      .flatMap((line) => line.spans)
      .filter((span) => span.text.length > 0 && span.bg.a > 0);
    expect(opaqueBackgrounds.length).toBeGreaterThan(0);
  });

  test("system theme follows terminal palette events", async () => {
    const { setup } = await renderApp({ ui: { theme: "system", background: true } });
    await waitForText(setup, "Source coverage");

    await act(async () => {
      setup.renderer.emit(CliRenderEvents.PALETTE, lightPalette);
    });
    const light = await waitForText(setup, "System (light)");
    expect(light).toContain("System (light) · rounded · bg on");
    const lightSpans = setup.captureSpans();
    expect(
      lightSpans.lines.some((line) =>
        line.spans.some((span) => span.bg.a > 0.9 && span.bg.r > 0.95 && span.bg.g > 0.95 && span.bg.b > 0.95),
      ),
    ).toBe(true);

    await act(async () => {
      setup.renderer.emit(CliRenderEvents.PALETTE, darkPalette);
    });
    const dark = await waitForText(setup, "System (dark)");
    expect(dark).toContain("System (dark) · rounded · bg on");
    const darkSpans = setup.captureSpans();
    expect(
      darkSpans.lines.some((line) =>
        line.spans.some(
          (span) => span.bg.a > 0.9 && span.bg.r < 0.2 && span.bg.g < 0.25 && span.bg.b < 0.3,
        ),
      ),
    ).toBe(true);
  });

  test("designed error state when the engine cannot start", async () => {
    const fake = new FakeClient(buildResult());
    fake.analyzeError = new Error("engine exploded");
    const setup = await testRender(
      <App
        root={fixtureRoot}
        client={fake as unknown as EngineClient}
        initialUi={{ theme: "midnight", background: true, border: "rounded" }}
        configPath="/tmp/envpilot-config.toml"
        warnings={[]}
        onQuit={() => {}}
      />,
      { width: 100, height: 32 },
    );
    setups.push(setup);
    const frame = await waitForText(setup, "Could not start the analysis engine");
    expect(frame).toContain("engine exploded");
    expect(frame).toContain("r retry");
    expect(frame).toContain("q quit");
  });
});

describe("views: files, rules and variable filtering", () => {
  test("Files pane Enter filters Findings in place without changing screens", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    const files = await focusPane(setup, "files");
    expect(files).toContain(".env.example");
    expect(files).toContain(".env.local");

    setup.mockInput.pressEnter();
    const findings = await waitForText(setup, "File: .env.example");
    expect(findings).toContain("▸ 4: [Findings]");
    expect(findings).toContain("4: [Findings] · 1");
    expect(findings).toContain("missing-local");
    expect(findings).toContain("NODE_ENV");
    expect(findings).not.toContain("2: [Details]");
    // Still the same single dashboard with all panes visible.
    expect(findings).toContain("1: [Variables]");
    expect(findings).toContain("5: [Rules]");

    setup.mockInput.pressEscape();
    const cleared = await waitForText(setup, "4: [Findings] · 2");
    expect(cleared).not.toContain("File: .env.example");
  });

  test("Rules pane Enter filters Findings in place", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    const rules = await focusPane(setup, "rules");
    expect(rules).toContain("invalid-format");
    expect(rules).toContain("missing-local");
    expect(rules).toContain("weak-default");

    setup.mockInput.pressEnter();
    const findings = await waitForText(setup, "Rule: invalid-format");
    expect(findings).toContain("▸ 4: [Findings]");
    expect(findings).toContain("4: [Findings] · 1");
    expect(findings).toContain("PORT");
    expect(findings).not.toContain("2: [Details]");
    expect(findings).toContain("1: [Variables]");

    setup.mockInput.pressEscape();
    const cleared = await waitForText(setup, "4: [Findings] · 2");
    expect(cleared).not.toContain("Rule: invalid-format");
  });

  test("question mark opens rule help from rules.list and closes with Escape", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await focusPane(setup, "findings");
    setup.mockInput.pressKey("?");
    const help = await waitForText(setup, "Rule help");
    expect(help).toContain("Invalid value format");
    expect(help).toContain("types");
    expect(help).toContain("default severity: error");
    expect(help).toContain("A value does not match the variable's type.");
    expect(help).toContain('ignore = ["invalid-format"]');
    expect(help).toContain("close rule help");

    setup.mockInput.pressEscape();
    await Bun.sleep(30);
    expect(setup.captureCharFrame()).not.toContain("Rule help");
  });

  test("Enter on Variables opens its details overlay and Escape returns to the dashboard", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await focusPane(setup, "variables");
    setup.mockInput.pressEnter();
    const details = await waitForText(setup, "Variable · NODE_ENV");
    expect(details).toContain("Presence");
    expect(details).toContain("Declarations (1)");
    expect(details).toContain("Code reads (1)");
    expect(details).toContain("Findings (1)");
    expect(details).toContain("Esc close");

    setup.mockInput.pressEscape();
    await Bun.sleep(30);
    const back = setup.captureCharFrame();
    expect(back).not.toContain("Variable · NODE_ENV");
    expect(back).toContain("1: [Variables] · 3");
  });

  test("long Findings pane scrolls in place and shows the visible range", async () => {
    const many = Array.from({ length: 24 }, (_, i) => ({
      ...baseFindings[1]!,
      variable: `VAR_${String(i + 1).padStart(2, "0")}`,
      file: ".env.example",
      line: i + 1,
      fixId: undefined,
    }));
    const { setup } = await renderApp({ result: buildResult(many, []) });
    await waitForText(setup, "Source coverage");
    await focusPane(setup, "findings");
    const initial = await waitForText(setup, "of 24 · ↑↓");
    expect(initial).toContain("1–");
    expect(initial).toContain("VAR_01");
    expect(initial).toContain("4: [Findings] · 24");

    for (let i = 0; i < 23; i++) setup.mockInput.pressArrow("down");
    const end = await waitForText(setup, "14–24 of 24 · ↑↓");
    expect(end).toContain("VAR_24");
    expect(end).toContain("4: [Findings] · 24");
  });

  test("slash searches from the Filter pane; Enter applies and Escape clears filters", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);

    setup.mockInput.pressKey("/");
    const active = await waitForText(setup, "Type to search · Enter apply · Esc cancel");
    expect(active).toContain("Filter · search");
    expect(active).toContain("Search: ▌");
    expect(active).toContain("4: [Findings] · 2");
    expect(active).not.toContain("╭─ Search ─");

    await setup.mockInput.typeText("port");
    const filtered = await waitForText(setup, "Search: port▌");
    expect(filtered).toContain("4: [Findings] · 1");
    expect(filtered).toContain("invalid-format");
    expect(filtered).toContain("Matches");
    expect(filtered).toContain("1 finding");
    expect(filtered).toContain("1 file");
    expect(filtered).toContain("1 variable");
    expect(filtered).toContain("1 rule");
    expect(filtered).not.toContain("╭─ Search ─");

    setup.mockInput.pressEnter();
    const applied = await waitForText(setup, 'Search: "port"');
    expect(applied).toContain("4: [Findings] · 1");
    expect(applied).toContain("invalid-format");
    expect(applied).not.toContain("Search: port▌");

    setup.mockInput.pressEscape();
    const cleared = await waitForText(setup, "Filters cleared");
    expect(cleared).toContain("4: [Findings] · 2");
  });

  test("search runs in the Filter/Status panes and filters every dashboard window", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("/");
    const active = await waitForText(setup, "Type to search · Enter apply · Esc cancel");
    expect(active).toContain("Filter · search");
    expect(active).toContain("Search: ▌");

    await setup.mockInput.typeText("port");
    const filtered = await waitForText(setup, "Search: port▌");
    expect(filtered).toContain("Matches");
    expect(filtered).toContain("1 finding");
    expect(filtered).toContain("1 file");
    expect(filtered).toContain("1 variable");
    expect(filtered).toContain("1 rule");
    // All panes stay on screen and reflect the live query.
    expect(filtered).toContain("1: [Variables] · 1");
    expect(filtered).toContain("2: [Files] · 1");
    expect(filtered).toContain("4: [Findings] · 1");
    expect(filtered).toContain("5: [Rules] · 1");
    expect(filtered).toContain("3: [Source coverage]");
    expect(filtered).not.toContain("[Search]");

    setup.mockInput.pressEnter();
    const applied = await waitForText(setup, 'Search: "port"');
    expect(applied).toContain("1: [Variables] · 1");
    expect(applied).not.toContain("Type to search");

    setup.mockInput.pressEscape();
    const cleared = await waitForText(setup, "Filters cleared");
    expect(cleared).toContain("1: [Variables] · 3");
  });

  test("f cycles the Findings severity filter and o sorts the focused pane", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);

    // Default sort is severity: the error comes first and has no automatic fix.
    // Enter opens a read-only details panel instead of a fix dialog.
    setup.mockInput.pressEnter();
    const details = await waitForText(setup, "Finding · invalid-format");
    expect(details).toContain("Context");
    expect(details).toContain("invalid-format");
    expect(details).not.toContain("Confirm fix");
    setup.mockInput.pressEscape();
    await Bun.sleep(30);

    setup.mockInput.pressKey("o");
    const sorted = await waitForText(setup, "Sort: file");
    expect(sorted).toContain("Sort: file");

    setup.mockInput.pressKey("o");
    await waitForText(setup, "Sort: rule");

    setup.mockInput.pressKey("f");
    const errorsOnly = await waitForText(setup, "Kind: error");
    expect(errorsOnly).toContain("4: [Findings] · 1");
    expect(errorsOnly).toContain("Sort: rule");

    setup.mockInput.pressKey("f");
    const warningsOnly = await waitForText(setup, "Kind: warning");
    expect(warningsOnly).toContain("4: [Findings] · 1");
  });

});

describe("command palette", () => {
  test("colon opens the palette and filters commands while typing", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey(":");
    const palette = await waitForText(setup, "Command palette");
    expect(palette).toContain("Focus next pane");
    expect(palette).toContain("Open settings & theme picker");
    expect(palette).not.toContain("Go to Findings");
    // Individual themes are NOT palette commands; they live in the Settings picker.
    expect(palette).not.toContain("Theme: Tokyo Night");
    expect(palette).not.toContain("Theme: Dracula");

    await setup.mockInput.typeText("settings");
    const filtered = await waitForText(setup, "Open settings & theme picker");
    expect(filtered).not.toContain("Focus next pane");

    setup.mockInput.pressEnter();
    const settings = await waitForText(setup, "Settings · Theme picker");
    expect(settings).not.toContain("Command palette");
  });

  test("Ctrl+P opens the palette and Escape closes it", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("p", { ctrl: true });
    const palette = await waitForText(setup, "Command palette");
    expect(palette).toContain("Focus next pane");
    setup.mockInput.pressEscape();
    await Bun.sleep(30);
    expect(setup.captureCharFrame()).not.toContain("Command palette");
  });

  test("arrow keys select palette commands", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    // Second command is "Search all panes".
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    const searching = await waitForText(setup, "Filter · search");
    expect(searching).toContain("Search: ▌");
    expect(searching).toContain("Type to search");
  });

});

describe("settings and themes", () => {
  test("settings overlay previews themes live, changes border/background and saves to TOML with s", async () => {
    const dir = mkdtempSync(join(tmpdir(), "envpilot-tui-settings-"));
    tempDirs.push(dir);
    const configPath = join(dir, "config.toml");
    const { setup } = await renderApp({ ui: { theme: "midnight" }, configPath });
    await waitForText(setup, "Source coverage");

    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("settings");
    await waitForText(setup, "Open settings & theme picker");
    setup.mockInput.pressEnter();
    const settings = await waitForText(setup, "Settings · Theme picker");
    expect(settings).toContain("Theme");
    expect(settings).toContain("Border");
    expect(settings).toContain("Background");
    expect(settings).toContain("←→ change");
    expect(settings).toContain("s save");

    // Move to the next theme: Midnight -> Dawn, applied live.
    setup.mockInput.pressArrow("right");
    const dawn = await waitForText(setup, "Dawn");
    expect(dawn).toContain("Dawn");
    const spans = setup.captureSpans();
    expect(
      spans.lines.some((line) =>
        line.spans.some(
          (span) =>
            span.bg.a > 0.9 &&
            Math.abs(span.bg.r - 0xf6 / 255) < 0.02 &&
            Math.abs(span.bg.g - 0xf7 / 255) < 0.02 &&
            Math.abs(span.bg.b - 0xf9 / 255) < 0.02,
        ),
      ),
    ).toBe(true);

    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("right");
    await waitForText(setup, "‹ straight ›");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("right");
    await waitForText(setup, "‹ off ›");

    setup.mockInput.pressKey("s");
    const saved = await waitForText(setup, "Saved settings to");
    expect(saved).not.toContain("Settings · Theme picker");
    const toml = readFileSync(configPath, "utf8");
    expect(toml).toContain('theme = "dawn"');
    expect(toml).toContain("background = false");
    expect(toml).toContain('border = "straight"');
  });

  test("Escape in settings reverts the live preview", async () => {
    const { setup } = await renderApp({ ui: { theme: "midnight", border: "rounded", background: true } });
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("settings");
    await waitForText(setup, "Open settings & theme picker");
    setup.mockInput.pressEnter();
    await waitForText(setup, "Settings · Theme picker");
    setup.mockInput.pressArrow("right");
    await waitForText(setup, "Dawn");
    setup.mockInput.pressEscape();
    const back = await waitForText(setup, "Midnight · rounded · bg on");
    expect(back).not.toContain("Settings · Theme picker");
  });

  test("palette does not list every theme and keeps theme switching in Settings", async () => {
    const { setup } = await renderApp({ ui: { theme: "midnight" } });
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("theme");
    const filtered = await waitForText(setup, "Open settings & theme picker");
    expect(filtered).not.toContain("Tokyo Night");
    expect(filtered).not.toContain("Dracula");
    expect(filtered).not.toContain("Catppuccin");
    expect(filtered).not.toContain("Gruvbox");
    expect(filtered).toContain("Next theme");

    // Enter on the first match opens Settings, where all themes are available.
    setup.mockInput.pressEnter();
    const settings = await waitForText(setup, "Settings · Theme picker");
    expect(settings).toContain("Theme");
  });
});

describe("fixes and context actions", () => {
  test("single fix confirmation applies the fix and refreshes the view", async () => {
    const { setup, fake } = await renderApp();
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);
    setup.mockInput.pressKey("j");
    setup.mockInput.pressEnter();
    const dialog = await waitForText(setup, "Confirm fix");
    expect(dialog).toContain("Apply this fix?");
    expect(dialog).toContain("[y] Apply");
    expect(dialog).toContain("[n] Cancel");
    expect(dialog).toContain("Add `NODE_ENV` to .env.local");

    setup.mockInput.pressKey("y");
    const applied = await waitForText(setup, "Applied: .env.local");
    expect(applied).toContain("backup created");
    expect(fake.applied).toEqual([{ root: fixtureRoot, ids: [addFix.id], backup: true }]);
  });

  test("a opens bulk confirmation for all safe fixes and applies them", async () => {
    const { setup, fake } = await renderApp();
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);
    setup.mockInput.pressKey("a");
    const confirm = await waitForText(setup, "Apply 1 fix?");
    expect(confirm).toContain("Add `NODE_ENV` to .env.local");
    expect(confirm).toContain("A backup of every modified file is created before writing.");
    expect(confirm).toContain("[y] Apply");

    setup.mockInput.pressKey("y");
    const applied = await waitForText(setup, "Applied 1 fix");
    expect(applied).toContain("Applied 1 fix");
    expect(fake.applied).toEqual([{ root: fixtureRoot, ids: [addFix.id], backup: true }]);
  });

  test("Space selects a fix and shows selection state", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);
    setup.mockInput.pressKey("j");
    setup.mockInput.pressKey(" ");
    const selected = await waitForText(setup, "1 fix selected");
    expect(selected).toContain("1 fix selected — press a to apply");
    setup.mockInput.pressKey(" ");
    await waitForText(setup, "Fix selection cleared");
  });

  test("i ignores the selected finding via the engine and refreshes", async () => {
    const { setup, fake } = await renderApp();
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);
    setup.mockInput.pressKey("i");
    const ignored = await waitForText(setup, "Ignored invalid-format:PORT in envpilot.toml");
    expect(ignored).toContain("[Findings] · 1");
    expect(fake.ignored).toEqual([{ root: fixtureRoot, rule: "invalid-format", variable: "PORT" }]);
  });

  test("e on a pane without a file explains that nothing can be opened", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await focusPane(setup, "rules");
    setup.mockInput.pressKey("e");
    const frame = await waitForText(setup, "Nothing to open here");
    expect(frame).toContain("Nothing to open here");
  });

  test("designed empty state when there are no findings", async () => {
    const empty = buildResult([], []);
    const { setup } = await renderApp({ result: empty });
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("2"); // inert: no view switching
    const frame = await waitForText(setup, "No findings");
    expect(frame).toContain("Configuration looks healthy");
    expect(frame).toContain("4: [Findings] · 0");
  });

});
