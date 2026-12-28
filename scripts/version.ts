#!/usr/bin/env bun
/**
 * Single source of truth for the workspace version:
 *   bun run scripts/version.ts check [tag]
 *   bun run scripts/version.ts set <version>
 *
 * `Cargo.toml` (`workspace.package.version`) is authoritative; this script keeps
 * `Cargo.lock` and every package.json in sync and validates release tags.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function fail(message: string): never {
  console.error(`version: ${message}`);
  process.exit(1);
}

function cargoVersion(): string {
  const text = readFileSync(join(root, "Cargo.toml"), "utf8");
  const section = text.match(/\[workspace\.package\]([\s\S]*?)(?:\n\[|$)/);
  const version = section?.[1]?.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];
  if (!version) fail("cannot find [workspace.package] version in Cargo.toml");
  return version;
}

function packageJsonFiles(): string[] {
  const files = [join(root, "package.json")];
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(root, "packages", entry.name, "package.json");
    if (existsSync(file)) files.push(file);
  }
  return files;
}

function check(tag?: string): void {
  const version = cargoVersion();
  const problems: string[] = [];
  for (const file of packageJsonFiles()) {
    const pkg = JSON.parse(readFileSync(file, "utf8")) as { version?: string };
    if (pkg.version !== version) {
      problems.push(`${file.slice(root.length + 1)} has version ${pkg.version ?? "(missing)"}`);
    }
  }
  const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
  for (const name of ["envpilot-core", "envpilot-engine"]) {
    const pattern = new RegExp(`(name = "${name}"\\nversion = ")([^"]+)(")`);
    const locked = lock.match(pattern)?.[2];
    if (locked !== version)
      problems.push(`Cargo.lock ${name} has version ${locked ?? "(missing)"}`);
  }
  if (tag) {
    const normalized = tag.startsWith("v") ? tag : `v${tag}`;
    if (normalized !== `v${version}`) {
      problems.push(`release tag ${tag} does not match workspace version v${version}`);
    }
  }
  if (problems.length > 0) fail(problems.join("; "));
  console.log(`Version OK: v${version}`);
}

function setVersion(next: string): void {
  if (!semver.test(next)) fail(`invalid semver "${next}"`);
  const cargoPath = join(root, "Cargo.toml");
  const cargo = readFileSync(cargoPath, "utf8");
  const section = cargo.match(/\[workspace\.package\]([\s\S]*?)(?:\n\[|$)/);
  if (!section) fail("cannot find [workspace.package] in Cargo.toml");
  const nextSection = section[0].replace(/^(\s*version\s*=\s*")[^"]+(")/m, `$1${next}$2`);
  writeFileSync(cargoPath, cargo.replace(section[0], nextSection));

  for (const file of packageJsonFiles()) {
    const pkg = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    pkg.version = next;
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  }

  const lockPath = join(root, "Cargo.lock");
  let lock = readFileSync(lockPath, "utf8");
  for (const name of ["envpilot-core", "envpilot-engine"]) {
    lock = lock.replace(new RegExp(`(name = "${name}"\\nversion = ")[^"]+(")`), `$1${next}$2`);
  }
  writeFileSync(lockPath, lock);
  console.log(`Version set to v${next}`);
}

const [command = "check", value] = process.argv.slice(2);
if (command === "check") {
  const tag =
    value ?? (process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined);
  check(tag);
} else if (command === "set") {
  if (!value) fail("usage: version.ts set <version>");
  setVersion(value);
} else {
  fail(`unknown command "${command}" (expected check or set)`);
}
