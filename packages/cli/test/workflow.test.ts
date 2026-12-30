import { afterAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve(import.meta.dir, "..", "src", "index.ts");
const fixture = resolve(import.meta.dir, "..", "..", "..", "fixtures", "basic");
const temps: string[] = [];

function copyFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "envpilot-cli-workflow-"));
  cpSync(fixture, dir, { recursive: true });
  temps.push(dir);
  return dir;
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[], cwd?: string) {
  const proc = Bun.spawn(["bun", cli, ...args], {
    cwd,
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

function git(root: string, args: string[]): void {
  const proc = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(proc.stderr));
  }
}

function initGit(root: string): void {
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "test@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "initial"]);
}

describe("check --changed-only and baselines", () => {
  test("--changed-only reports only findings in changed or untracked files", async () => {
    const temp = copyFixture();
    initGit(temp);
    const clean = await run([
      "check",
      temp,
      "--changed-only",
      "--format",
      "json",
      "--fail-on",
      "never",
    ]);
    expect(clean.code).toBe(0);
    expect(JSON.parse(clean.stdout).findings).toEqual([]);

    writeFileSync(join(temp, ".env.local"), "PORT=not-a-port\nAPI_URL=https://api.example.com\n");
    const changed = await run([
      "check",
      temp,
      "--changed-only",
      "--format",
      "json",
      "--fail-on",
      "never",
    ]);
    expect(changed.code).toBe(0);
    const parsed = JSON.parse(changed.stdout);
    expect(parsed.findings.length).toBeGreaterThan(0);
    expect(parsed.findings.every((f: { file?: string }) => f.file === ".env.local")).toBe(true);
    expect(parsed.findings.some((f: { rule: string }) => f.rule === "invalid-format")).toBe(true);
    expect(parsed.findings.some((f: { rule: string }) => f.rule === "missing-example")).toBe(false);
  });

  test("--changed-only works in a non-git workspace root with nested repositories", async () => {
    const root = tempDir("envpilot-workspace-");
    const service = join(root, "service");
    cpSync(fixture, service, { recursive: true });
    initGit(service);
    const clean = await run([
      "check",
      root,
      "--changed-only",
      "--format",
      "json",
      "--fail-on",
      "never",
    ]);
    expect(clean.code).toBe(0);
    expect(JSON.parse(clean.stdout).findings).toEqual([]);

    writeFileSync(
      join(service, ".env.local"),
      "PORT=not-a-port\nAPI_URL=https://api.example.com\n",
    );
    const changed = await run([
      "check",
      root,
      "--changed-only",
      "--format",
      "json",
      "--fail-on",
      "never",
    ]);
    expect(changed.code).toBe(0);
    const parsed = JSON.parse(changed.stdout);
    expect(parsed.findings.length).toBeGreaterThan(0);
    expect(
      parsed.findings.every((finding: { file?: string }) => finding.file === "service/.env.local"),
    ).toBe(true);
    expect(
      parsed.findings.some((finding: { rule: string }) => finding.rule === "invalid-format"),
    ).toBe(true);
  });

  test("--changed-only fails clearly outside a git repository", async () => {
    const temp = copyFixture();
    const res = await run(["check", temp, "--changed-only", "--fail-on", "never"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--changed-only requires a git repository");
  });

  test("baseline update and filtering suppress existing findings and keep new ones", async () => {
    const temp = copyFixture();
    const baseline = join(temp, "envpilot-baseline.json");
    const update = await run(["check", temp, "--baseline", baseline, "--update-baseline"]);
    expect(update.code).toBe(0);
    expect(update.stdout).toContain("Baseline updated: 5 findings");
    const saved = JSON.parse(readFileSync(baseline, "utf8"));
    expect(saved.version).toBe(1);
    expect(saved.findings).toHaveLength(5);

    const filtered = await run(["check", temp, "--baseline", baseline, "--format", "json"]);
    expect(filtered.code).toBe(0);
    const parsed = JSON.parse(filtered.stdout);
    expect(parsed.findings).toEqual([]);
    expect(parsed.summary.errors).toBe(0);
    expect(parsed.summary.warnings).toBe(0);

    writeFileSync(
      join(temp, ".env.local"),
      `${readFileSync(join(temp, ".env.local"), "utf8")}PORT=3001\n`,
    );
    const fresh = await run(["check", temp, "--baseline", baseline, "--format", "json"]);
    expect(fresh.code).toBe(1);
    const freshParsed = JSON.parse(fresh.stdout);
    expect(freshParsed.findings).toHaveLength(1);
    expect(freshParsed.findings[0].rule).toBe("duplicate-key");
  });

  test("missing baseline or --update-baseline without path reports an error", async () => {
    const temp = copyFixture();
    const missing = await run(["check", temp, "--baseline", join(temp, "missing.json")]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("baseline file not found");
    const noPath = await run(["check", temp, "--update-baseline"]);
    expect(noPath.code).toBe(2);
    expect(noPath.stderr).toContain("--update-baseline requires --baseline");
  });
});

describe("diff, sync and rule documentation", () => {
  test("diff shows changed and missing keys while masking secrets", async () => {
    const dir = tempDir("envpilot-diff-");
    const left = join(dir, ".env.example");
    const right = join(dir, ".env.local");
    writeFileSync(left, "PORT=3000\nAPI_SECRET=supersecretvalue123\nONLY_LEFT=x\n");
    writeFileSync(right, "PORT=4000\nAPI_SECRET=anothersecretvalue456\nONLY_RIGHT=y\n");
    const res = await run(["diff", left, right]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("PORT");
    expect(res.stdout).toContain("ONLY_LEFT");
    expect(res.stdout).toContain("ONLY_RIGHT");
    expect(res.stdout).not.toContain("supersecretvalue123");
    expect(res.stdout).not.toContain("anothersecretvalue456");
    expect(res.stdout).toContain("(masked)");

    const asJson = await run(["diff", left, right, "--json"]);
    expect(asJson.code).toBe(1);
    const parsed = JSON.parse(asJson.stdout);
    expect(parsed.entries.map((e: { key: string }) => e.key).toSorted()).toEqual([
      "API_SECRET",
      "ONLY_LEFT",
      "ONLY_RIGHT",
      "PORT",
    ]);

    const same = await run(["diff", left, left]);
    expect(same.code).toBe(0);
    expect(same.stdout).toContain("No differences");
  });

  test("sync previews and appends missing keys, backing up the target", async () => {
    const temp = copyFixture();
    const localPath = join(temp, ".env.local");
    const before = readFileSync(localPath, "utf8");
    const preview = await run(["sync", temp]);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain("1 missing key: NODE_ENV");
    expect(preview.stdout).toContain("--write");
    expect(readFileSync(localPath, "utf8")).toBe(before);

    const applied = await run(["sync", temp, "--write"]);
    expect(applied.code).toBe(0);
    expect(applied.stdout).toContain("Appended 1 key");
    expect(applied.stdout).toContain("Backup:");
    const text = readFileSync(localPath, "utf8");
    expect(text).toContain("NODE_ENV=development");
    const again = await run(["sync", temp]);
    expect(again.stdout).toContain("Already in sync");
  });

  test("sync into an example file never copies source values", async () => {
    const temp = tempDir("envpilot-sync-");
    writeFileSync(join(temp, ".env.local"), "SECRET_TOKEN=topsecret123456\n");
    writeFileSync(join(temp, ".env.example"), "PORT=3000\n");
    const res = await run([
      "sync",
      temp,
      "--from",
      ".env.local",
      "--to",
      ".env.example",
      "--write",
    ]);
    expect(res.code).toBe(0);
    const example = readFileSync(join(temp, ".env.example"), "utf8");
    expect(example).toContain("SECRET_TOKEN=\n");
    expect(example).not.toContain("topsecret123456");
  });

  test("rules and explain expose the rule catalog", async () => {
    const rules = await run(["rules", "--json"]);
    expect(rules.code).toBe(0);
    const catalog = JSON.parse(rules.stdout) as Array<{ id: string; category: string }>;
    expect(catalog.length).toBeGreaterThanOrEqual(16);
    expect(catalog.some((rule) => rule.id === "missing-local")).toBe(true);

    const filtered = await run(["rules", "--category", "security"]);
    expect(filtered.code).toBe(0);
    expect(filtered.stdout).toContain("secret-committed");
    expect(filtered.stdout).not.toContain("missing-local");

    const explain = await run(["explain", "missing-local"]);
    expect(explain.code).toBe(0);
    expect(explain.stdout).toContain("Missing locally");
    expect(explain.stdout).toContain("Copy the variable into .env.local");
    expect(explain.stdout).toContain('ignore = ["missing-local:VARIABLE_NAME"]');

    const json = await run(["explain", "missing-local", "--json"]);
    expect(JSON.parse(json.stdout).id).toBe("missing-local");

    const unknown = await run(["explain", "nope"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('unknown rule "nope"');
  });
});

describe("shell completions", () => {
  test("completions prints scripts for bash, zsh and fish", async () => {
    const bash = await run(["completions", "bash"]);
    expect(bash.code).toBe(0);
    expect(bash.stdout).toContain("_envpilot()");
    expect(bash.stdout).toContain("complete -F _envpilot envpilot");
    expect(bash.stdout).toContain("--changed-only");
    expect(bash.stdout).toContain("generate");
    expect(bash.stdout).toContain("doctor");

    const zsh = await run(["completions", "zsh"]);
    expect(zsh.code).toBe(0);
    expect(zsh.stdout).toContain("#compdef envpilot");
    expect(zsh.stdout).toContain("explain:");

    const fish = await run(["completions", "fish"]);
    expect(fish.code).toBe(0);
    expect(fish.stdout).toContain("complete -c envpilot");
    expect(fish.stdout).toContain("__fish_use_subcommand");

    const bad = await run(["completions", "powershell"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('unknown shell "powershell"');
  });
});

describe("generate and doctor", () => {
  test("generate previews missing keys and writes empty values with a backup", async () => {
    const temp = copyFixture();
    writeFileSync(join(temp, "envpilot.toml"), 'required = ["EXTRA_REQUIRED"]\n');
    const examplePath = join(temp, ".env.example");
    const before = readFileSync(examplePath, "utf8");

    const preview = await run(["generate", temp]);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain("2 keys missing from .env.example");
    expect(preview.stdout).toContain("+ MISSING_VAR=");
    expect(preview.stdout).toContain("+ EXTRA_REQUIRED=");
    expect(readFileSync(examplePath, "utf8")).toBe(before);

    const applied = await run(["generate", temp, "--write"]);
    expect(applied.code).toBe(0);
    expect(applied.stdout).toContain("Added 2 keys to .env.example");
    expect(applied.stdout).toContain("EXTRA_REQUIRED, MISSING_VAR");
    expect(applied.stdout).toContain("Backup:");
    const after = readFileSync(examplePath, "utf8");
    expect(after).toContain("EXTRA_REQUIRED=\n");
    expect(after).toContain("MISSING_VAR=\n");
    const backupDir = applied.stdout
      .split("\n")
      .find((line) => line.startsWith("Backup:"))!
      .slice("Backup:".length)
      .trim();
    expect(readFileSync(join(backupDir, ".env.example"), "utf8")).toBe(before);

    const again = await run(["generate", temp]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("No missing keys");
    const json = await run(["generate", temp, "--json"]);
    expect(JSON.parse(json.stdout).generation.keys).toEqual([]);
  });

  test("doctor reports healthy projects, warnings and config errors", async () => {
    const clean = tempDir("envpilot-doctor-");
    writeFileSync(join(clean, ".env.example"), "PORT=3000\n");
    writeFileSync(join(clean, ".env.local"), "PORT=3000\n");
    mkdirSync(join(clean, "src"));
    writeFileSync(join(clean, "src", "app.ts"), "console.log(process.env.PORT);\n");
    const healthy = await run(["doctor", clean]);
    expect(healthy.code).toBe(0);
    expect(healthy.stdout).toContain("Engine");
    expect(healthy.stdout).toContain("Project config");
    expect(healthy.stdout).toContain("No blocking issues found");
    const healthyJson = await run(["doctor", clean, "--json"]);
    expect(healthyJson.code).toBe(0);
    const parsed = JSON.parse(healthyJson.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.checks.map((check: { id: string }) => check.id)).toContain("analysis");

    const broken = copyFixture();
    writeFileSync(join(broken, "envpilot.toml"), "required = [\n");
    const invalid = await run(["doctor", broken, "--no-color"]);
    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toContain("Project config");
    expect(invalid.stdout).toContain("invalid envpilot.toml");
    const invalidJson = await run(["doctor", broken, "--json"]);
    expect(invalidJson.code).toBe(1);
    const invalidParsed = JSON.parse(invalidJson.stdout);
    expect(invalidParsed.ok).toBe(false);
    const configCheck = invalidParsed.checks.find((check: { id: string }) => check.id === "config");
    expect(configCheck.status).toBe("error");
  });
});

describe("config validate and init --hook", () => {
  test("config validate accepts valid config and reports invalid TOML", async () => {
    const valid = await run(["config", "validate", fixture]);
    expect(valid.code).toBe(0);
    expect(valid.stdout).toContain("Configuration is valid.");

    const temp = copyFixture();
    writeFileSync(join(temp, "envpilot.toml"), "required = [\n");
    const invalid = await run(["config", "validate", temp]);
    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toContain("invalid envpilot.toml");

    const asJson = await run(["config", "validate", temp, "--json"]);
    expect(asJson.code).toBe(1);
    const parsed = JSON.parse(asJson.stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.findings[0].rule).toBe("config-error");
  });

  test("init --hook installs a pre-commit hook and protects foreign hooks", async () => {
    const temp = copyFixture();
    initGit(temp);
    const res = await run(["init", temp, "--hook"]);
    expect(res.code).toBe(0);
    expect(existsSync(join(temp, "envpilot.toml"))).toBe(true);
    const hook = join(temp, ".git", "hooks", "pre-commit");
    expect(existsSync(hook)).toBe(true);
    expect(readFileSync(hook, "utf8")).toContain("envpilot check --changed-only");
    expect(statSync(hook).mode & 0o111).toBeGreaterThan(0);

    writeFileSync(hook, "#!/bin/sh\necho custom\n");
    const foreign = await run(["init", temp, "--hook"]);
    expect(foreign.code).toBe(2);
    expect(foreign.stderr).toContain("already exists");
    const forced = await run(["init", temp, "--hook", "--force"]);
    expect(forced.code).toBe(0);
    expect(readFileSync(hook, "utf8")).toContain("envpilot check --changed-only");
  });
});
