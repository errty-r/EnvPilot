import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { existsSync, realpathSync } from "node:fs";

/** Resolves symlinks for existing paths; falls back to resolving the nearest parent. */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    if (!existsSync(absolute)) {
      const parent = dirname(absolute);
      if (parent !== absolute) {
        try {
          return resolve(realpathSync(parent), basename(absolute));
        } catch {
          // Fall through to the lexical path when the parent is unavailable.
        }
      }
    }
    return absolute;
  }
}

/** True when `candidate` is inside `root` (or equal to it when `allowEqual`). */
export function isInsideRoot(root: string, candidate: string, allowEqual = false): boolean {
  const rel = relative(canonicalPath(root), canonicalPath(candidate));
  if (rel === "") return allowEqual;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Resolves a path relative to `root` and rejects anything outside the root. */
export function resolveInsideRoot(root: string, candidate: string, label: string): string {
  const resolved = resolve(root, candidate);
  if (!isInsideRoot(root, resolved)) {
    throw new Error(`${label} must be inside the project root`);
  }
  return resolved;
}
