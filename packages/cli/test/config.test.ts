import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { copyFixture, fixture, run, tempDir } from "./helpers/cli";

describe("envpilot CLI", () => {
  test("check supports workspace, project and explicit config selection", async () => {
    const temp = tempDir("envpilot-cli-workspace-");
    mkdirSync(join(temp, "service-a"), { recursive: true });
    mkdirSync(join(temp, "service-b"), { recursive: true });
    writeFileSync(join(temp, "envpilot.toml"), 'projects = ["service-a", "service-b"]\n');
    writeFileSync(join(temp, "service-a", "envpilot.toml"), '[types]\nPORT = "string"\n');
    writeFileSync(join(temp, "service-a", ".env.example"), "PORT=3000\n");
    writeFileSync(join(temp, "service-a", ".env.local"), "PORT=bad\n");
    writeFileSync(join(temp, "service-b", "envpilot.toml"), '[types]\nPORT = "port"\n');
    writeFileSync(join(temp, "service-b", ".env.example"), "PORT=3000\n");
    writeFileSync(join(temp, "service-b", ".env.local"), "PORT=bad\n");

    const onlyA = await run([
      "check",
      temp,
      "--format",
      "json",
      "--fail-on",
      "never",
      "--project",
      "service-a",
    ]);
    expect(onlyA.code).toBe(0);
    const resultA = JSON.parse(onlyA.stdout);
    expect(resultA.findings.filter((f: { rule: string }) => f.rule === "invalid-format")).toEqual(
      [],
    );
    expect(resultA.variables.every((v: { project?: string }) => v.project === "service-a")).toBe(
      true,
    );

    const onlyB = await run([
      "check",
      "--workspace",
      temp,
      "--format",
      "json",
      "--fail-on",
      "never",
      "--project",
      "service-b",
    ]);
    const resultB = JSON.parse(onlyB.stdout);
    const invalid = resultB.findings.filter((f: { rule: string }) => f.rule === "invalid-format");
    expect(invalid.length).toBe(1);
    expect(invalid[0]).toMatchObject({
      variable: "PORT",
      project: "service-b",
      configSource: "service-b/envpilot.toml",
    });

    const explicit = await run([
      "check",
      "--config",
      join(temp, "service-a", "envpilot.toml"),
      "--format",
      "json",
      "--fail-on",
      "never",
    ]);
    const resultExplicit = JSON.parse(explicit.stdout);
    expect(resultExplicit.root).toBe(join(temp, "service-a"));
    expect(
      resultExplicit.findings.filter((f: { rule: string }) => f.rule === "invalid-format"),
    ).toEqual([]);
    expect(resultExplicit.findings.every((f: { project?: string }) => !f.project)).toBe(true);
  });

  test("ignore --project updates the service config", async () => {
    const temp = tempDir("envpilot-cli-ignore-project-");
    mkdirSync(join(temp, "service-a"), { recursive: true });
    writeFileSync(join(temp, "envpilot.toml"), 'projects = ["service-a"]\n');
    writeFileSync(join(temp, "service-a", "envpilot.toml"), "[types]\n");
    const res = await run([
      "ignore",
      "invalid-format:PORT",
      temp,
      "--project",
      "service-a",
      "--json",
    ]);
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.file).toBe("service-a/envpilot.toml");
    expect(readFileSync(join(temp, "service-a", "envpilot.toml"), "utf8")).toContain(
      "invalid-format:PORT",
    );
    expect(readFileSync(join(temp, "envpilot.toml"), "utf8")).not.toContain("invalid-format");
  });

  test("config schema prints a JSON Schema covering project config keys", async () => {
    const res = await run(["config", "schema"]);
    expect(res.code).toBe(0);
    const schema = JSON.parse(res.stdout);
    expect(schema.$schema).toContain("json-schema.org");
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining([
        "types",
        "required",
        "ignore",
        "severity",
        "exclude",
        "projects",
        "compose",
        "ci_required",
        "local_optional",
        "extra_variables",
        "section_aliases",
        "variable_aliases",
      ]),
    );
    const checkedIn = readFileSync(
      join(resolve(import.meta.dir, ".."), "..", "..", "schemas", "envpilot.schema.json"),
      "utf8",
    );
    expect(JSON.parse(res.stdout)).toEqual(JSON.parse(checkedIn));
  });

  test("config validate rejects unknown keys", async () => {
    const temp = copyFixture();
    writeFileSync(join(temp, "envpilot.toml"), 'requred = ["API_URL"]\n');
    const res = await run(["config", "validate", temp]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("requred");
  });

  test("themes lists system and many selectable themes", async () => {
    const res = await run(["themes", "--json"]);
    expect(res.code).toBe(0);
    const themes = JSON.parse(res.stdout) as Array<{
      id: string;
      name: string;
      isSystem: boolean;
      mode: string | null;
    }>;
    expect(themes[0]).toMatchObject({ id: "system", isSystem: true });
    expect(themes.length).toBeGreaterThanOrEqual(13);
    expect(themes.some((t) => t.id === "tokyo-night" && t.mode === "dark")).toBe(true);
    expect(themes.some((t) => t.mode === "light")).toBe(true);
    const text = await run(["themes"]);
    expect(text.stdout).toContain("system");
    expect(text.stdout).toContain("Tokyo Night");
  });

  test("config path, init and show use XDG_CONFIG_HOME", async () => {
    const xdg = tempDir("envpilot-cli-config-");
    const env = { XDG_CONFIG_HOME: xdg };
    const path = join(xdg, "envpilot", "config.toml");

    const pathRes = await run(["config", "path"], env);
    expect(pathRes.code).toBe(0);
    expect(pathRes.stdout.trim()).toBe(path);

    const init = await run(["config", "init"], env);
    expect(init.code).toBe(0);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('theme = "system"');

    const again = await run(["config", "init"], env);
    expect(again.code).toBe(2);

    expect(readFileSync(path, "utf8")).toContain('border = "rounded"');

    const defaults = await run(["config", "show"], env);
    expect(defaults.stdout).toContain("Theme: system");
    expect(defaults.stdout).toContain("Background: on");
    expect(defaults.stdout).toContain("Border: rounded");

    writeFileSync(path, '[ui]\ntheme = "dracula"\nbackground = false\nborder = "straight"\n');
    const shown = await run(["config", "show"], env);
    expect(shown.stdout).toContain("Theme: dracula");
    expect(shown.stdout).toContain("Background: off (transparent)");
    expect(shown.stdout).toContain("Border: straight");

    const list = await run(["themes"], env);
    expect(list.stdout).toContain("* dracula");
  });

  test("config show reports invalid values as warnings", async () => {
    const dir = tempDir("envpilot-cli-badcfg-");
    const path = join(dir, "config.toml");
    writeFileSync(path, '[ui]\ntheme = "bogus"\n');
    const res = await run(["config", "show"], { ENVPILOT_CONFIG: path });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Theme: system");
    expect(res.stdout).toContain("Warning:");
  });

  test("tui validates --theme before launching", async () => {
    const res = await run(["tui", fixture, "--theme", "bogus"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown theme");
  });

  test("tui validates --border before launching", async () => {
    const res = await run(["tui", fixture, "--border", "curvy"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown border style");
  });

  test("tui help documents appearance flags", async () => {
    const res = await run(["tui", "--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("--theme");
    expect(res.stdout).toContain("--border");
    expect(res.stdout).toContain("--no-background");
  });
});
