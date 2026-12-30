import { afterEach, describe, expect, test } from "bun:test";
import {
  baseFindings,
  buildResult,
  cleanup,
  focusPane,
  goToFindings,
  renderApp,
  waitForText,
} from "./helpers/app-harness";

afterEach(cleanup);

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

  test("? opens keyboard shortcuts from every pane; rule help lives in the palette", async () => {
    const { setup } = await renderApp();
    await waitForText(setup, "Source coverage");
    await focusPane(setup, "findings");
    setup.mockInput.pressKey("?");
    const help = await waitForText(setup, "Keyboard shortcuts");
    expect(help).toContain("Focus pane by number");
    expect(help).toContain("Palette (rule help)");
    expect(help).not.toContain("Rule help ·");
    expect(help).toContain("Esc or ? — close help");
    setup.mockInput.pressEscape();
    const closedHelp = await waitForText(setup, "Source coverage");
    expect(closedHelp).not.toContain("Keyboard shortcuts");

    // Variables and Rules must open the same shortcuts overlay, not a rule popup.
    await focusPane(setup, "variables");
    setup.mockInput.pressKey("?");
    const variablesHelp = await waitForText(setup, "Keyboard shortcuts");
    expect(variablesHelp).not.toContain("Rule help ·");
    setup.mockInput.pressEscape();
    await waitForText(setup, "Source coverage");

    await focusPane(setup, "rules");
    setup.mockInput.pressKey("?");
    const rulesHelp = await waitForText(setup, "Keyboard shortcuts");
    expect(rulesHelp).not.toContain("Rule help ·");
    setup.mockInput.pressEscape();
    await waitForText(setup, "Source coverage");

    await focusPane(setup, "files");
    setup.mockInput.pressKey("?");
    const filesHelp = await waitForText(setup, "Keyboard shortcuts");
    expect(filesHelp).not.toContain("Rule help ·");
    setup.mockInput.pressEscape();
    await waitForText(setup, "Source coverage");

    await focusPane(setup, "coverage");
    setup.mockInput.pressKey("?");
    const coverageHelp = await waitForText(setup, "Keyboard shortcuts");
    expect(coverageHelp).not.toContain("Rule help ·");
    setup.mockInput.pressEscape();
    await Bun.sleep(30);

    // Rule documentation is available from the command palette as a detail overlay.
    await focusPane(setup, "findings");
    setup.mockInput.pressKey(":");
    await waitForText(setup, "Command palette");
    await setup.mockInput.typeText("rule help");
    const palette = await waitForText(setup, "Rule help for selection");
    expect(palette).not.toMatch(/Rule help for selection\s+\?/);
    setup.mockInput.pressEnter();
    const ruleHelp = await waitForText(setup, "Rule help · invalid-format");
    expect(ruleHelp).toContain("Invalid value format");
    expect(ruleHelp).toContain("types");
    expect(ruleHelp).toContain("default severity: error");
    expect(ruleHelp).toContain("A value does not match the variable's type.");
    expect(ruleHelp).toContain('ignore = ["invalid-format"]');
    expect(ruleHelp).toContain("Esc close");

    // ? / F1 inside a details overlay switch to keyboard shortcuts; Esc returns to the dashboard.
    setup.mockInput.pressKey("?");
    await waitForText(setup, "Keyboard shortcuts");
    setup.mockInput.pressEscape();
    const afterHelp = await waitForText(setup, "Source coverage");
    expect(afterHelp).not.toContain("Keyboard shortcuts");
    expect(afterHelp).not.toContain("Rule help · invalid-format");
    expect(afterHelp).toContain("4: [Findings]");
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
    const back = await waitForText(setup, "Source coverage");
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
    expect(initial).toContain("│ 1–");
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
