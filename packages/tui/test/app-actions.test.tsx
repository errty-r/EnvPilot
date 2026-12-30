import { afterEach, describe, expect, test } from "bun:test";
import {
  addFix,
  buildResult,
  captureFrame,
  cleanup,
  fixtureRoot,
  focusPane,
  goToFindings,
  renderApp,
  waitForText,
} from "./helpers/app-harness";

afterEach(cleanup);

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

  test("project doctor is available from the palette and shows diagnostics", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("doctor");
    await waitForText(setup, "Run project doctor");
    setup.mockInput.pressEnter();
    const doctor = await waitForText(setup, "Project doctor");
    expect(doctor).toContain("Project configuration looks healthy");
    expect(doctor).toContain("envpilot-engine v0.1.0");
    expect(doctor).toContain("0 errors, 0 warnings, 0 infos");
    setup.mockInput.pressEscape();
    await waitForText(setup, "Source coverage");
    expect(await captureFrame(setup)).not.toContain("Project doctor");
  });

  test("generate previews additions and writes after confirmation", async () => {
    const { setup, fake } = await renderApp();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("preview .env.example");
    await waitForText(setup, "Preview .env.example additions");
    setup.mockInput.pressEnter();
    const preview = await waitForText(setup, "Generate · .env.example");
    expect(preview).toContain("MISSING_VAR=");
    expect(preview).toContain("Preview only.");
    expect(fake.generationCalls).toEqual([{ root: fixtureRoot, write: false }]);
    setup.mockInput.pressEscape();
    await waitForText(setup, "Source coverage");

    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("add missing keys");
    await waitForText(setup, "Add missing keys to .env.example");
    setup.mockInput.pressEnter();
    const confirm = await waitForText(setup, "[y] Add");
    expect(confirm).toContain("Generate · .env.example");
    expect(confirm).toContain("MISSING_VAR=");
    setup.mockInput.pressKey("y");
    const applied = await waitForText(setup, "Added 1 key to .env.example");
    expect(applied).toContain("backup created");
    expect(fake.generationCalls).toEqual([
      { root: fixtureRoot, write: false },
      { root: fixtureRoot, write: false },
      { root: fixtureRoot, write: true },
    ]);
  });

  test("unused-example has no destructive fix action in the TUI", async () => {
    const unused = {
      rule: "unused-example",
      severity: "warning" as const,
      message: "`UNUSED_KEY` is declared in .env.example but never read",
      variable: "UNUSED_KEY",
      file: ".env.example",
      line: 2,
      source: "example",
    };
    const { setup } = await renderApp({ result: buildResult([unused], []) });
    await waitForText(setup, "Source coverage");
    await goToFindings(setup);
    setup.mockInput.pressEnter();
    const detail = await waitForText(setup, "Finding · unused-example");
    expect(detail).not.toContain("Confirm fix");
    expect(detail).not.toContain("Fix ·");
    setup.mockInput.pressEscape();
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("a");
    const notice = await waitForText(setup, "No safe fixes to apply");
    expect(notice).not.toContain("Apply 1 fix?");
  });

  test("designed empty state when there are no findings", async () => {
    const empty = { ...buildResult([], []), variables: [], files: [] };
    const { setup } = await renderApp({ result: empty });
    await waitForText(setup, "Source coverage");
    setup.mockInput.pressKey("2"); // inert: no view switching
    const frame = await waitForText(setup, "No findings");
    expect(frame).toContain("│ ✓ No findings · Configuration looks healthy");
    expect(frame).toContain("│ none");
    expect(frame).toContain("4: [Findings] · 0");
  });
});
