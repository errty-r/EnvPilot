import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Fix } from "@envpilot/engine";
import { paint } from "./terminal";

export function printFixPreview(root: string, fixes: Fix[], color: boolean): void {
  for (const fix of fixes) {
    const safety =
      fix.safety === "safe" ? paint("safe", "green", color) : paint("review", "yellow", color);
    const location = fix.line !== undefined ? `${fix.file}:${fix.line}` : fix.file;
    console.log(
      `${paint("•", "cyan", color)} ${paint(fix.title, "bold", color)} ${paint(`[${safety}]`, "dim", color)} ${paint(location, "dim", color)}`,
    );
    let content = "";
    try {
      content = readFileSync(join(root, fix.file), "utf8");
    } catch {
      // The engine already validated the file; nothing to preview if it vanished.
    }
    for (const edit of fix.edits) {
      const removed = content ? content.slice(edit.start, edit.end) : "";
      for (const line of removed.split("\n")) {
        if (line.length > 0) console.log(`    ${paint(`- ${line}`, "red", color)}`);
      }
      for (const line of edit.newText.split("\n")) {
        if (line.length > 0) console.log(`    ${paint(`+ ${line}`, "green", color)}`);
      }
    }
  }
}
