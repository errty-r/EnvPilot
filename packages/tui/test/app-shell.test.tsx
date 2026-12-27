import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { CliRenderEvents } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import type { EngineClient } from "@envpilot/engine";
import { App } from "../src/app";
import {
  FakeClient,
  buildResult,
  cleanup,
  darkPalette,
  fixtureRoot,
  lightPalette,
  renderApp,
  setups,
  waitForText,
} from "./helpers/app-harness";

afterEach(cleanup);

describe("EnvPilot TUI shell", () => {
  test("lands on the single-screen dashboard with swapped panes and no view switching", async () => {
    const { setup } = await renderApp();
    const frame = await waitForText(setup, "Source coverage");
    expect(frame).toContain("◆ EnvPilot");
    expect(frame).toContain("v0.1.0");
    // Full-bleed chrome: Filter / Status panes and the grid start at column 1.
    expect(frame.split("\n")[0]!.startsWith("╭─ Filter ─")).toBe(true);
    expect(frame).toContain("┬─ Status · ");
    expect(frame).toContain("Sort: name");
    expect(frame).toContain("Visible: 3");
    expect(frame).toContain("● live");
    expect(frame).toContain("1 error");
    expect(frame).toContain("1 warning");
    expect(frame).toContain("0 infos");
    // Five sections, swapped so Variables is top-left and Findings bottom-left.
    const lines = frame.split("\n");
    expect(lines[2]!.startsWith("├─ ▸ 1: [Variables] · 3 ─")).toBe(true);
    expect(lines[2]).toContain("┼─ 2: [Files] · 2 ─");
    expect(frame).toContain("├─ 3: [Source coverage] ─");
    expect(frame).toContain("├─ 4: [Findings] · 2 ─");
    expect(frame).toContain("┼─ 5: [Rules] · 4 ─");
    // Shared single-line grid junctions.
    expect(frame).toContain("┬");
    expect(frame).toContain("├");
    expect(frame).toContain("┼");
    expect(frame).toContain("┤");
    expect(frame).toContain("┴");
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
    // Uniform 1-cell horizontal inset from every pane border.
    expect(frame).toContain("│ VARIABLE");
    expect(frame).not.toContain("│  VARIABLE");
    expect(frame).toContain("│ example");
    expect(frame).toContain("│ .env.example");
    // Shared separators: panes butt together with no blank rows; only the outer
    // bottom border line contains ╰ (all inner vertical separators are single lines).
    expect(lines[2]).toContain("┼─ 2: [Files]");
    expect(lines.filter((line) => line.includes("╰"))).toHaveLength(1);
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
    expect(frame).toContain("├─ ▸ 1: [Variables] · 3 ─");
    expect(frame).toContain("┼─ 2: [Files] · 2 ─");
    expect(frame).toContain("├─ 3: [Source coverage] ─");
    expect(frame).toContain("├─ 4: [Findings] · 2 ─");
    expect(frame).toContain("┼─ 5: [Rules] · 4 ─");
    // Compact two-column coverage keeps every source visible even on 24 rows.
    expect(frame).toContain("dockerfile");
    expect(frame).toContain("example");
    expect(frame).toContain("1/3");
    expect(frame).toContain("╭─ Filter ─");
    expect(frame).toContain("┬─ Status · ");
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

  test("footer hints stay centered on wide terminals and in overlays", async () => {
    const width = 154;
    const { setup } = await renderApp({ width, height: 40 });
    const frame = await waitForText(setup, "Source coverage");
    const footer = frame.split("\n").find((line) => line.includes("◆ EnvPilot v0.1.0"))!;
    const start = footer.indexOf("↑↓ move");
    const end = footer.indexOf("q quit") + "q quit".length;
    expect(Math.abs((start + end) / 2 - width / 2)).toBeLessThanOrEqual(2);
    expect(start).toBeGreaterThan(footer.indexOf("◆ EnvPilot v0.1.0") + 16);

    setup.mockInput.pressKey("F1");
    const help = await waitForText(setup, "Keyboard shortcuts");
    const helpFooter = help.split("\n").find((line) => line.includes("◆ EnvPilot v0.1.0"))!;
    const helpStart = helpFooter.indexOf("? / Esc");
    const helpEnd = helpFooter.indexOf("q quit") + "q quit".length;
    expect(Math.abs((helpStart + helpEnd) / 2 - width / 2)).toBeLessThanOrEqual(2);
    expect(helpStart).toBeGreaterThan(helpFooter.indexOf("◆ EnvPilot v0.1.0") + 16);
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
    expect(straightFrame).toContain("├─ ▸ 1: [Variables] · 3 ─");
    expect(straightFrame).toContain("┼─ 2: [Files] · 2 ─");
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
    expect(help).toContain("Palette (rule help)");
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
        line.spans.some(
          (span) => span.bg.a > 0.9 && span.bg.r > 0.95 && span.bg.g > 0.95 && span.bg.b > 0.95,
        ),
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
