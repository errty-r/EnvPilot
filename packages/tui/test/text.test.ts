import { describe, expect, test } from "bun:test";
import { displayWidth, padEnd, pluralize, truncate, wrapText } from "../src/lib/text";

describe("display-width aware text helpers", () => {
  test("displayWidth counts cells, not code units", () => {
    expect(displayWidth("hello")).toBe(5);
    expect(displayWidth("")).toBe(0);
    expect(displayWidth("你好")).toBe(4);
    expect(displayWidth("e\u0301")).toBe(1);
    expect(displayWidth("🚀")).toBe(2);
  });

  test("truncate keeps text within the display width and adds an ellipsis", () => {
    expect(truncate("hello world", 8)).toBe("hello w…");
    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("hello", 5)).toBe("hello");
    expect(truncate("hello", 0)).toBe("");
    expect(truncate("hello", 1)).toBe("…");
    expect(displayWidth(truncate("你好世界", 5))).toBeLessThanOrEqual(5);
    expect(truncate("你好世界", 5)).toBe("你好…");
    // Combining marks stay attached to their base character.
    expect(truncate("e\u0301abc", 3)).toBe("e\u0301a…");
    expect(displayWidth(truncate("e\u0301abc", 3))).toBe(3);
  });

  test("padEnd pads to a display width", () => {
    expect(padEnd("abc", 6)).toBe("abc   ");
    expect(padEnd("abc", 2)).toBe("abc");
    expect(padEnd("你好", 6)).toBe("你好  ");
    expect(displayWidth(padEnd("你好", 5))).toBe(5);
  });

  test("wrapText wraps words, preserves paragraph breaks and splits long words", () => {
    expect(wrapText("hello world", 5)).toEqual(["hello", "world"]);
    expect(wrapText("a b c", 10)).toEqual(["a b c"]);
    expect(wrapText("a\n\nb", 10)).toEqual(["a", "", "b"]);
    expect(wrapText("abcdefgh", 3)).toEqual(["abc", "def", "gh"]);
    expect(wrapText("你好世界", 4)).toEqual(["你好", "世界"]);
    expect(wrapText("", 10)).toEqual([""]);
    for (const line of wrapText("one two three four", 7)) {
      expect(displayWidth(line)).toBeLessThanOrEqual(7);
    }
  });

  test("pluralize handles singular and plural forms", () => {
    expect(pluralize(0, "error")).toBe("0 errors");
    expect(pluralize(1, "error")).toBe("1 error");
    expect(pluralize(2, "error")).toBe("2 errors");
    expect(pluralize(1, "fix", "fixes")).toBe("1 fix");
    expect(pluralize(3, "fix", "fixes")).toBe("3 fixes");
  });
});
