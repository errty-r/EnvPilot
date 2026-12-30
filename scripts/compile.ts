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
const rustTarget = process.env.RUST_TARGET?.trim() || undefined;
const bunTarget = process.env.BUN_TARGET?.trim() || undefined;
if (!skipRust) {
  console.log(`▸ building Rust engine (release${rustTarget ? ` for ${rustTarget}` : ""})…`);
  if (rustTarget) {
    await $`cargo build --release -p envpilot-engine --target ${rustTarget}`;
  } else {
    await $`cargo build --release -p envpilot-engine`;
  }
}

const exe =
  bunTarget?.includes("windows") || (!bunTarget && process.platform === "win32") ? ".exe" : "";
const engineSrc = rustTarget
  ? join(root, "target", rustTarget, "release", `envpilot-engine${exe}`)
  : join(root, "target", "release", `envpilot-engine${exe}`);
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
  console.log(`▸ ${bunTarget ? `cross-compiling ${bunTarget}` : "AOT-compiling"} ${target.out}…`);
  const outfile = join(dist, `${target.out}${exe}`);
  rmSync(outfile, { force: true });
  const args = [
    "build",
    target.entry,
    "--compile",
    ...(bunTarget ? ["--target", bunTarget] : ["--aot"]),
    "--minify",
    "--outfile",
    outfile,
  ];
  const result = Bun.spawnSync([process.execPath, ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    console.error(result.stderr.toString());
    console.error(result.stdout.toString());
    process.exit(1);
  }
  if (exe === "") chmodSync(outfile, 0o755);
}

copyFileSync(source, join(dist, `envpilot-engine${exe}`));
if (exe === "") chmodSync(join(dist, `envpilot-engine${exe}`), 0o755);

console.log("✔ dist ready:");
for (const name of ["envpilot", "envpilot-tui", "envpilot-engine"]) {
  const path = join(dist, `${name}${exe}`);
  if (existsSync(path)) console.log(`  ${path}`);
}
