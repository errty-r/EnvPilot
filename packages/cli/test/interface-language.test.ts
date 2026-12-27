import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..", "..", "..");
const uiSources = [
  "packages/cli/src/index.ts",
  "packages/cli/src/format.ts",
  "packages/tui/src/app.tsx",
  "packages/tui/src/index.tsx",
  "packages/tui/src/args.ts",
  "packages/config/src/app-config.ts",
  "packages/config/src/themes.ts",
];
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
