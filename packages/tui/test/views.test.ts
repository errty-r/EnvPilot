import { describe, expect, test } from "bun:test";
import type { AnalysisResult, Finding, Fix, RuleInfo, VariableReport } from "@envpilot/engine";
import {
  buildFileItems,
  buildOverview,
  buildRuleItems,
  filterFindings,
  filterPalette,
  matchesQuery,
  nextSortMode,
  sortFindings,
  sortVariables,
} from "../src/lib/views";
import { buildEditorCommand, shellQuote } from "../src/lib/editor";

function finding(partial: Partial<Finding> & Pick<Finding, "rule" | "severity">): Finding {
  return {
    message: `${partial.rule} message`,
    variable: "PORT",
    file: ".env.example",
    line: 1,
    column: 1,
    ...partial,
  };
}

const findings: Finding[] = [
  finding({
    rule: "missing-local",
    severity: "warning",
    variable: "NODE_ENV",
    file: ".env.example",
    line: 4,
  }),
  finding({
    rule: "invalid-format",
    severity: "error",
    variable: "PORT",
    file: ".env.local",
    line: 1,
  }),
  finding({
    rule: "weak-default",
    severity: "warning",
    variable: "DB_PASSWORD",
    file: ".env.example",
    line: 3,
  }),
  finding({
    rule: "missing-example",
    severity: "warning",
    variable: "API_URL",
    file: "src/app.ts",
    line: 2,
    fixId: "fix1",
  }),
  finding({
    rule: "dynamic-access",
    severity: "info",
    variable: undefined,
    file: "src/env.ts",
    line: 7,
  }),
];

function variable(
  name: string,
  presence: VariableReport["presence"],
  valueType: VariableReport["valueType"] = "string",
): VariableReport {
  return {
    name,
    valueType,
    typeSource: "inferred",
    occurrences: [],
    reads: [],
    presence,
  };
}

const variables: VariableReport[] = [
  variable("PORT", { example: true, local: true, ci: false, compose: false, code: true }, "port"),
  variable("API_URL", { example: true, local: false, ci: true, compose: true, code: true }, "url"),
  variable(
    "NODE_ENV",
    { example: true, local: false, ci: true, compose: false, code: true },
    { enum: ["development", "production"] },
  ),
  variable(
    "DB_PASSWORD",
    { example: true, local: false, ci: false, compose: true, code: true },
    "string",
  ),
];

const fixes: Fix[] = [
  {
    id: "fix1",
    rule: "missing-example",
    title: "Add API_URL",
    file: ".env.example",
    safety: "review",
    edits: [{ start: 0, end: 0, newText: "API_URL=\n" }],
  },
];

function result(): AnalysisResult {
  return {
    protocolVersion: 1,
    engineVersion: "0.1.0",
    root: "/tmp/project",
    summary: {
      errors: 1,
      warnings: 3,
      infos: 1,
      variables: 4,
      files: 2,
      reads: 4,
      fixes: 1,
      dynamicAccess: 1,
    },
    findings,
    variables,
    files: [
      { path: ".env.example", kind: "dotenv-example", gitIgnored: false, gitTracked: true },
      { path: ".env.local", kind: "dotenv-local", gitIgnored: true, gitTracked: false },
    ],
    fixes,
    dynamicAccess: [{ file: "src/env.ts", line: 7, column: 1, source: "dynamic" }],
  };
}

const catalog: RuleInfo[] = [
  {
    id: "missing-local",
    title: "Missing locally",
    description: "desc",
    category: "env",
    defaultSeverity: "warning",
    hint: "hint",
  },
  {
    id: "invalid-format",
    title: "Invalid format",
    description: "desc",
    category: "types",
    defaultSeverity: "error",
    hint: "hint",
  },
  {
    id: "weak-default",
    title: "Weak default",
    description: "desc",
    category: "security",
    defaultSeverity: "warning",
    hint: "hint",
  },
  {
    id: "compose-unset",
    title: "Compose unset",
    description: "desc",
    category: "compose",
    defaultSeverity: "warning",
    hint: "hint",
  },
];

