import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, run, tempDir } from "./helpers/cli";

describe("envpilot CLI", () => {
  test("agent instructions prints or writes a managed AGENTS.md block", async () => {
    const temp = tempDir("envpilot-cli-agent-");
    const printed = await run(["agent", "instructions", temp]);
    expect(printed.code).toBe(0);
    expect(printed.stdout).toContain("envpilot context . --json");
    expect(printed.stdout).toContain("envpilot mcp .");
    expect(existsSync(join(temp, "AGENTS.md"))).toBe(false);

    writeFileSync(join(temp, "AGENTS.md"), "# Project notes\n\nKeep me.\n");
    const written = await run(["agent", "instructions", temp, "--write"]);
    expect(written.code).toBe(0);
    let text = readFileSync(join(temp, "AGENTS.md"), "utf8");
    expect(text).toContain("# Project notes");
    expect(text).toContain("Keep me.");
    expect(text).toContain("<!-- envpilot:agent-instructions:start -->");
    expect(text).toContain("envpilot check . --format json");

    const again = await run(["agent", "instructions", temp, "--write"]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("already contains");
    text = readFileSync(join(temp, "AGENTS.md"), "utf8");
    expect(text.match(/envpilot:agent-instructions:start/g)?.length).toBe(1);
  });

  test("ignore appends an entry to envpilot.toml and suppresses the finding", async () => {
    const temp = copyFixture();
    const res = await run(["ignore", "invalid-format:PORT", temp, "--json"]);
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.added).toBe(true);
    expect(parsed.entry).toBe("invalid-format:PORT");
    expect(parsed.file).toBe("envpilot.toml");
    expect(readFileSync(join(temp, "envpilot.toml"), "utf8")).toContain("invalid-format:PORT");
    const check = await run(["check", temp, "--format", "json", "--fail-on", "never"]);
    expect(JSON.parse(check.stdout).summary.errors).toBe(0);
    const again = await run(["ignore", "invalid-format:PORT", temp, "--json"]);
    expect(JSON.parse(again.stdout).added).toBe(false);
  });

  test("sync rejects paths outside the project root", async () => {
    const temp = copyFixture();
    const res = await run(["sync", temp, "--to", "../outside.env"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("inside the project root");
  });

  test("ignore rejects unknown rule ids", async () => {
    const temp = copyFixture();
    const res = await run(["ignore", "not-a-rule", temp]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown rule");
    expect(existsSync(join(temp, "envpilot.toml"))).toBe(false);
  });
});
