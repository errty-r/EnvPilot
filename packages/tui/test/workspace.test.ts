import { describe, expect, test } from "bun:test";
import { resolveTheme } from "@envpilot/config";
import type { AnalysisResult, Finding, VariableReport } from "@envpilot/engine";
import { buildCommands } from "../src/app/commands";
import {
  buildDiffDetail,
  buildFindingDetail,
  buildSyncDetail,
  buildVariableDetail,
} from "../src/lib/detail";
import { buildOverview, filterFindings, sortVariables } from "../src/lib/views";

const colors = resolveTheme("midnight", "dark").colors;
const noop = () => {};

const projectFinding: Finding = {
  rule: "missing-ci",
  severity: "warning",
  message: "`DB_URL` is read in code but not provided by CI",
  variable: "DB_URL",
  file: "service-a/.env.example",
  line: 2,
  column: 1,
  source: "example",
  project: "service-a",
  configSource: "service-a/envpilot.toml",
  confidence: "unresolved",
};

function variable(name: string, project?: string): VariableReport {
  return {
    name,
    ...(project ? { project } : {}),
    valueType: "url",
    typeSource: "inferred",
    occurrences: [],
    reads: [],
    presence: {
      example: true,
      local: false,
      ci: false,
      compose: false,
      code: true,
      kubernetes: true,
    },
  };
}

const result: AnalysisResult = {
  protocolVersion: 1,
  engineVersion: "1.20.0",
  root: "/work/ws",
  summary: {
    errors: 0,
    warnings: 1,
    infos: 0,
    variables: 2,
    files: 1,
    reads: 0,
    fixes: 0,
    dynamicAccess: 0,
  },
  findings: [projectFinding],
  variables: [variable("DB_URL", "service-a"), variable("DB_URL", "service-b")],
  files: [],
  fixes: [],
  dynamicAccess: [],
  configSources: ["envpilot.toml", "service-a/envpilot.toml", "service-b/envpilot.toml"],
};

function text(lines: Array<Array<{ text: string }>>): string {
  return lines.map((line) => line.map((seg) => seg.text).join("")).join("\n");
}

describe("TUI workspace support", () => {
  test("filters and overview include project, config source and confidence", () => {
    expect(
      filterFindings([projectFinding], {
        severity: "all",
        search: "service-a",
        file: null,
        rule: null,
      }),
    ).toHaveLength(1);
    expect(
      filterFindings([projectFinding], {
        severity: "all",
        search: "unresolved",
        file: null,
        rule: null,
      }),
    ).toHaveLength(1);

    const overview = buildOverview(result, [], "", {});
    expect(overview.coverage.map((item) => item.source)).toContain("kubernetes");
    expect(overview.variables.map((item) => item.project)).toEqual(["service-a", "service-b"]);
  });

  test("variable sorting and detail keep duplicate names per project", () => {
    const sorted = sortVariables(result.variables, [projectFinding], "", "name");
    expect(sorted).toHaveLength(2);
    const detail = text(buildVariableDetail(sorted[0]!, result.findings, 80, colors));
    expect(detail).toContain("Project");
    expect(detail).toContain("k8s");
    const findingDetail = text(
      buildFindingDetail(projectFinding, undefined, "/work/ws", 80, false, colors),
    );
    expect(findingDetail).toContain("Project");
    expect(findingDetail).toContain("service-a/envpilot.toml");
    expect(findingDetail).toContain("unresolved");
  });

  test("diff and sync detail builders render env file changes", () => {
    const diff = text(
      buildDiffDetail(
        {
          left: ".env.example",
          right: ".env.local",
          entries: [
            {
              key: "API_URL",
              status: "onlyLeft",
              leftValue: "https://example.com",
              leftLine: 1,
              masked: false,
            },
          ],
          leftErrors: [],
          rightErrors: [],
        },
        80,
        colors,
      ),
    );
    expect(diff).toContain("API_URL");
    expect(diff).toContain("only in left");

    const sync = text(
      buildSyncDetail(".env.example", ".env.local", ["API_URL", "PORT"], 80, colors, "confirm"),
    );
    expect(sync).toContain("API_URL=");
    expect(sync).toContain("PORT=");
  });

  test("palette exposes sync and diff actions", () => {
    const commands = buildCommands({
      cyclePane: noop,
      openSearch: noop,
      cycleFilters: noop,
      cycleSort: noop,
      clearFilters: noop,
      openSettings: noop,
      toggleBackground: noop,
      cycleBorder: noop,
      nextTheme: noop,
      refresh: noop,
      applySelectedFixes: noop,
      openShortcuts: noop,
      openRuleHelp: noop,
      openDoctor: noop,
      previewGenerate: noop,
      openGenerateDialog: noop,
      previewSync: noop,
      openSyncDialog: noop,
      showDiff: noop,
      ignoreSelected: noop,
      openInEditor: noop,
      quit: noop,
    });
    const ids = commands.map((command) => command.id);
    expect(ids).toEqual(expect.arrayContaining(["preview-sync", "sync", "diff"]));
  });
});
