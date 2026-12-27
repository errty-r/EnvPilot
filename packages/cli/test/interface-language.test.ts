import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..", "..", "..");
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(relative(root, full));
  }
  return out;
}

const uiSources = ["cli", "config", "engine", "tui"].flatMap((name) =>
  sourceFiles(resolve(root, "packages", name, "src")),
);
const engineSources = [
  "crates/envpilot-core/src/lib.rs",
  "crates/envpilot-core/src/fix.rs",
  "crates/envpilot-core/src/values.rs",
  "crates/envpilot-core/src/config.rs",
  "crates/envpilot-engine/src/main.rs",
];

describe("interface language", () => {
  test("TypeScript UI sources contain no Cyrillic characters", () => {
    for (const rel of uiSources) {
      const text = readFileSync(resolve(root, rel), "utf8");
      const match = text.match(/[А-Яа-яЁё]/);
      expect(match, `${rel} contains non-English text: ${match?.[0]}`).toBeNull();
    }
  });

  test("Rust engine messages contain no Cyrillic characters", () => {
    for (const rel of engineSources) {
      const text = readFileSync(resolve(root, rel), "utf8");
      expect(text.match(/[А-Яа-яЁё]/), `${rel} contains non-English text`).toBeNull();
    }
  });
});
