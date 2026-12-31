import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, fixture, run } from "./helpers/cli";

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

  test("fix --write --dry-run does not modify files", async () => {
    const temp = copyFixture();
    const before = readFileSync(join(temp, ".env.local"), "utf8");
    const res = await run(["fix", temp, "--write", "--dry-run"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("NODE_ENV=development");
    expect(readFileSync(join(temp, ".env.local"), "utf8")).toBe(before);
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

  test("pretty output is entirely in English", async () => {
    const res = await run(["check", fixture, "--fail-on", "never"]);
    expect(res.stdout).toContain("Found:");
    expect(res.stdout).toContain("warnings");
    expect(res.stdout).toContain("fixes available");
    expect(res.stdout).toContain("variables ·");
    expect(res.stdout).not.toMatch(/[А-Яа-яЁё]/);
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

  test("check on a missing path exits with usage error", async () => {
    const res = await run(["check", "/definitely/not/a/project"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("envpilot:");
  });
});
