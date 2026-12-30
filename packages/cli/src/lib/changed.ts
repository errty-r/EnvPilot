import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  "vendor",
  ".next",
  ".nuxt",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
]);

function git(root: string, args: string[]): string {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  if (result.error) {
    throw new Error(`git is not available: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || "").trim();
    throw new Error(detail || `git ${args.join(" ")} failed`);
  }
  return result.stdout;
}

function nestedGitRepos(root: string, depth = 0): string[] {
  if (depth > 8) return [];
  const repos: string[] = [];
  let dirs: string[];
  try {
    dirs = readdirSync(root, { withFileTypes: true, encoding: "utf8" })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    return repos;
  }
  for (const name of dirs) {
    if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
    const path = join(root, name);
    if (existsSync(join(path, ".git"))) {
      repos.push(path);
      continue;
    }
    repos.push(...nestedGitRepos(path, depth + 1));
  }
  return repos;
}

function collectChanged(repo: string, mapRoot: string, base: string, files: Set<string>): void {
  const diff = git(repo, ["diff", "--name-only", "-z", base]);
  const untracked = git(repo, ["ls-files", "--others", "--exclude-standard", "-z"]);
  for (const raw of `${diff}\0${untracked}`.split("\0")) {
    if (!raw) continue;
    const abs = resolve(repo, raw);
    const rel = relative(mapRoot, abs).replaceAll("\\", "/");
    if (rel && !rel.startsWith("../") && rel !== ".." && !isAbsolute(rel)) {
      files.add(rel);
    }
  }
}

/** Files changed since `base` plus untracked files, relative to the project root. */
export function changedFiles(root: string, base: string): string[] {
  const files = new Set<string>();
  let repoRoot: string | null = null;
  let firstError: unknown;
  try {
    repoRoot = git(root, ["rev-parse", "--show-toplevel"]).trim();
  } catch (error) {
    firstError = error;
  }
  if (repoRoot) {
    collectChanged(repoRoot, root, base, files);
  } else {
    const repos = nestedGitRepos(root);
    if (repos.length === 0) {
      throw new Error(
        `--changed-only requires a git repository (${firstError instanceof Error ? firstError.message : String(firstError)})`,
        { cause: firstError },
      );
    }
    for (const repo of repos) {
      collectChanged(repo, root, base, files);
    }
  }
  return [...files].toSorted();
}
