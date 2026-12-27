import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { resolve } from "node:path";
import { CliRenderEvents } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import type { AnalysisResult, EngineClient, Fix, FixApplyResult, VariableReport } from "@envpilot/engine";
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

const addFix: Fix = {
  id: "fix-add-node-env",
  rule: "missing-local",
  title: "Add `NODE_ENV` to .env.local",
  file: ".env.local",
  safety: "safe",
  edits: [{ start: 0, end: 0, newText: "NODE_ENV=development\n" }],
};

function variable(name: string, presence: VariableReport["presence"], type: VariableReport["valueType"]): VariableReport {
  return {
    name,
    valueType: type,
    typeSource: "inferred",
    occurrences: [
      { file: ".env.example", line: 1, column: 1, source: "example", envFile: "example", value: "3000", valueState: "value", secret: false },
    ],
    reads: [{ file: "src/app.ts", line: 1, column: 10, source: "process.env" }],
    presence,
  };
}

function sampleResult(): AnalysisResult {
  return {
    protocolVersion: 1,
    engineVersion: "0.1.0",
    root: fixtureRoot,
    summary: {
      errors: 1,
      warnings: 1,
      infos: 0,
      variables: 3,
      files: 2,
      reads: 3,
      fixes: 1,
      dynamicAccess: 0,
    },
    findings: [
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
    ],
    variables: [
      variable("NODE_ENV", { example: true, local: false, ci: false, compose: false, code: true }, { enum: ["development", "test", "production"] }),
      variable("PORT", { example: true, local: true, ci: false, compose: false, code: true }, "port"),
      variable("UNUSED_KEY", { example: true, local: false, ci: false, compose: false, code: false }, "string"),
    ],
    files: [
      { path: ".env.example", kind: "dotenv-example", gitIgnored: false, gitTracked: true },
      { path: ".env.local", kind: "dotenv-local", gitIgnored: true, gitTracked: false },
    ],
    fixes: [addFix],
    dynamicAccess: [],
  };
}

class FakeClient {
  result: AnalysisResult;
  applied: Array<{ root: string; ids: string[]; backup: boolean }> = [];
  watchers = new Set<(payload: unknown) => void>();
  analyzeError: Error | null = null;
  applyError: Error | null = null;

  constructor(result: AnalysisResult) {
    this.result = result;
  }

