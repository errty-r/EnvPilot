import { describe, expect, test } from "bun:test";
import { parseTuiArgs } from "../src/lib/args";

describe("TUI argument parser", () => {
  test("defaults to the current directory", () => {
    expect(parseTuiArgs([], "/work/app")).toEqual({ help: false, root: "/work/app" });
  });

  test("accepts a positional project path", () => {
    const parsed = parseTuiArgs(["fixtures/basic"], "/work");
    expect(parsed.root).toBe("fixtures/basic");
  });

  test("parses theme and config options in both forms", () => {
    expect(parseTuiArgs(["--theme", "tokyo-night", "--config", "/tmp/c.toml"])).toMatchObject({
      theme: "tokyo-night",
      config: "/tmp/c.toml",
    });
    expect(parseTuiArgs(["--theme=dracula", "--config=/tmp/c.toml"])).toMatchObject({
      theme: "dracula",
      config: "/tmp/c.toml",
    });
    expect(parseTuiArgs(["--theme", "system"]).theme).toBe("system");
  });

  test("rejects unknown themes", () => {
    expect(() => parseTuiArgs(["--theme", "no-such-theme"])).toThrow(/unknown theme/);
    expect(() => parseTuiArgs(["--theme"])).toThrow(/requires a value/);
    expect(() => parseTuiArgs(["--theme=nord", "--theme"])).toThrow(/requires a value/);
  });

  test("background flags and last-one-wins", () => {
    expect(parseTuiArgs(["--no-background"]).background).toBe(false);
    expect(parseTuiArgs(["--transparent"]).background).toBe(false);
    expect(parseTuiArgs(["--background"]).background).toBe(true);
    expect(parseTuiArgs(["--no-background", "--background"]).background).toBe(true);
    expect(parseTuiArgs(["--background", "--no-background"]).background).toBe(false);
  });

  test("parses border style in both forms", () => {
    expect(parseTuiArgs(["--border", "straight"]).border).toBe("straight");
    expect(parseTuiArgs(["--border=rounded"]).border).toBe("rounded");
    expect(parseTuiArgs([]).border).toBeUndefined();
  });

  test("rejects invalid border styles", () => {
    expect(() => parseTuiArgs(["--border", "curvy"])).toThrow(/unknown border style/);
    expect(() => parseTuiArgs(["--border"])).toThrow(/requires a value/);
  });

  test("help flag", () => {
    expect(parseTuiArgs(["--help"]).help).toBe(true);
    expect(parseTuiArgs(["-h"]).help).toBe(true);
  });

  test("rejects unknown options and extra positionals", () => {
    expect(() => parseTuiArgs(["--bogus"])).toThrow(/unknown option/);
    expect(() => parseTuiArgs(["a", "b"])).toThrow(/unexpected argument/);
    expect(() => parseTuiArgs(["--config"])).toThrow(/requires a value/);
  });

  test("double dash treats the next argument as a path", () => {
    expect(parseTuiArgs(["--", "--weird-dir"]).root).toBe("--weird-dir");
  });

  test("workspace, project and project-config flags are parsed", () => {
    expect(
      parseTuiArgs([
        "--workspace",
        "/work/ws",
        "--project",
        "service-a",
        "--project-config",
        "/work/ws/service-a/envpilot.toml",
      ]),
    ).toMatchObject({
      workspace: "/work/ws",
      project: "service-a",
      projectConfig: "/work/ws/service-a/envpilot.toml",
    });
    expect(parseTuiArgs(["--project=api"]).project).toBe("api");
    expect(() => parseTuiArgs(["--workspace"])).toThrow(/requires a value/);
  });
});
