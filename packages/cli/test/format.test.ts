import { describe, expect, test } from "bun:test";
import type { AnalysisResult } from "@envpilot/engine";
import { formatGithub, formatJson, formatPretty, formatSarif } from "../src/format";

function sample(): AnalysisResult {
  return {
    protocolVersion: 1,
    engineVersion: "0.1.0",
    root: "/tmp/project",
    summary: {
      errors: 1,
      warnings: 1,
      infos: 0,
      variables: 2,
      files: 1,
      reads: 2,
      fixes: 1,
      dynamicAccess: 0,
    },
    findings: [
      {
        rule: "invalid-format",
        severity: "error",
        message: "`PORT` is not a valid port: expected a port number between 1 and 65535",
        hint: "Fix the value",
        variable: "PORT",
        file: ".env.local",
        line: 1,
        column: 1,
        source: "env",
      },
      {
        rule: "missing-example",
        severity: "warning",
        message: "`MISSING_VAR` is used but not declared in .env.example",
        variable: "MISSING_VAR",
        file: "src/app.ts",
        line: 5,
        column: 29,
        source: "code",
        fixId: "abc123",
      },
    ],
    variables: [],
    files: [],
    fixes: [
      {
        id: "abc123",
        rule: "missing-example",
        title: "Add `MISSING_VAR` to .env.example",
        file: ".env.example",
        safety: "review",
        edits: [{ start: 0, end: 0, newText: "MISSING_VAR=\n" }],
      },
    ],
    dynamicAccess: [],
  };
}

describe("formatters", () => {
  test("pretty output groups findings by file and shows hints", () => {
    const out = formatPretty(sample(), { color: false });
    expect(out).toContain(".env.local");
    expect(out).toContain("invalid-format");
    expect(out).toContain("Fix the value");
    expect(out).toContain("[fix]");
    expect(out).not.toContain("\u001b[");
    expect(out.indexOf(".env.example")).toBeGreaterThan(-1);
    expect(out).toContain("Found:");
    expect(out).toContain("1 error");
    expect(out).toContain("1 warning");
    expect(out).toContain("1 fix available");
    expect(out).not.toMatch(/[А-Яа-яЁё]/);
  });

  test("pretty output colors when enabled", () => {
    const out = formatPretty(sample(), { color: true });
    expect(out).toContain("\u001b[31m");
  });

  test("github output emits workflow commands with escaping", () => {
    const result = sample();
    result.findings[0]!.file = "dir,with:chars/.env.local";
    const out = formatGithub(result);
    const lines = out.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith(
      "::error file=dir%2Cwith%3Achars/.env.local,line=1,col=1,title=invalid-format (PORT)::",
    );
    expect(lines[1]).toStartWith(
      "::warning file=src/app.ts,line=5,col=29,title=missing-example (MISSING_VAR)::",
    );
  });

  test("sarif output is valid sarif 2.1 with locations", () => {
    const sarif = JSON.parse(formatSarif(sample()));
    expect(sarif.version).toBe("2.1.0");
    const run = sarif.runs[0];
    expect(run.tool.driver.name).toBe("EnvPilot");
    expect(run.results).toHaveLength(2);
    expect(run.results[0].ruleId).toBe("invalid-format");
    expect(run.results[0].level).toBe("error");
    expect(run.results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(".env.local");
    expect(run.results[0].locations[0].physicalLocation.region.startLine).toBe(1);
  });

  test("json output is a faithful serialization", () => {
    const parsed = JSON.parse(formatJson(sample()));
    expect(parsed).toEqual(sample());
  });
});
