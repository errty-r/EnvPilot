import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXE = process.platform === "win32" ? "envpilot-engine.exe" : "envpilot-engine";

/**
 * Finds the `envpilot-engine` binary.
 *
 * Resolution order:
 * 1. `ENVPILOT_ENGINE` environment variable (explicit override);
 * 2. a sibling of the current executable (`dist/envpilot-engine` next to `dist/envpilot`);
 * 3. the platform npm package `@envpilot/engine-<platform>-<arch>`;
 * 4. the workspace Cargo target directory (development checkout; debug first, then release).
 */
export function resolveEngineBinary(): string {
  const override = process.env.ENVPILOT_ENGINE;
  if (override && existsSync(override)) {
    return override;
  }

  const candidates: string[] = [];

  // Sibling of the running binary (compiled CLI/TUI).
  const execDir = dirname(process.execPath);
  candidates.push(join(execDir, EXE));

  // Platform npm package, if installed.
  try {
    const require = createRequire(import.meta.url);
    candidates.push(
      require.resolve(`@envpilot/engine-${process.platform}-${process.arch}/bin/${EXE}`),
    );
  } catch {
    // optional platform package is not installed
  }

  // Development checkout: packages/engine/src -> repository root.
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const workspaceRoot = resolve(here, "..", "..", "..");
    // Prefer the debug build in a dev checkout: `cargo build -p envpilot-engine`
    // keeps it fresh, while target/release may be stale after code changes.
    candidates.push(join(workspaceRoot, "target", "debug", EXE));
    candidates.push(join(workspaceRoot, "target", "release", EXE));
  } catch {
    // not running from a file path (e.g. some embedded runtimes)
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `envpilot-engine binary not found. Build it with \`cargo build --release -p envpilot-engine\` ` +
      `or set ENVPILOT_ENGINE to its path. Looked in:\n${candidates.map((c) => `  - ${c}`).join("\n")}`,
  );
}
