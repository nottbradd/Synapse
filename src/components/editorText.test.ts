import { ChangeSet } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { displayText, editRawText } from "./editorText";

describe("editor line endings", () => {
  for (const raw of ["a\nb\nc", "a\r\nb\r\nc", "a\r\nb\nc", "a\rb\r\nc"]) {
    it(`preserves unaffected separators in ${JSON.stringify(raw)}`, () => {
      const doc = displayText(raw);
      expect(editRawText(raw, ChangeSet.empty(doc.length))).toBe(raw);
      const change = ChangeSet.of(
        [
          { from: 0, insert: "🙂" },
          { from: 2, to: 3, insert: "B" },
        ],
        doc.length,
      );
      expect(editRawText(raw, change)).toBe("🙂" + raw.replace("b", "B"));
    });
  }
  it("inserts new lines using the local separator and preserves the suffix", () => {
    const raw = "one\r\ntwo\nthree\r\nfour";
    const set = ChangeSet.of(
      [
        { from: 1, insert: "\n" },
        { from: 4, to: 8, insert: "two!\n" },
      ],
      displayText(raw).length,
    );
    expect(editRawText(raw, set)).toBe("o\r\nne\r\ntwo!\nthree\r\nfour");
  });
});