  initialize = async () => ({ protocolVersion: 1, engineVersion: "0.1.0", capabilities: { watch: true, fixApply: true } });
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
    const next: AnalysisResult = {
      ...this.result,
      findings: this.result.findings.filter((f) => !ids.includes(f.fixId ?? "")),
      fixes: this.result.fixes.filter((f) => !ids.includes(f.id)),
      summary: { ...this.result.summary, warnings: 0, fixes: 0 },
    };
    this.result = next;
    return {
      outcome: { applied: ids.length, files: [".env.local"], backupDir: "/tmp/envpilot-backup", errors: [] },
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

afterEach(async () => {
  for (const setup of setups.splice(0)) {
    await setup.dispose();
  }
});

interface RenderOptions {
  width?: number;
  height?: number;
  ui?: Partial<UiConfig>;
  result?: AnalysisResult;
}

async function renderApp(options: RenderOptions = {}) {
  const fake = new FakeClient(options.result ?? sampleResult());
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
      configPath="/tmp/envpilot-config.toml"
      warnings={[]}
      onQuit={() => {}}
    />,
    { width: options.width ?? 100, height: options.height ?? 30 },
  );
  setups.push(setup);
  return { setup, fake };
}

async function waitForText(setup: Setup, text: string): Promise<string> {
  // Let React flush updates triggered by key presses (the test renderer does not
  // wrap them in act), then check the current frame before waiting for a new one.
  await Bun.sleep(25);
  const current = setup.captureCharFrame();
  if (current.includes(text)) return current;
  return setup.waitForFrame((frame) => frame.includes(text));
}

describe("EnvPilot TUI", () => {
  test("renders a polished English overview with summary, findings and footer", async () => {
    const { setup } = await renderApp();
    const frame = await waitForText(setup, "Findings · 2");
    expect(frame).toContain("◆ EnvPilot");
    expect(frame).toContain("v0.1.0");
    expect(frame).toContain("1 error");
    expect(frame).toContain("1 warning");
    expect(frame).toContain("0 infos");
    expect(frame).toContain("3 variables");
    expect(frame).toContain("2 files");
    expect(frame).toContain("1 fix");
    expect(frame).toContain("invalid-format");
    expect(frame).toContain("NODE_ENV");
    expect(frame).toContain("RULE");
    expect(frame).toContain("VARIABLE");
    expect(frame).toContain("LOCATION");
    expect(frame).toContain("Finding");
    expect(frame).toContain("Add `NODE_ENV` to .env.local");
    expect(frame).toMatch(/[╭┌]/);
    expect(frame).toContain("↑↓ move");
    expect(frame).toContain("? help");
    expect(frame).toContain("Midnight · rounded · bg on");
    expect(frame).not.toMatch(/[А-Яа-яЁё]/);
  });

  test("uses rounded borders by default and straight borders when configured", async () => {
    const rounded = await renderApp({ ui: { border: "rounded" } });
    const roundedFrame = await waitForText(rounded.setup, "Findings · 2");
    expect(roundedFrame).toContain("╭");
    expect(roundedFrame).toContain("╮");
    expect(roundedFrame).not.toContain("┌");

    const straight = await renderApp({ ui: { border: "straight" } });
    const straightFrame = await waitForText(straight.setup, "Findings · 2");
    expect(straightFrame).toContain("┌");
    expect(straightFrame).toContain("┐");
    expect(straightFrame).not.toContain("╭");
    expect(straightFrame).toContain("Midnight · straight · bg on");
  });

  test("s toggles border style and b toggles background", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Findings · 2");
    setup.mockInput.pressKey("s");
    const straight = await waitForText(setup, "Border: straight");
    expect(straight).toContain("┌");
    expect(straight).toContain("Midnight · straight · bg on");

    setup.mockInput.pressKey("s");
    const rounded = await waitForText(setup, "Midnight · rounded");
    expect(rounded).toContain("╭");

    setup.mockInput.pressKey("b");
    const transparent = await waitForText(setup, "Background: off (transparent terminal)");
    expect(transparent).toContain("Midnight · rounded · bg off");
  });

  test("t switches to the next theme and shows it in the footer", async () => {
    const { setup } = await renderApp({ ui: { theme: "system" } });
    await waitForText(setup, "Findings · 2");
    setup.mockInput.pressKey("t");
    const frame = await waitForText(setup, "Theme: Midnight");
    expect(frame).toContain("Midnight · rounded · bg on");
  });

  test("help overlay lists shortcuts and closes with Escape", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Findings · 2");
    setup.mockInput.pressKey("?");
    const help = await waitForText(setup, "Keyboard shortcuts");
    expect(help).toContain("Next theme");
    expect(help).toContain("Toggle background");
    expect(help).toContain("Toggle border style");
    expect(help).toContain("Open fix confirmation");
    expect(help).toContain("Switch view");
    expect(help).toContain("Cycle severity filter");
    expect(help).toContain("close help");

    setup.mockInput.pressEscape();
    await Bun.sleep(25);
    const afterEscape = setup.captureCharFrame();
    const back = afterEscape.includes("Findings · 2") && !afterEscape.includes("Keyboard shortcuts")
      ? afterEscape
      : await setup.waitForFrame(
          (frame) => frame.includes("Findings · 2") && !frame.includes("Keyboard shortcuts"),
        );
    expect(back).not.toContain("Keyboard shortcuts");
  });

  test("shows a minimum-size message and recovers after resize", async () => {
    const { setup } = await renderApp({ width: 56, height: 14 });
    const small = await waitForText(setup, "Terminal too small");
    expect(small).toContain("at least 64 × 18");
    expect(small).toContain("q quit");

    setup.resize(100, 30);
    const restored = await waitForText(setup, "Findings · 2");
    expect(restored).not.toContain("Terminal too small");
  });