describe("search and filtering helpers", () => {
  test("matchesQuery searches all terms case-insensitively", () => {
    expect(matchesQuery(["NODE_ENV", "missing-local"], "node")).toBe(true);
    expect(matchesQuery(["NODE_ENV", "missing-local"], "env local")).toBe(true);
    expect(matchesQuery(["NODE_ENV", "missing-local"], "env nope")).toBe(false);
    expect(matchesQuery(["anything"], "   ")).toBe(true);
  });

  test("filterFindings combines severity, search, file and rule filters", () => {
    expect(
      filterFindings(findings, { severity: "all", search: "", file: null, rule: null }),
    ).toHaveLength(5);
    expect(
      filterFindings(findings, { severity: "warning", search: "", file: null, rule: null }),
    ).toHaveLength(3);
    expect(
      filterFindings(findings, { severity: "all", search: "password", file: null, rule: null }).map(
        (f) => f.variable,
      ),
    ).toEqual(["DB_PASSWORD"]);
    expect(
      filterFindings(findings, { severity: "all", search: "", file: "src/app.ts", rule: null }).map(
        (f) => f.rule,
      ),
    ).toEqual(["missing-example"]);
    expect(
      filterFindings(findings, {
        severity: "all",
        search: "api",
        file: null,
        rule: "missing-example",
      }).length,
    ).toBe(1);
  });

  test("sortFindings supports severity, file, rule and variable orders", () => {
    expect(sortFindings(findings, "severity").map((f) => f.severity)).toEqual([
      "error",
      "warning",
      "warning",
      "warning",
      "info",
    ]);
    expect(sortFindings(findings, "file").map((f) => `${f.file}:${f.line}`)).toEqual([
      ".env.example:3",
      ".env.example:4",
      ".env.local:1",
      "src/app.ts:2",
      "src/env.ts:7",
    ]);
    expect(sortFindings(findings, "rule").map((f) => f.rule)).toEqual([
      "dynamic-access",
      "invalid-format",
      "missing-example",
      "missing-local",
      "weak-default",
    ]);
    expect(sortFindings(findings, "variable").map((f) => f.variable)).toEqual([
      undefined,
      "API_URL",
      "DB_PASSWORD",
      "NODE_ENV",
      "PORT",
    ]);
  });

  test("sortVariables supports name, severity and type orders with search", () => {
    expect(sortVariables(variables, findings, "", "name").map((v) => v.name)).toEqual([
      "API_URL",
      "DB_PASSWORD",
      "NODE_ENV",
      "PORT",
    ]);
    expect(sortVariables(variables, findings, "", "severity").map((v) => v.name)).toEqual([
      "PORT",
      "NODE_ENV",
      "DB_PASSWORD",
      "API_URL",
    ]);
    expect(
      sortVariables(variables, findings, "", "type").map((v) =>
        v.valueType === null ? "" : typeof v.valueType === "string" ? v.valueType : "enum",
      ),
    ).toEqual(["enum", "port", "string", "url"]);
    expect(sortVariables(variables, findings, "port", "name").map((v) => v.name)).toEqual(["PORT"]);
  });

  test("nextSortMode cycles per-view sort options", () => {
    expect(nextSortMode("findings", "severity")).toBe("file");
    expect(nextSortMode("findings", "variable")).toBe("severity");
    expect(nextSortMode("variables", "name")).toBe("severity");
    expect(nextSortMode("variables", "type")).toBe("name");
    expect(nextSortMode("files", "severity")).toBe("name");
    expect(nextSortMode("files", "name")).toBe("severity");
    expect(nextSortMode("rules", "severity")).toBe("count");
    expect(nextSortMode("rules", "id")).toBe("severity");
  });

  test("filterPalette matches labels and keywords", () => {
    const items = [
      { id: "theme", label: "Open settings & themes", keywords: "appearance picker" },
      { id: "overview", label: "Go to Overview", keywords: "dashboard" },
      { id: "quit", label: "Quit", keywords: "exit" },
    ];
    expect(filterPalette(items, "").map((i) => i.id)).toEqual(["theme", "overview", "quit"]);
    expect(filterPalette(items, "theme").map((i) => i.id)).toEqual(["theme"]);
    expect(filterPalette(items, "dash").map((i) => i.id)).toEqual(["overview"]);
    expect(filterPalette(items, "zzz")).toEqual([]);
  });
});

