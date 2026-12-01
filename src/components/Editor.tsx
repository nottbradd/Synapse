import { useEffect, useLayoutEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  drawSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  autocompletion,
  completionKeymap,
  type CompletionContext,
} from "@codemirror/autocomplete";
import {
  syntaxHighlighting,
  defaultHighlightStyle,
} from "@codemirror/language";
import { displayText, editRawText } from "./editorText";
import type { Note } from "../types";
export default function Editor({
  value,
  onChange,
  notes,
  onSave,
  focusOnCreate,
}: {
  value: string;
  onChange: (s: string) => void;
  notes: Note[];
  onSave: () => void;
  focusOnCreate?: () => boolean;
}) {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<EditorView>(null);
  const raw = useRef(value);
  const extensionSet = useRef<Extension[]>([]);
  const live = useRef({ onChange, notes, onSave });
  live.current = { onChange, notes, onSave };
  useEffect(() => {
    const complete = (ctx: CompletionContext) => {
      const match = ctx.matchBefore(/\[\[[^\]\n]*/);
      if (!match) return null;
      const search = match.text.slice(2).toLowerCase();
      return {
        from: match.from + 2,
        filter: false,
        options: live.current.notes
          .filter((n) => `${n.title} ${n.id}`.toLowerCase().includes(search))
          .map((n) => ({
            label: n.id.replace(/\.md$/i, ""),
            displayLabel: n.title,
            detail: n.id,
            type: "text",
            apply: (
              editor: EditorView,
              _completion: unknown,
              from: number,
              to: number,
            ) => {
              const link =
                (n.id.includes("/") ? "" : "./") + n.id.replace(/\.md$/i, "");
              const close =
                editor.state.sliceDoc(to, to + 2) === "]]" ? to + 2 : to;
              editor.dispatch({
                changes: { from, to: close, insert: link + "]]" },
                selection: { anchor: from + link.length + 2 },
              });
            },
          })),
      };
    };
    const extensions: Extension[] = [
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      markdown(),
      syntaxHighlighting(defaultHighlightStyle),
      autocompletion({ override: [complete], defaultKeymap: false }),
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            live.current.onSave();
            return true;
          },
        },
        ...completionKeymap,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        "aria-label": "Markdown editor",
        spellcheck: "false",
      }),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        raw.current = editRawText(raw.current, u.changes);
        live.current.onChange(raw.current);
      }),
      EditorView.theme(
        {
          "&": {
            height: "100%",
            backgroundColor: "var(--material-solid)",
            color: "var(--text)",
            fontSize: "14px",
          },
          ".cm-content": {
            fontFamily: "Consolas, monospace",
            padding: "20px 0",
            caretColor: "var(--accent)",
          },
          ".cm-cursor": { borderLeftColor: "var(--accent)" },
          ".cm-gutters": {
            backgroundColor: "var(--material-solid)",
            color: "var(--quiet)",
            border: "none",
          },
          ".cm-activeLine": { backgroundColor: "var(--hover)" },
          ".cm-activeLineGutter": { backgroundColor: "transparent" },
          ".cm-scroller": { overflow: "auto" },
          ".cm-tooltip": {
            background: "var(--material-solid)",
            border: "1px solid var(--edge)",
            color: "var(--text)",
          },
          ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
            background: "var(--selected)",
          },
          "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
            background: "var(--selected)",
          },
        },
        { dark: false },
      ),
    ];
    extensionSet.current = extensions;
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: displayText(value), extensions }),
    });
    view.current = v;
    if (focusOnCreate?.()) {
      v.dispatch({ selection: { anchor: v.state.doc.length } });
      v.focus();
    }
    return () => {
      v.destroy();
      view.current = null;
    };
    // External document replacements below start a fresh undo history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    const v = view.current;
    if (!v || raw.current === value) return;
    raw.current = value;
    const doc = displayText(value);
    const anchor = Math.min(v.state.selection.main.head, doc.length);
    v.setState(
      EditorState.create({
        doc,
        selection: { anchor },
        extensions: extensionSet.current,
      }),
    );
  }, [value]);
  return <div ref={host} className="code-editor select-text" />;
}
