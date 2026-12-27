#!/usr/bin/env bun
/**
 * Builds EnvPilot distribution artifacts into ./dist using AOT compilation:
 *   - envpilot-engine  (Rust, release)
 *   - envpilot         (CLI, Bun AOT executable)
 *   - envpilot-tui     (TUI, Bun AOT executable with OpenTUI)
 *
 * The TS binaries resolve `envpilot-engine` next to themselves, so `dist/` is
 * self-contained and can be copied anywhere as a unit. Requires Bun >= 1.5.
 */
import { $ } from "bun";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
process.chdir(root);

const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });

const skipRust = process.argv.includes("--skip-rust");
if (!skipRust) {
  console.log("▸ building Rust engine (release)…");
  await $`cargo build --release -p envpilot-engine`;
}

const exe = process.platform === "win32" ? ".exe" : "";
const engineSrc = join(root, "target", "release", `envpilot-engine${exe}`);
const engineDebug = join(root, "target", "debug", `envpilot-engine${exe}`);
const source = existsSync(engineSrc) ? engineSrc : engineDebug;
if (!existsSync(source)) {
  console.error("envpilot-engine binary not found; run cargo build -p envpilot-engine first");
  process.exit(1);
}

const compileTargets: Array<{ entry: string; out: string }> = [
  { entry: "packages/cli/src/index.ts", out: "envpilot" },
  { entry: "packages/tui/src/index.tsx", out: "envpilot-tui" },
];

for (const target of compileTargets) {
  console.log(`▸ AOT-compiling ${target.out}…`);
  const outfile = join(dist, `${target.out}${exe}`);
  rmSync(outfile, { force: true });
  await $`bun build ${target.entry} --compile --aot --minify --outfile ${outfile}`.quiet();
  if (process.platform !== "win32") chmodSync(outfile, 0o755);
}

copyFileSync(source, join(dist, `envpilot-engine${exe}`));
if (process.platform !== "win32") chmodSync(join(dist, `envpilot-engine${exe}`), 0o755);

console.log("✔ dist ready:");
for (const name of ["envpilot", "envpilot-tui", "envpilot-engine"]) {
  const path = join(dist, `${name}${exe}`);
  if (existsSync(path)) console.log(`  ${path}`);
}
