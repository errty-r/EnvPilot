import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve(import.meta.dir, "..", "src", "index.ts");
const fixture = resolve(import.meta.dir, "..", "..", "..", "fixtures", "basic");
const temps: string[] = [];

function copyFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "envpilot-cli-test-"));
  cpSync(fixture, dir, { recursive: true });
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[], env: Record<string, string | undefined> = {}) {
  const proc = Bun.spawn(["bun", cli, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("envpilot CLI", () => {
  test("check exits 1 on warnings and prints a grouped report", async () => {
    const res = await run(["check", fixture]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("invalid-format");
    expect(res.stdout).toContain(".env.local");
    expect(res.stdout).not.toContain("\u001b[");
  });

  test("check --format json is machine readable and honors --fail-on", async () => {
    const res = await run(["check", fixture, "--format", "json", "--fail-on", "never"]);
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.protocolVersion).toBe(1);
    expect(parsed.summary.errors).toBe(1);
    const strict = await run(["check", fixture, "--format", "json", "--fail-on", "error"]);
    expect(strict.code).toBe(1);
  });

  test("check --format github emits annotations", async () => {
    const res = await run(["check", fixture, "--format", "github"]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("::error ");
    expect(res.stdout).toContain("::warning ");
    expect(res.stdout).toContain("file=.env.local,line=1");
  });

  test("check --format sarif produces valid SARIF", async () => {
    const res = await run(["check", fixture, "--format", "sarif", "--fail-on", "never"]);
    expect(res.code).toBe(0);
    const sarif = JSON.parse(res.stdout);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results.length).toBeGreaterThan(0);
  });

  test("fix without --write only previews", async () => {
    const temp = copyFixture();
    const before = readFileSync(join(temp, ".env.local"), "utf8");
    const res = await run(["fix", temp]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("NODE_ENV=development");
    expect(readFileSync(join(temp, ".env.local"), "utf8")).toBe(before);
  });

  test("fix --write applies fixes and reports remaining findings", async () => {
    const temp = copyFixture();
    const res = await run(["fix", temp, "--write"]);
    expect(res.code).toBe(1); // an invalid port still remains
    expect(res.stdout).toContain("Applied 2 fixes");
    expect(readFileSync(join(temp, ".env.local"), "utf8")).toContain("NODE_ENV=development");
    expect(readFileSync(join(temp, ".env.example"), "utf8")).toContain("MISSING_VAR=");
  });

  test("fix --safe previews and applies only safe fixes", async () => {
    const previewTemp = copyFixture();
    const preview = await run(["fix", previewTemp, "--safe"]);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain("NODE_ENV=development");
    expect(preview.stdout).not.toContain("MISSING_VAR=");
    expect(readFileSync(join(previewTemp, ".env.local"), "utf8")).not.toContain(
      "NODE_ENV=development",
    );

    const temp = copyFixture();
    const res = await run(["fix", temp, "--write", "--safe"]);
    expect(res.stdout).toContain("Applied 1 fix (");
    expect(readFileSync(join(temp, ".env.local"), "utf8")).toContain("NODE_ENV=development");
    expect(readFileSync(join(temp, ".env.example"), "utf8")).not.toContain("MISSING_VAR=");
    expect(res.code).toBe(1); // other non-safe fixes and findings remain
  });

  test("context prints a compact agent brief in text and JSON", async () => {
    const json = await run(["context", fixture, "--json"]);
    expect(json.code).toBe(0);
    const brief = JSON.parse(json.stdout);
    expect(brief.contextVersion).toBe(1);
    expect(brief.examples).toContain(".env.example");
    expect(brief.locals).toContain(".env.local");
    expect(brief.summary.errors).toBe(1);
    expect(
      brief.findings.some(
        (f: { rule: string; fixable: boolean }) => f.rule === "missing-local" && f.fixable,
      ),
    ).toBe(true);
    expect(brief.nextCommands[0]).toMatch(/^envpilot fix .*  # preview$/);
    expect(brief.nextCommands).toContain(`envpilot fix ${brief.root} --write --safe`);
    expect(brief.nextCommands).toContain(`envpilot doctor ${brief.root}`);

    const text = await run(["context", fixture]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("# EnvPilot context");
    expect(text.stdout).toContain("invalid-format");
    expect(text.stdout).toContain("Next commands");
    expect(text.stdout).not.toMatch(/[А-Яа-яЁё]/);
  });

  test("config schema prints a JSON Schema covering project config keys", async () => {
    const res = await run(["config", "schema"]);
    expect(res.code).toBe(0);
    const schema = JSON.parse(res.stdout);
    expect(schema.$schema).toContain("json-schema.org");
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining([
        "types",
        "required",
        "ignore",
        "severity",
        "exclude",
        "projects",
        "compose",
        "ci_required",
        "local_optional",
        "extra_variables",
        "section_aliases",
        "variable_aliases",
      ]),
    );
    const checkedIn = readFileSync(
      join(resolve(import.meta.dir, ".."), "..", "..", "schemas", "envpilot.schema.json"),
      "utf8",
    );
    expect(JSON.parse(res.stdout)).toEqual(JSON.parse(checkedIn));
  });

  test("config validate rejects unknown keys", async () => {
    const temp = copyFixture();
    writeFileSync(join(temp, "envpilot.toml"), 'requred = ["API_URL"]\n');
    const res = await run(["config", "validate", temp]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("requred");
  });

  test("agent instructions prints or writes a managed AGENTS.md block", async () => {
    const temp = mkdtempSync(join(tmpdir(), "envpilot-cli-agent-"));
    temps.push(temp);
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

  test("mcp serves tools over stdio and gates writes", async () => {
    const temp = copyFixture();
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "envpilot_analyze", arguments: {} },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "envpilot_fix", arguments: { write: false } },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "envpilot_generate", arguments: { write: true } },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "envpilot_explain", arguments: { rule: "not-a-rule" } },
      },
    ];
    const proc = Bun.spawn(["bun", cli, "mcp", temp], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, NO_COLOR: "1" },
    });
    proc.stdin.write(`${requests.map((r) => JSON.stringify(r)).join("\n")}\n`);
    proc.stdin.end();
    const stdout = await new Response(proc.stdout).text();
    const code = await proc.exited;
    expect(code).toBe(0);
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(responses[0].result.protocolVersion).toBe("2025-06-18");
    expect(responses[1].result.tools.map((t: { name: string }) => t.name)).toContain(
      "envpilot_analyze",
    );
    const brief = JSON.parse(responses[2].result.content[0].text);
    expect(brief.contextVersion).toBe(1);
    const preview = JSON.parse(responses[3].result.content[0].text);
    expect(preview.written).toBe(false);
    expect(readFileSync(join(temp, ".env.local"), "utf8")).not.toContain("NODE_ENV=development");
    const generated = JSON.parse(responses[4].result.content[0].text);
    expect(generated.generation.written).toBe(true);
    expect(readFileSync(join(temp, ".env.example"), "utf8")).toContain("MISSING_VAR=");
    expect(responses[5].result.isError).toBe(true);
    expect(responses[5].result.content[0].text).toContain("unknown rule");
  });

  test("mcp keeps project roots and file paths inside the served root", async () => {
    const temp = copyFixture();
    const outside = mkdtempSync(join(tmpdir(), "envpilot-cli-outside-"));
    temps.push(outside);
    writeFileSync(join(outside, ".env.example"), "OUTSIDE=1\n");
    const requests = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "envpilot_ignore",
          arguments: { root: outside, entry: "missing-local:OUTSIDE" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "envpilot_ignore",
          arguments: { root: "..", entry: "missing-local:OUTSIDE" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "envpilot_sync",
          arguments: { to: "../outside.env", write: true },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "envpilot_ignore",
          arguments: { root: ".", entry: "missing-local:OUTSIDE" },
        },
      },
    ];
    const proc = Bun.spawn(["bun", cli, "mcp", temp], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, NO_COLOR: "1" },
    });
    proc.stdin.write(`${requests.map((r) => JSON.stringify(r)).join("\n")}\n`);
    proc.stdin.end();
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses[0].result.isError).toBe(true);
    expect(responses[0].result.content[0].text).toContain("inside the MCP project root");
    expect(responses[1].result.isError).toBe(true);
    expect(responses[2].result.isError).toBe(true);
    expect(responses[2].result.content[0].text).toContain("inside the project root");
    expect(responses[3].result.isError).not.toBe(true);
    expect(existsSync(join(outside, "envpilot.toml"))).toBe(false);
    expect(readFileSync(join(temp, "envpilot.toml"), "utf8")).toContain("missing-local:OUTSIDE");
  });

  test("mcp rejects unknown methods and malformed input", async () => {
    const proc = Bun.spawn(["bun", cli, "mcp", fixture], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "nope" })}\nnot-json\n`);
    proc.stdin.end();
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses[0].error.code).toBe(-32601);
    expect(responses[1].error.code).toBe(-32700);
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

  test("init creates envpilot.toml and refuses to overwrite", async () => {
    const temp = copyFixture();
    const first = await run(["init", temp]);
    expect(first.code).toBe(0);
    expect(existsSync(join(temp, "envpilot.toml"))).toBe(true);
    const toml = readFileSync(join(temp, "envpilot.toml"), "utf8");
    expect(toml).toContain("required = []");
    expect(toml).toContain("[types]");
    expect(toml).toContain("[severity]");
    const second = await run(["init", temp]);
    expect(second.code).toBe(2);
  });

  test("init --json creates the legacy envpilot.json format", async () => {
    const temp = copyFixture();
    const res = await run(["init", temp, "--json"]);
    expect(res.code).toBe(0);
    const parsed = JSON.parse(readFileSync(join(temp, "envpilot.json"), "utf8"));
    expect(parsed.required).toEqual([]);
  });

  test("pretty output is entirely in English", async () => {
    const res = await run(["check", fixture, "--fail-on", "never"]);
    expect(res.stdout).toContain("Found:");
    expect(res.stdout).toContain("warnings");
    expect(res.stdout).toContain("fixes available");
    expect(res.stdout).toContain("variables ·");
    expect(res.stdout).not.toMatch(/[А-Яа-яЁё]/);
  });

  test("themes lists system and many selectable themes", async () => {
    const res = await run(["themes", "--json"]);
    expect(res.code).toBe(0);
    const themes = JSON.parse(res.stdout) as Array<{
      id: string;
      name: string;
      isSystem: boolean;
      mode: string | null;
    }>;
    expect(themes[0]).toMatchObject({ id: "system", isSystem: true });
    expect(themes.length).toBeGreaterThanOrEqual(13);
    expect(themes.some((t) => t.id === "tokyo-night" && t.mode === "dark")).toBe(true);
    expect(themes.some((t) => t.mode === "light")).toBe(true);
    const text = await run(["themes"]);
    expect(text.stdout).toContain("system");
    expect(text.stdout).toContain("Tokyo Night");
  });

  test("config path, init and show use XDG_CONFIG_HOME", async () => {
    const xdg = mkdtempSync(join(tmpdir(), "envpilot-cli-config-"));
    temps.push(xdg);
    const env = { XDG_CONFIG_HOME: xdg };
    const path = join(xdg, "envpilot", "config.toml");

    const pathRes = await run(["config", "path"], env);
    expect(pathRes.code).toBe(0);
    expect(pathRes.stdout.trim()).toBe(path);

    const init = await run(["config", "init"], env);
    expect(init.code).toBe(0);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('theme = "system"');

    const again = await run(["config", "init"], env);
    expect(again.code).toBe(2);

    expect(readFileSync(path, "utf8")).toContain('border = "rounded"');

    const defaults = await run(["config", "show"], env);
    expect(defaults.stdout).toContain("Theme: system");
    expect(defaults.stdout).toContain("Background: on");
    expect(defaults.stdout).toContain("Border: rounded");

    writeFileSync(path, '[ui]\ntheme = "dracula"\nbackground = false\nborder = "straight"\n');
    const shown = await run(["config", "show"], env);
    expect(shown.stdout).toContain("Theme: dracula");
    expect(shown.stdout).toContain("Background: off (transparent)");
    expect(shown.stdout).toContain("Border: straight");

    const list = await run(["themes"], env);
    expect(list.stdout).toContain("* dracula");
  });

  test("config show reports invalid values as warnings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "envpilot-cli-badcfg-"));
    temps.push(dir);
    const path = join(dir, "config.toml");
    writeFileSync(path, '[ui]\ntheme = "bogus"\n');
    const res = await run(["config", "show"], { ENVPILOT_CONFIG: path });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Theme: system");
    expect(res.stdout).toContain("Warning:");
  });

  test("tui validates --theme before launching", async () => {
    const res = await run(["tui", fixture, "--theme", "bogus"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown theme");
  });

  test("tui validates --border before launching", async () => {
    const res = await run(["tui", fixture, "--border", "curvy"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown border style");
  });

  test("tui help documents appearance flags", async () => {
    const res = await run(["tui", "--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("--theme");
    expect(res.stdout).toContain("--border");
    expect(res.stdout).toContain("--no-background");
  });

  test("check on a missing path exits with usage error", async () => {
    const res = await run(["check", "/definitely/not/a/project"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("envpilot:");
  });
});
