import { createInterface } from "node:readline";
import { resolve } from "node:path";
import type { Command } from "commander";
import { handleMcpMessage } from "../lib/mcp";

export function registerMcpCommand(program: Command): void {
  program
    .command("mcp")
    .description("run the Model Context Protocol server over stdio for coding agents")
    .argument("[path]", "default project root", ".")
    .action((path: string) => {
      const root = resolve(path);
      const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
      let chain = Promise.resolve();
      lines.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        chain = chain
          .then(async () => {
            let message;
            try {
              message = JSON.parse(trimmed);
            } catch {
              process.stdout.write(
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32700, message: "parse error" },
                })}\n`,
              );
              return;
            }
            if (!message || typeof message !== "object" || Array.isArray(message)) {
              process.stdout.write(
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "invalid request" },
                })}\n`,
              );
              return;
            }
            const response = await handleMcpMessage(message, root);
            if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
          })
          .catch((err) => {
            process.stderr.write(
              `envpilot mcp: ${err instanceof Error ? err.message : String(err)}\n`,
            );
          });
      });
      lines.on("close", () => {
        void chain.finally(() => process.exit(0));
      });
    });
}