  test("transparent mode paints no cell backgrounds at all", async () => {
    const { setup } = await renderApp({ ui: { background: false } });
    const frame = await waitForText(setup, "Findings · 2");
    expect(frame).toContain("Midnight · rounded · bg off");
    const spans = setup.captureSpans();
    const opaqueBackgrounds = spans.lines
      .flatMap((line) => line.spans)
      .filter((span) => span.text.length > 0 && span.bg.a > 0);
    expect(opaqueBackgrounds).toHaveLength(0);
  });

  test("normal mode does paint backgrounds", async () => {
    const { setup } = await renderApp({ ui: { background: true } });
    await waitForText(setup, "Findings · 2");
    const spans = setup.captureSpans();
    const opaqueBackgrounds = spans.lines
      .flatMap((line) => line.spans)
      .filter((span) => span.text.length > 0 && span.bg.a > 0);
    expect(opaqueBackgrounds.length).toBeGreaterThan(0);
  });

  test("system theme follows the terminal palette events", async () => {
    const { setup } = await renderApp({ ui: { theme: "system", background: true } });
    await waitForText(setup, "Findings · 2");

    await act(async () => {
      setup.renderer.emit(CliRenderEvents.PALETTE, lightPalette);
    });
    const light = await waitForText(setup, "System (light)");
    expect(light).toContain("System (light) · rounded · bg on");
    const lightSpans = setup.captureSpans();
    const hasWhiteBackground = lightSpans.lines.some((line) =>
      line.spans.some((span) => span.bg.a > 0.9 && span.bg.r > 0.98 && span.bg.g > 0.98 && span.bg.b > 0.98),
    );
    expect(hasWhiteBackground).toBe(true);

    await act(async () => {
      setup.renderer.emit(CliRenderEvents.PALETTE, darkPalette);
    });
    const dark = await waitForText(setup, "System (dark)");
    expect(dark).toContain("System (dark) · rounded · bg on");
    const darkSpans = setup.captureSpans();
    const hasTerminalBackground = darkSpans.lines.some((line) =>
      line.spans.some(
        (span) => span.bg.a > 0.9 && Math.abs(span.bg.r - 16 / 255) < 0.02 && Math.abs(span.bg.b - 32 / 255) < 0.02,
      ),
    );
    expect(hasTerminalBackground).toBe(true);
  });

  test("Tab opens the variables matrix with presence indicators", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Findings · 2");
    setup.mockInput.pressTab();
    const variables = await waitForText(setup, "Variables · 3");
    expect(variables).toContain("EX LC CI CM CD");
    expect(variables).toContain("NODE_ENV");
    expect(variables).toContain("UNUSED_KEY");
    expect(variables).toContain("Presence:");
    expect(variables).toContain("Declarations (1)");
  });

  test("fix confirmation applies the fix and refreshes the view", async () => {
    const { setup, fake } = await renderApp();
    await waitForText(setup, "Findings · 2");
    setup.mockInput.pressEnter();
    const dialog = await waitForText(setup, "Confirm fix");
    expect(dialog).toContain("Apply this fix?");
    expect(dialog).toContain("[y] Apply");
    expect(dialog).toContain("[n] Cancel");

    setup.mockInput.pressKey("y");
    const applied = await waitForText(setup, "Applied: .env.local");
    expect(applied).toContain("backup created");
    expect(fake.applied).toEqual([{ root: fixtureRoot, ids: [addFix.id], backup: true }]);
  });

  test("designed empty state when there are no findings", async () => {
    const empty = sampleResult();
    empty.findings = [];
    empty.fixes = [];
    empty.summary = { ...empty.summary, errors: 0, warnings: 0, fixes: 0 };
    const { setup } = await renderApp({ result: empty });
    const frame = await waitForText(setup, "No findings");
    expect(frame).toContain("Configuration looks healthy");
    expect(frame).toContain("Findings · 0");
  });

  test("designed error state when the engine cannot start", async () => {
    const fake = new FakeClient(sampleResult());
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
      { width: 100, height: 30 },
    );
    setups.push(setup);
    const frame = await waitForText(setup, "Could not start the analysis engine");
    expect(frame).toContain("engine exploded");
    expect(frame).toContain("r retry");
    expect(frame).toContain("q quit");
  });
});
