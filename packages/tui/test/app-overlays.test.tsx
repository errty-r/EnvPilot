import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, renderApp, tempDirs, waitForText } from "./helpers/app-harness";

afterEach(cleanup);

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
    const closed = await waitForText(setup, "Source coverage");
    expect(closed).not.toContain("Command palette");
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
    const { setup } = await renderApp({
      ui: { theme: "midnight", border: "rounded", background: true },
    });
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
