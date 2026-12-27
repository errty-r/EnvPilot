/** Builds shell commands for opening a file at a line in the user's `$EDITOR`. */

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const GOTO_EDITORS = new Set(["code", "code-insiders", "codium", "cursor", "windsurf", "vscodium"]);
const COLON_EDITORS = new Set(["subl", "sublime_text", "zed", "zeditor"]);

/**
 * Returns a shell command suitable for `sh -c` that opens `filePath` at `line`
 * in `editor` (which may contain arguments, e.g. `code --wait`).
 */
export function buildEditorCommand(
  editor: string | undefined,
  filePath: string,
  line?: number,
): string {
  const trimmed = (editor ?? "").trim() || "vi";
  const base = (trimmed.split(/\s+/)[0] ?? "vi").split("/").pop() ?? "vi";
  const quotedPath = shellQuote(filePath);

  if (line === undefined) {
    return `${trimmed} ${quotedPath}`;
  }
  if (GOTO_EDITORS.has(base)) {
    return `${trimmed} --goto ${shellQuote(`${filePath}:${line}`)}`;
  }
  if (COLON_EDITORS.has(base)) {
    return `${trimmed} ${shellQuote(`${filePath}:${line}`)}`;
  }
  return `${trimmed} +${line} ${quotedPath}`;
}
