import { isAbsolute, relative, resolve } from "node:path";
import {
  analyzeOnce,
  applyFixesOnce,
  diffEnvOnce,
  doctorOnce,
  EngineError,
  generateExampleOnce,
  ignoreRuleOnce,
  rulesOnce,
  syncEnvOnce,
  type AnalysisResult,
} from "@envpilot/engine";
import pkg from "../../package.json";
import { buildContext } from "./context";

export const MCP_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"] as const;
export const MCP_LATEST_PROTOCOL_VERSION = "2025-06-18";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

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
        ...ROOT_SCHEMA,
      },
      required: ["entry"],
    },
  },
];

function insideRoot(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function str(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function bool(params: Record<string, unknown>, key: string): boolean {
  return params[key] === true;
}

function rootFrom(params: Record<string, unknown>, defaultRoot: string): string {
  const value = str(params, "root");
  return value ? resolve(defaultRoot, value) : defaultRoot;
}

function parseEntry(raw: string): { rule: string; variable?: string } {
  const trimmed = raw.trim();
  const separator = trimmed.indexOf(":");
  if (separator === -1) return { rule: trimmed };
  const rule = trimmed.slice(0, separator).trim();
  const variable = trimmed.slice(separator + 1).trim();
  return variable ? { rule, variable } : { rule };
}

async function callTool(
  name: string,
  params: Record<string, unknown>,
  defaultRoot: string,
): Promise<unknown> {
  switch (name) {
    case "envpilot_analyze": {
      const result = await analyzeOnce(rootFrom(params, defaultRoot));
      return buildContext(result);
    }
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
      const left = resolve(root, leftName);
      const right = resolve(root, rightName);
      if (!insideRoot(root, left) || !insideRoot(root, right)) {
        throw new Error("`left` and `right` must be files inside the project root");
      }
      return diffEnvOnce(left, right);
    }
    case "envpilot_generate":
      return generateExampleOnce(rootFrom(params, defaultRoot), bool(params, "write"));
    case "envpilot_sync": {
      const root = rootFrom(params, defaultRoot);
      const from = str(params, "from") ?? ".env.example";
      const to = str(params, "to") ?? ".env.local";
      const source = resolve(root, from);
      const target = resolve(root, to);
      if (!insideRoot(root, source) || !insideRoot(root, target)) {
        throw new Error("`from` and `to` must be files inside the project root");
      }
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
      const { rule, variable } = parseEntry(entry);
      if (!rule) throw new Error("rule id must not be empty");
      const rules = await rulesOnce();
      if (!rules.some((candidate) => candidate.id === rule)) {
        throw new Error(`unknown rule "${rule}". Run envpilot_rules to list rules.`);
      }
      return ignoreRuleOnce(root, rule, variable);
    }
    default:
      throw new Error(`unknown tool "${name}"`);
  }
}

export interface McpResponse {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Handles one MCP JSON-RPC message. Returns null for notifications. */
export async function handleMcpMessage(
  message: JsonRpcRequest,
  defaultRoot: string,
): Promise<McpResponse | null> {
  const isNotification = message.id === undefined || message.id === null;
  const reply = (result: unknown): McpResponse => ({
    jsonrpc: "2.0",
    ...(isNotification ? {} : { id: message.id }),
    result,
  });
  const error = (code: number, text: string): McpResponse => ({
    jsonrpc: "2.0",
    ...(isNotification ? {} : { id: message.id }),
    error: { code, message: text },
  });
  const params = message.params ?? {};

  if (isNotification) return null;

  switch (message.method) {
    case "initialize": {
      const requested = str(params, "protocolVersion");
      const protocolVersion =
        requested && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : MCP_LATEST_PROTOCOL_VERSION;
      return reply({
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "envpilot", version: pkg.version },
        instructions:
          "EnvPilot is a project configuration linter. Start with envpilot_analyze; inspect rules with envpilot_rules/envpilot_explain; preview writes with envpilot_fix/envpilot_generate/envpilot_sync and only pass write=true when the user asked to change files. Never delete keys from .env.example; envpilot_ignore updates envpilot.toml atomically.",
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: MCP_TOOLS });
    case "tools/call": {
      const name = str(params, "name");
      if (!name) return error(-32602, "`name` is required");
      const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
      if (!MCP_TOOLS.some((tool) => tool.name === name)) {
        return error(-32602, `unknown tool "${name}"`);
      }
      try {
        const result = await callTool(name, args, defaultRoot);
        return reply({
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        });
      } catch (err) {
        const text = err instanceof EngineError || err instanceof Error ? err.message : String(err);
        return reply({
          content: [{ type: "text", text }],
          isError: true,
        });
      }
    }
    default:
      return error(-32601, `unknown method "${message.method}"`);
  }
}
