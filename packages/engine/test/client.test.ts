import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  EngineClient,
  EngineError,
  analyzeOnce,
  applyFixesOnce,
  resolveEngineBinary,
  type AnalysisResult,
} from "../src/index";

const fixture = resolve(import.meta.dir, "..", "..", "..", "fixtures", "basic");
const temps: string[] = [];

function copyFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "envpilot-engine-test-"));
  cpSync(fixture, dir, { recursive: true });
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe("engine binary", () => {
  test("resolves an existing binary", () => {
    const binary = resolveEngineBinary();
    expect(binary.length).toBeGreaterThan(0);
  });

  test("analyzes the basic fixture end to end", async () => {
    const result = await analyzeOnce(fixture);
    expect(result.protocolVersion).toBe(1);
    expect(result.summary.errors).toBe(1);
    expect(result.summary.warnings).toBe(4);
    const rules = result.findings.map((f) => f.rule);
    expect(rules).toContain("invalid-format");
    expect(rules).toContain("weak-default");
    expect(rules).toContain("missing-local");
    expect(rules).toContain("missing-example");
    const port = result.variables.find((v) => v.name === "PORT");
    expect(port?.valueType).toBe("port");
    expect(port?.presence).toEqual({
      example: true,
      local: true,
      ci: false,
      compose: false,
      code: true,
      dockerfile: false,
      kubernetes: false,
    });
    expect(result.fixes.map((f) => f.rule).toSorted()).toEqual([
      "missing-example",
      "missing-local",
    ]);
    // Findings reference fixes.
    for (const finding of result.findings) {
      if (finding.fixId) {
        expect(result.fixes.some((fix) => fix.id === finding.fixId)).toBe(true);
      }
    }
  });

  test("applies a fix and returns a refreshed analysis", async () => {
    const temp = copyFixture();
    const before = await analyzeOnce(temp);
    const fix = before.fixes.find((f) => f.rule === "missing-local");
    expect(fix).toBeDefined();
    const response = await applyFixesOnce(temp, [fix!.id], true);
    expect(response.outcome.errors).toEqual([]);
    expect(response.outcome.applied).toBe(1);
    expect(response.outcome.files).toEqual([".env.local"]);
    expect(response.outcome.backupDir).toBeTruthy();
    const local = readFileSync(join(temp, ".env.local"), "utf8");
    expect(local).toContain("NODE_ENV=development");
    // Backup holds the original file.
    const backup = readFileSync(join(response.outcome.backupDir!, ".env.local"), "utf8");
    expect(backup).not.toContain("NODE_ENV=development");
    // Fresh result no longer carries the applied fix.
    expect(response.result.fixes.some((f) => f.id === fix!.id)).toBe(false);
  });

  test("unknown fix ids produce an error and touch nothing", async () => {
    const temp = copyFixture();
    const response = await applyFixesOnce(temp, ["does-not-exist"], true);
    expect(response.outcome.applied).toBe(0);
    expect(response.outcome.errors.length).toBe(1);
    expect(response.outcome.backupDir).toBeUndefined();
  });

  test("lists rules with documentation", async () => {
    const client = new EngineClient();
    try {
      const rules = await client.rules();
      expect(rules.length).toBeGreaterThanOrEqual(16);
      const missing = rules.find((r) => r.id === "missing-local");
      expect(missing?.title.length).toBeGreaterThan(0);
      expect(missing?.description.length).toBeGreaterThan(0);
      expect(missing?.defaultSeverity).toBe("warning");
      expect(rules.some((r) => r.id === "secret-committed" && r.defaultSeverity === "error")).toBe(
        true,
      );
    } finally {
      client.close();
    }
  });

  test("diffs and syncs dotenv files via RPC", async () => {
    const temp = copyFixture();
    const client = new EngineClient();
    try {
      await client.initialize();
      const diff = await client.diffEnv(join(temp, ".env.example"), join(temp, ".env.local"));
      expect(diff.entries.some((entry) => entry.key === "PORT" && entry.status === "changed")).toBe(
        true,
      );
      expect(
        diff.entries.some((entry) => entry.key === "NODE_ENV" && entry.status === "onlyLeft"),
      ).toBe(true);
      const preview = await client.syncEnv(
        join(temp, ".env.example"),
        join(temp, ".env.local"),
        false,
      );
      expect(preview.keys).toEqual(["NODE_ENV"]);
      expect(preview.written).toBe(false);
    } finally {
      client.close();
    }
  });

  test("runs doctor and generates missing example keys via RPC", async () => {
    const temp = copyFixture();
    const client = new EngineClient();
    try {
      await client.initialize();
      const doctor = await client.doctor(temp);
      expect(doctor.checks.some((check) => check.id === "engine")).toBe(true);
      expect(doctor.checks.some((check) => check.id === "analysis")).toBe(true);

      const before = readFileSync(join(temp, ".env.example"), "utf8");
      const preview = await client.generateExample(temp, false);
      expect(preview.generation.keys).toContain("MISSING_VAR");
      expect(preview.generation.written).toBe(false);
      expect(readFileSync(join(temp, ".env.example"), "utf8")).toBe(before);

      const applied = await client.generateExample(temp, true);
      expect(applied.generation.written).toBe(true);
      expect(applied.generation.backupDir).toBeTruthy();
      expect(readFileSync(join(temp, ".env.example"), "utf8")).toContain("MISSING_VAR=\n");
      expect(
        applied.result.findings.some(
          (finding) => finding.rule === "missing-example" && finding.variable === "MISSING_VAR",
        ),
      ).toBe(false);
    } finally {
      client.close();
    }
  });

  test("ignores a rule for a variable and refreshes the analysis", async () => {
    const temp = copyFixture();
    writeFileSync(join(temp, "envpilot.toml"), "# keep this comment\nrequired = []\n");
    const client = new EngineClient();
    try {
      await client.initialize();
      const before = await client.analyze(temp);
      expect(
        before.findings.some((f) => f.rule === "missing-example" && f.variable === "MISSING_VAR"),
      ).toBe(true);
      const result = await client.ignoreRule(temp, "missing-example", "MISSING_VAR");
      expect(result.added).toBe(true);
      expect(result.file).toBe("envpilot.toml");
      expect(result.entry).toBe("missing-example:MISSING_VAR");
      expect(result.result.findings.some((f) => f.variable === "MISSING_VAR")).toBe(false);
      const config = readFileSync(join(temp, "envpilot.toml"), "utf8");
      expect(config).toContain("# keep this comment");
      expect(config).toContain("missing-example:MISSING_VAR");
      const again = await client.ignoreRule(temp, "missing-example", "MISSING_VAR");
      expect(again.added).toBe(false);
    } finally {
      client.close();
    }
  });

  test("rejects methods the engine does not implement", async () => {
    const client = new EngineClient();
    try {
      await expect(client.request("nope.method", {})).rejects.toBeInstanceOf(EngineError);
    } finally {
      client.close();
    }
  });

  test("watch emits analysis.updated after a source file changes", async () => {
    const temp = copyFixture();
    const client = new EngineClient();
    try {
      await client.initialize();
      await client.analyze(temp);
      const updated = new Promise<AnalysisResult>((finish, reject) => {
        const timer = setTimeout(() => reject(new Error("watch notification timed out")), 8000);
        client.on("analysis.updated", (payload) => {
          const result = payload as AnalysisResult;
          if (result.variables.some((v) => v.name === "NEW_VAR_AFTER_WATCH")) {
            clearTimeout(timer);
            finish(result);
          }
        });
      });
      await client.startWatch(temp);
      appendFileSync(
        join(temp, "src", "app.ts"),
        "\nconsole.log(process.env.NEW_VAR_AFTER_WATCH);\n",
      );
      const result = await updated;
      expect(result.variables.some((v) => v.name === "NEW_VAR_AFTER_WATCH")).toBe(true);
    } finally {
      client.close();
    }
  }, 15000);
});
