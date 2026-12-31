import { EngineError } from "@envpilot/engine";
import pkg from "../../../package.json";
import {
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  type JsonRpcRequest,
  type McpResponse,
} from "./protocol";
import { MCP_TOOLS, callTool } from "./tools";

function str(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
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
          "EnvPilot is a project configuration linter. Start with envpilot_analyze; inspect configs with envpilot_config_inspect/envpilot_config_validate; inspect rules with envpilot_rules/envpilot_explain; preview writes with envpilot_fix/envpilot_generate/envpilot_sync and only pass write=true when the user asked to change files. Never delete keys from .env.example; envpilot_ignore updates envpilot.toml atomically and accepts project= for workspace services.",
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
