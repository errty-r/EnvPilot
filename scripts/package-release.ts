#!/usr/bin/env bun
/**
 * Packages dist/ binaries, shell completions and docs into a release archive:
 *   bun run scripts/package-release.ts [target]
 *
 * Archive: release/envpilot-v<version>-<target>.tar.gz (or .zip on Windows).
 */
import { $ } from "bun";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
process.chdir(root);

function cargoVersion(): string {
  const text = readFileSync(join(root, "Cargo.toml"), "utf8");
  const section = text.match(/\[workspace\.package\]([\s\S]*?)(?:\n\[|$)/);
  const version = section?.[1]?.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];
  if (!version) {
    console.error("cannot find [workspace.package] version in Cargo.toml");
    process.exit(1);
  }
  return version;
}

function hostTarget(): string | undefined {
  if (process.platform === "linux" && process.arch === "x64") return "x86_64-unknown-linux-gnu";
  if (process.platform === "darwin" && process.arch === "arm64") return "aarch64-apple-darwin";
  if (process.platform === "darwin" && process.arch === "x64") return "x86_64-apple-darwin";
  if (process.platform === "win32" && process.arch === "x64") return "x86_64-pc-windows-msvc";
  return undefined;
}

const host = hostTarget();
const target = process.argv[2] ?? process.env.TARGET ?? host;
if (!target) {
  console.error(`unsupported host ${process.platform}/${process.arch}; pass the target explicitly`);
  process.exit(1);
}
const version = cargoVersion();
const tag = `v${version}`;
const isWindows = target.includes("windows");
const exe = isWindows ? ".exe" : "";
const dist = join(root, "dist");
const releaseDir = join(root, "release");
const staging = join(releaseDir, `envpilot-${tag}-${target}`);
const archive = join(releaseDir, `envpilot-${tag}-${target}.${isWindows ? "zip" : "tar.gz"}`);

const binaries = ["envpilot", "envpilot-tui", "envpilot-engine"];
for (const name of binaries) {
  if (!existsSync(join(dist, `${name}${exe}`))) {
    console.error(`missing dist/${name}${exe}; run \`bun run compile\` first`);
    process.exit(1);
  }
}

rmSync(staging, { recursive: true, force: true });
mkdirSync(join(staging, "completions"), { recursive: true });
for (const name of binaries) {
  const source = join(dist, `${name}${exe}`);
  const destination = join(staging, `${name}${exe}`);
  copyFileSync(source, destination);
  if (!isWindows) chmodSync(destination, 0o755);
}

const cli = join(dist, `envpilot${exe}`);
const cliCommand = target === host ? [cli] : ["bun", join(root, "packages/cli/src/index.ts")];
const completions: Array<[string, string]> = [
  ["bash", "envpilot.bash"],
  ["zsh", "_envpilot"],
  ["fish", "envpilot.fish"],
];
for (const [shell, file] of completions) {
  const result = Bun.spawnSync([...cliCommand, "completions", shell], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    console.error(`failed to generate ${shell} completions: ${result.stderr.toString()}`);
    process.exit(1);
  }
  writeFileSync(join(staging, "completions", file), result.stdout);
}

for (const doc of ["README.md", "LICENSE"]) {
  const source = join(root, doc);
  if (existsSync(source)) copyFileSync(source, join(staging, doc));
}

rmSync(archive, { force: true });
if (isWindows) {
  await $`powershell -NoProfile -Command Compress-Archive -Path ${join(staging, "*")} -DestinationPath ${archive}`.quiet();
} else {
  await $`tar -czf ${archive} -C ${staging} .`.quiet();
}
rmSync(staging, { recursive: true, force: true });
console.log(`✔ packaged ${archive}`);
