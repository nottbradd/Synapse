import type { ChangeSet } from "@codemirror/state";

export const displayText = (raw: string) => raw.replace(/\r\n?/g, "\n");

// CodeMirror addresses UTF-16 offsets in an LF document. Splice its edits into
// the original file so an edit on one line cannot rewrite other separators.
export function editRawText(raw: string, changes: ChangeSet) {
  const breaks = [...raw.matchAll(/\r\n|\r|\n/g)];
  let line = 0,
    extra = 0,
    cursor = 0,
    result = "";
  const offset = (pos: number) => {
    while (line < breaks.length && breaks[line].index! - extra < pos) {
      extra += breaks[line++][0].length - 1;
    }
    return pos + extra;
  };
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const start = offset(from);
    const separator = breaks[line]?.[0] ?? breaks[line - 1]?.[0] ?? "\n";
    result +=
      raw.slice(cursor, start) +
      inserted.sliceString(0, inserted.length, separator);
    cursor = offset(to);
  });
  return result + raw.slice(cursor);
}