describe("derived views", () => {
  test("buildFileItems merges config files and finding-only files with severity counts", () => {
    const items = buildFileItems(result());
    expect(items.map((f) => f.path)).toEqual([
      ".env.example",
      ".env.local",
      "src/app.ts",
      "src/env.ts",
    ]);
    const env = items.find((f) => f.path === ".env.example")!;
    expect(env.kind).toBe("dotenv-example");
    expect(env.errors).toBe(0);
    expect(env.warnings).toBe(2);
    expect(env.total).toBe(2);
    const local = items.find((f) => f.path === ".env.local")!;
    expect(local.errors).toBe(1);
    expect(local.kind).toBe("dotenv-local");
    expect(local.gitIgnored).toBe(true);
    const code = items.find((f) => f.path === "src/app.ts")!;
    expect(code.kind).toBeUndefined();
    expect(code.total).toBe(1);
  });

  test("buildRuleItems unions catalog and findings, counts occurrences and sorts by severity", () => {
    const items = buildRuleItems(result(), catalog);
    expect(items.length).toBe(6); // 4 catalog + missing-example + dynamic-access
    expect(items[0]!.id).toBe("invalid-format");
    expect(items[1]!.id).toBe("missing-example");
    expect(items[items.length - 1]!.id).toBe("dynamic-access");
    const missing = items.find((i) => i.id === "missing-local")!;
    expect(missing.count).toBe(1);
    expect(missing.title).toBe("Missing locally");
    expect(missing.severity).toBe("warning");
    const compose = items.find((i) => i.id === "compose-unset")!;
    expect(compose.count).toBe(0);
    expect(compose.severity).toBe("warning");
    const dynamic = items.find((i) => i.id === "dynamic-access")!;
    expect(dynamic.count).toBe(1);
    expect(dynamic.severity).toBe("info");
    expect(dynamic.title.length).toBeGreaterThan(0);
  });

  test("buildOverview aggregates findings, rules, files, severities and coverage", () => {
    const overview = buildOverview(result(), catalog);
    expect(overview.bySeverity).toEqual({ error: 1, warning: 3, info: 1 });
    expect(overview.totalFindings).toBe(5);
    expect(overview.findings).toHaveLength(5);
    expect(overview.findings[0]).toEqual({
      severity: "error",
      rule: "invalid-format",
      variable: "PORT",
      location: ".env.local:1",
    });
    // All rules are included, active ones first, then zero-count rules by severity.
    expect(overview.rules).toHaveLength(6);
    expect(overview.rules[0]!.label).toBe("invalid-format");
    expect(overview.rules.at(-1)!.label).toBe("compose-unset");
    expect(overview.rules.at(-1)!.count).toBe(0);
    expect(overview.variables.map((v) => v.name)).toEqual([
      "PORT",
      "NODE_ENV",
      "DB_PASSWORD",
      "API_URL",
    ]);
    expect(overview.variables[0]).toMatchObject({ name: "PORT", typeLabel: "port" });
    // All files, most findings first.
    expect(overview.files.map((f) => f.label)).toEqual([
      ".env.example",
      ".env.local",
      "src/app.ts",
      "src/env.ts",
    ]);
    expect(overview.files[0]!.count).toBe(2);
    const coverage = Object.fromEntries(overview.coverage.map((c) => [c.source, c.present]));
    expect(coverage.example).toBe(4);
    expect(coverage.local).toBe(1);
    expect(coverage.code).toBe(4);
    expect(coverage.ci).toBe(2);
    expect(coverage.compose).toBe(2);
    expect(overview.totals).toEqual({
      variables: 4,
      files: 2,
      reads: 4,
      fixes: 1,
      dynamicAccess: 1,
    });
  });

  test("buildOverview options filter and sort panes independently", () => {
    const dashboard = buildOverview(result(), catalog, "", {
      severity: "warning",
      file: ".env.example",
      rule: null,
      sorts: { findings: "file", variables: "name", files: "name", rules: "id" },
    });
    expect(dashboard.findings.map((f) => f.rule)).toEqual(["weak-default", "missing-local"]);
    expect(dashboard.variables.map((v) => v.name)).toEqual([
      "API_URL",
      "DB_PASSWORD",
      "NODE_ENV",
      "PORT",
    ]);
    expect(dashboard.files.map((f) => f.label)).toEqual([
      ".env.example",
      ".env.local",
      "src/app.ts",
      "src/env.ts",
    ]);
    expect(dashboard.rules.map((r) => r.label)).toEqual([
      "compose-unset",
      "dynamic-access",
      "invalid-format",
      "missing-example",
      "missing-local",
      "weak-default",
    ]);
  });
});

describe("editor invocation", () => {
  test("quotes paths safely", () => {
    expect(shellQuote("/tmp/a b.txt")).toBe("'/tmp/a b.txt'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  test("builds editor commands for terminal editors and GUI editors", () => {
    expect(buildEditorCommand("vim", "/tmp/a.ts", 12)).toBe("vim +12 '/tmp/a.ts'");
    expect(buildEditorCommand("nvim", "/tmp/a b.ts")).toBe("nvim '/tmp/a b.ts'");
    expect(buildEditorCommand("code --wait", "/tmp/a.ts", 12)).toBe(
      "code --wait --goto '/tmp/a.ts:12'",
    );
    expect(buildEditorCommand("cursor", "/tmp/a.ts", 3)).toBe("cursor --goto '/tmp/a.ts:3'");
    expect(buildEditorCommand("subl", "/tmp/a.ts", 3)).toBe("subl '/tmp/a.ts:3'");
    expect(buildEditorCommand("", "/tmp/a.ts", 1)).toBe("vi +1 '/tmp/a.ts'");
    expect(buildEditorCommand("  hx  ", "/tmp/a.ts", 5)).toBe("hx +5 '/tmp/a.ts'");
  });
});
