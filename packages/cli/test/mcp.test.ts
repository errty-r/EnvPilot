import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, copyFixture, fixture, tempDir } from "./helpers/cli";

describe("envpilot CLI", () => {
  test("mcp serves tools over stdio and gates writes", async () => {
    const temp = copyFixture();
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "envpilot_analyze", arguments: {} },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "envpilot_fix", arguments: { write: false } },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "envpilot_generate", arguments: { write: true } },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "envpilot_explain", arguments: { rule: "not-a-rule" } },
      },
    ];
    const proc = Bun.spawn(["bun", cli, "mcp", temp], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, NO_COLOR: "1" },
    });
    proc.stdin.write(`${requests.map((r) => JSON.stringify(r)).join("\n")}\n`);
    proc.stdin.end();
    const stdout = await new Response(proc.stdout).text();
    const code = await proc.exited;
    expect(code).toBe(0);
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(responses[0].result.protocolVersion).toBe("2025-06-18");
    expect(responses[1].result.tools.map((t: { name: string }) => t.name)).toContain(
      "envpilot_analyze",
    );
    const brief = JSON.parse(responses[2].result.content[0].text);
    expect(brief.contextVersion).toBe(1);
    const preview = JSON.parse(responses[3].result.content[0].text);
    expect(preview.written).toBe(false);
    expect(readFileSync(join(temp, ".env.local"), "utf8")).not.toContain("NODE_ENV=development");
    const generated = JSON.parse(responses[4].result.content[0].text);
    expect(generated.generation.written).toBe(true);
    expect(readFileSync(join(temp, ".env.example"), "utf8")).toContain("MISSING_VAR=");
    expect(responses[5].result.isError).toBe(true);
    expect(responses[5].result.content[0].text).toContain("unknown rule");
  });

  test("mcp keeps project roots and file paths inside the served root", async () => {
    const temp = copyFixture();
    const outside = tempDir("envpilot-cli-outside-");
    writeFileSync(join(outside, ".env.example"), "OUTSIDE=1\n");
    const requests = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "envpilot_ignore",
          arguments: { root: outside, entry: "missing-local:OUTSIDE" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "envpilot_ignore",
          arguments: { root: "..", entry: "missing-local:OUTSIDE" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "envpilot_sync",
          arguments: { to: "../outside.env", write: true },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "envpilot_ignore",
          arguments: { root: ".", entry: "missing-local:OUTSIDE" },
        },
      },
    ];
    const proc = Bun.spawn(["bun", cli, "mcp", temp], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, NO_COLOR: "1" },
    });
    proc.stdin.write(`${requests.map((r) => JSON.stringify(r)).join("\n")}\n`);
    proc.stdin.end();
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses[0].result.isError).toBe(true);
    expect(responses[0].result.content[0].text).toContain("inside the MCP project root");
    expect(responses[1].result.isError).toBe(true);
    expect(responses[2].result.isError).toBe(true);
    expect(responses[2].result.content[0].text).toContain("inside the project root");
    expect(responses[3].result.isError).not.toBe(true);
    expect(existsSync(join(outside, "envpilot.toml"))).toBe(false);
    expect(readFileSync(join(temp, "envpilot.toml"), "utf8")).toContain("missing-local:OUTSIDE");
  });

  test("mcp rejects unknown methods and malformed input", async () => {
    const proc = Bun.spawn(["bun", cli, "mcp", fixture], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "nope" })}\nnot-json\n`);
    proc.stdin.end();
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses[0].error.code).toBe(-32601);
    expect(responses[1].error.code).toBe(-32700);
  });
});
