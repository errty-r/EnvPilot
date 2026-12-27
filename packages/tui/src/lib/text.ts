import stringWidth from "string-width";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Terminal cell width of a string (CJK = 2, combining marks = 0, emoji = 2). */
export function displayWidth(text: string): number {
  return stringWidth(text);
}

function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

/** Truncates on grapheme boundaries so the result fits in `maxWidth` cells. */
export function truncate(text: string, maxWidth: number, ellipsis = "…"): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(text) <= maxWidth) return text;
  const ellipsisWidth = displayWidth(ellipsis);
  if (maxWidth <= ellipsisWidth) return ellipsisWidth <= maxWidth ? ellipsis : "";
  const limit = maxWidth - ellipsisWidth;
  let out = "";
  let width = 0;
  for (const grapheme of graphemes(text)) {
    const w = stringWidth(grapheme);
    if (width + w > limit) break;
    out += grapheme;
    width += w;
  }
  return `${out}${ellipsis}`;
}

/** Pads with spaces up to `width` terminal cells; never truncates. */
export function padEnd(text: string, width: number): string {
  const current = displayWidth(text);
  return current >= width ? text : text + " ".repeat(width - current);
}

/** Word-wraps text to `width` cells, preserving paragraph breaks and splitting long words. */
export function wrapText(text: string, width: number): string[] {
  const max = Math.max(1, Math.floor(width));
  const lines: string[] = [];

  for (const paragraph of text.split("\n")) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    let currentWidth = 0;
    const flush = () => {
      if (current.length > 0) {
        lines.push(current);
        current = "";
        currentWidth = 0;
      }
    };
    for (const word of words) {
      const wordWidth = displayWidth(word);
      if (currentWidth > 0 && currentWidth + 1 + wordWidth <= max) {
        current += ` ${word}`;
        currentWidth += 1 + wordWidth;
        continue;
      }
      if (wordWidth <= max) {
        flush();
        current = word;
        currentWidth = wordWidth;
        continue;
      }
      flush();
      let chunk = "";
      let chunkWidth = 0;
      for (const grapheme of graphemes(word)) {
        const w = stringWidth(grapheme);
        if (chunkWidth > 0 && chunkWidth + w > max) {
          lines.push(chunk);
          chunk = "";
          chunkWidth = 0;
        }
        chunk += grapheme;
        chunkWidth += w;
      }
      if (chunkWidth > 0) {
        current = chunk;
        currentWidth = chunkWidth;
      }
    }
    flush();
  }

  return lines.length > 0 ? lines : [""];
}

export function pluralize(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}
