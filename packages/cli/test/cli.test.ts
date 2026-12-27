import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

async function run(args: string[]) {
  const proc = Bun.spawn(["bun", cli, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1" },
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
    expect(res.stdout).toContain("Применено исправлений: 2");
    expect(readFileSync(join(temp, ".env.local"), "utf8")).toContain("NODE_ENV=development");
    expect(readFileSync(join(temp, ".env.example"), "utf8")).toContain("MISSING_VAR=");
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
