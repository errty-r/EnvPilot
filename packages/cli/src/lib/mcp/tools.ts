import { resolve } from "node:path";
import {
  analyzeOnce,
  applyFixesOnce,
  diffEnvOnce,
  doctorOnce,
  generateExampleOnce,
  ignoreRuleOnce,
  rulesOnce,
  syncEnvOnce,
  type AnalysisResult,
  type AnalyzeOptions,
} from "@envpilot/engine";
import { filterResultToFiles } from "../baseline";
import { changedFiles } from "../changed";
import { buildContext } from "../context";
import { isInsideRoot, resolveInsideRoot } from "../project-path";
import { parseRuleEntry } from "../rule-entry";
import type { McpTool } from "./protocol";

const ROOT_SCHEMA = {
  root: {
    type: "string",
    description: "Project root directory (defaults to the directory passed to `envpilot mcp`).",
  },
};

export const MCP_TOOLS: McpTool[] = [
  {
    name: "envpilot_analyze",
    description:
      "Analyze the project and return a compact brief: env files, findings, available fixes and suggested next commands.",
    inputSchema: { type: "object", properties: { ...ROOT_SCHEMA } },
  },
  {
    name: "envpilot_doctor",
    description: "Check the engine, project configuration, git, env files and analysis health.",
    inputSchema: { type: "object", properties: { ...ROOT_SCHEMA } },
  },
  {
    name: "envpilot_rules",
    description: "List EnvPilot rules with descriptions, severity and fix hints.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Optional category filter (security, ci, ...)." },
      },
    },
  },
  {
    name: "envpilot_explain",
    description: "Show documentation and configuration snippets for one rule id.",
    inputSchema: {
      type: "object",
      properties: { rule: { type: "string", description: "Rule id." } },
      required: ["rule"],
    },
  },
  {
    name: "envpilot_diff",
    description: "Compare two dotenv files relative to the project root; secret values are masked.",
    inputSchema: {
      type: "object",
      properties: {
        left: { type: "string" },
        right: { type: "string" },
        ...ROOT_SCHEMA,
      },
      required: ["left", "right"],
    },
  },
  {
    name: "envpilot_config_inspect",
    description:
      "Inspect the workspace: applied config files, discovered projects and scanned files.",
    inputSchema: { type: "object", properties: { ...ROOT_SCHEMA } },
  },
  {
    name: "envpilot_config_validate",
    description:
      "Validate project and workspace envpilot.toml configs and report config-error findings.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOT_SCHEMA,
        config: { type: "string", description: "Optional explicit config file." },
      },
    },
  },
  {
    name: "envpilot_check",
    description:
      "Run analysis with optional project, explicit config or changed-only filtering; returns findings, summary and config sources.",
    inputSchema: {
      type: "object",
      properties: {
        ...ROOT_SCHEMA,
        project: { type: "string" },
        config: { type: "string" },
        changed_only: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "envpilot_generate",
    description:
      "Preview (default) or append missing keys to .env.example files with empty values. Set write=true only when the user asked to apply changes.",
    inputSchema: {
      type: "object",
      properties: {
        write: { type: "boolean", default: false },
        ...ROOT_SCHEMA,
      },
    },
  },
  {
    name: "envpilot_sync",
    description:
      "Preview (default) or append keys missing from a target dotenv file using the source file. Set write=true only when the user asked to apply changes.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", default: ".env.example" },
        to: { type: "string", default: ".env.local" },
        write: { type: "boolean", default: false },
        ...ROOT_SCHEMA,
      },
    },
  },
  {
    name: "envpilot_fix",
    description:
      "Preview (default) or apply automatic fixes. Use safe=true to restrict to safe fixes. Set write=true only when the user asked to apply changes; a backup is created.",
    inputSchema: {
      type: "object",
      properties: {
        write: { type: "boolean", default: false },
        safe: { type: "boolean", default: false },
        ...ROOT_SCHEMA,
      },
    },
  },
  {
    name: "envpilot_ignore",
    description:
      "Add a rule or rule:VARIABLE entry to the project ignore list in envpilot.toml. Writes the project config.",
    inputSchema: {
      type: "object",
      properties: {
        entry: { type: "string", description: "rule or rule:VARIABLE" },
        project: { type: "string", description: "Optional workspace project config to edit." },
        ...ROOT_SCHEMA,
      },
      required: ["entry"],
    },
  },
];

