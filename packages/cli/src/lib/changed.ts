import { spawnSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";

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

/** Files changed since `base` plus untracked files, relative to the project root. */
export function changedFiles(root: string, base: string): string[] {
  let repoRoot: string;
  try {
    repoRoot = git(root, ["rev-parse", "--show-toplevel"]).trim();
  } catch (error) {
    throw new Error(
      `--changed-only requires a git repository (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
  const diff = git(repoRoot, ["diff", "--name-only", "-z", base]);
  const untracked = git(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const files = new Set<string>();
  for (const raw of `${diff}\0${untracked}`.split("\0")) {
    if (!raw) continue;
    const abs = resolve(repoRoot, raw);
    const rel = relative(root, abs).replaceAll("\\", "/");
    if (rel && !rel.startsWith("../") && rel !== ".." && !isAbsolute(rel)) {
      files.add(rel);
    }
  }
  return [...files].toSorted();
}