function str(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function bool(params: Record<string, unknown>, key: string): boolean {
  return params[key] === true;
}

function optionsFrom(params: Record<string, unknown>, defaultRoot: string) {
  const root = rootFrom(params, defaultRoot);
  const configValue = str(params, "config");
  const configPath = configValue ? resolveInsideRoot(root, configValue, "`config`") : undefined;
  const project = str(params, "project");
  return { root, configPath, project };
}

function rootFrom(params: Record<string, unknown>, defaultRoot: string): string {
  const value = str(params, "root");
  if (!value) return defaultRoot;
  const root = resolve(defaultRoot, value);
  if (!isInsideRoot(defaultRoot, root, true)) {
    throw new Error("`root` must stay inside the MCP project root");
  }
  return root;
}

/** Executes one MCP tool by name. Errors are returned by the server as tool errors. */
export async function callTool(
  name: string,
  params: Record<string, unknown>,
  defaultRoot: string,
): Promise<unknown> {
  switch (name) {
    case "envpilot_analyze":
      return buildContext(await analyzeOnce(rootFrom(params, defaultRoot)));
    case "envpilot_doctor":
      return doctorOnce(rootFrom(params, defaultRoot));
    case "envpilot_rules": {
      const rules = await rulesOnce();
      const category = str(params, "category");
      return category ? rules.filter((rule) => rule.category === category) : rules;
    }
    case "envpilot_explain": {
      const ruleId = str(params, "rule");
      if (!ruleId) throw new Error("`rule` is required");
      const rules = await rulesOnce();
      const rule = rules.find((candidate) => candidate.id === ruleId);
      if (!rule) throw new Error(`unknown rule "${ruleId}". Run envpilot_rules to list rules.`);
      return rule;
    }
    case "envpilot_diff": {
      const root = rootFrom(params, defaultRoot);
      const leftName = str(params, "left");
      const rightName = str(params, "right");
      if (!leftName || !rightName) throw new Error("`left` and `right` are required");
      const left = resolveInsideRoot(root, leftName, "`left`");
      const right = resolveInsideRoot(root, rightName, "`right`");
      return diffEnvOnce(left, right);
    }
    case "envpilot_config_inspect": {
      const { root, configPath } = optionsFrom(params, defaultRoot);
      const result = await analyzeOnce(root, configPath ? { configPath } : undefined);
      const projects = [
        ...new Set(
          [...result.findings, ...result.variables]
            .map((item) => ("project" in item ? item.project : undefined))
            .filter((value): value is string => Boolean(value)),
        ),
      ].toSorted();
      return {
        root: result.root,
        configSources: result.configSources ?? [],
        projects,
        files: result.files.map((file) => ({ path: file.path, kind: file.kind })),
      };
    }
    case "envpilot_config_validate": {
      const { root, configPath } = optionsFrom(params, defaultRoot);
      const result = await analyzeOnce(root, configPath ? { configPath } : undefined);
      const findings = result.findings.filter((finding) => finding.rule === "config-error");
      return {
        ok: findings.length === 0,
        configSources: result.configSources ?? [],
        findings,
      };
    }
    case "envpilot_check": {
      const { root, configPath, project } = optionsFrom(params, defaultRoot);
      const options: AnalyzeOptions = {};
      if (configPath) options.configPath = configPath;
      if (project) options.project = project;
      let result = await analyzeOnce(root, options);
      if (bool(params, "changed_only")) {
        const files = new Set(changedFiles(root, "HEAD"));
        result = filterResultToFiles(result, files);
      }
      return result;
    }
    case "envpilot_generate":
      return generateExampleOnce(rootFrom(params, defaultRoot), bool(params, "write"));
    case "envpilot_sync": {
      const root = rootFrom(params, defaultRoot);
      const from = str(params, "from") ?? ".env.example";
      const to = str(params, "to") ?? ".env.local";
      const source = resolveInsideRoot(root, from, "`from`");
      const target = resolveInsideRoot(root, to, "`to`");
      if (source === target) throw new Error("`from` and `to` must be different files");
      return syncEnvOnce(source, target, bool(params, "write"));
    }
    case "envpilot_fix": {
      const root = rootFrom(params, defaultRoot);
      const safeOnly = bool(params, "safe");
      const analysis: AnalysisResult = await analyzeOnce(root);
      const fixes = safeOnly
        ? analysis.fixes.filter((fix) => fix.safety === "safe")
        : analysis.fixes;
      if (!bool(params, "write")) {
        return { written: false, fixes, hint: "Preview only; call with write=true to apply." };
      }
      if (fixes.length === 0) {
        return {
          written: true,
          outcome: { applied: 0, files: [], errors: [] },
          result: analysis,
        };
      }
      return applyFixesOnce(
        root,
        fixes.map((fix) => fix.id),
        true,
      );
    }
    case "envpilot_ignore": {
      const root = rootFrom(params, defaultRoot);
      const entry = str(params, "entry");
      if (!entry) throw new Error("`entry` is required");
      const { rule, variable } = parseRuleEntry(entry);
      if (!rule) throw new Error("rule id must not be empty");
      const rules = await rulesOnce();
      if (!rules.some((candidate) => candidate.id === rule)) {
        throw new Error(`unknown rule "${rule}". Run envpilot_rules to list rules.`);
      }
      return ignoreRuleOnce(root, rule, variable, str(params, "project"));
    }
    default:
      throw new Error(`unknown tool "${name}"`);
  }
}
