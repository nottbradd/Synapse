import {
  FileText,
  X,
  BookOpen,
  Columns2,
  Save,
  Circle,
  Check,
  Network,
} from "lucide-react";
import Editor from "./Editor";
import Markdown from "./Markdown";
import NoteReading from "./NoteReading";
import TransitionTitle from "./TransitionTitle";
import { feedback } from "../interaction/events";
import type { Workspace } from "../hooks/useWorkspace";
type Props = Pick<
  Workspace,
  | "takeCreatedFocus"
  | "vault"
  | "doc"
  | "setDoc"
  | "text"
  | "setText"
  | "busy"
  | "dirty"
  | "mode"
  | "setMode"
  | "panelWidth"
  | "conflict"
  | "setConflict"
  | "guard"
  | "selected"
  | "save"
  | "wiki"
  | "setError"
  | "setStatus"
  | "status"
  | "unresolved"
  | "exploration"
  | "navigateGraph"
>;
export default function EditorPanel({
  takeCreatedFocus,
  vault,
  doc,
  setDoc,
  text,
  setText,
  busy,
  dirty,
  mode,
  setMode,
  panelWidth,
  conflict,
  setConflict,
  guard,
  selected,
  save,
  wiki,
  setError,
  setStatus,
  status,
  unresolved,
  exploration,
  navigateGraph,
}: Props) {
  if (!vault || !doc) return null;
  return (
    <section className="editor-panel" style={{ width: panelWidth }}>
      <header className="editor-header" data-swarm="box">
        <div>
          <FileText size={15} />
          <span title={doc.id}>
            {vault.organization.subjects.find(
              (s) => s.id === selected?.subject_id,
            )?.name ?? "Note"}
          </span>
        </div>
        <button
          title="Close note"
          aria-label="Close note"
          onClick={() =>
            guard("Close this note?", () => {
              setDoc(null);
              setText("");
              setConflict(null);
              feedback.action({
                kind: "close",
                subject: selected?.subject_id,
                node: doc.id,
                role:
                  exploration.scope.kind === "topic" &&
                  exploration.scope.level > 1
                    ? "concept"
                    : "topic",
                level:
                  exploration.scope.kind === "topic"
                    ? exploration.scope.level
                    : 1,
              });
            })
          }
        >
          <X size={17} />
        </button>
      </header>
      <div className="note-title">
        <h2 title={selected?.title}>
          <TransitionTitle text={selected?.title ?? doc.id} />
        </h2>
        {exploration.scope.kind === "all-notes" && (
          <button
            className="map-explore"
            onClick={() => navigateGraph("linked")}
          >
            <Network size={14} />
            Explore linked notes
          </button>
        )}
      </div>
      <div className="editor-toolbar" data-swarm="box">
        <div className="segmented inset">
          {(["edit", "split", "read"] as const).map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              className={mode === m ? "active" : ""}
              onClick={() => setMode(m)}
            >
              {m === "edit" ? (
                <FileText size={13} />
              ) : m === "read" ? (
                <BookOpen size={13} />
              ) : (
                <Columns2 size={13} />
              )}
              <span>{m[0].toUpperCase() + m.slice(1)}</span>
            </button>
          ))}
        </div>
        <button
          className="save-button raised"
          title="Save note (Ctrl+S)"
          disabled={busy || (!dirty && !conflict)}
          onClick={() => void save()}
        >
          <Save size={14} />
          Save
        </button>
      </div>
      {conflict && (
        <div className="conflict">
          <strong>Changed outside Synapse</strong>
          <p>
            {conflict.disk
              ? "Compare the disk version below. Your edits are still in the editor."
              : "The file was deleted on disk. Your edits are still in the editor."}
          </p>
          {conflict.disk && (
            <details>
              <summary>View disk version</summary>
              <pre>{conflict.disk.content}</pre>
            </details>
          )}
          <div>
            <button
              onClick={() => {
                if (conflict.disk) {
                  setDoc(conflict.disk);
                  setText(conflict.disk.content);
                } else {
                  setDoc(null);
                  setText("");
                }
                setConflict(null);
                setError("");
                setStatus("Updated from disk");
              }}
            >
              Use disk version
            </button>
            <button
              onClick={() => {
                setDoc((old) =>
                  old
                    ? {
                        ...old,
                        revision: conflict.disk?.revision ?? "",
                        content: conflict.disk?.content ?? "",
                      }
                    : old,
                );
                setConflict(null);
                setError("");
                setStatus(
                  "Your edits retained — save to replace the disk version",
                );
              }}
            >
              Keep my edits
            </button>
          </div>
        </div>
      )}
      <div className={`editor-body ${mode}`}>
        {mode !== "read" && (
          <Editor
            key={doc.id}
            focusOnCreate={() => takeCreatedFocus(doc.id)}
            value={text}
            onChange={setText}
            notes={vault.notes}
            onSave={() => void save()}
          />
        )}{" "}
        {mode !== "edit" && (
          <div className="preview">
            {mode === "read" ? (
              <NoteReading
                key={doc.id}
                text={text}
                title={selected?.title}
                onWiki={wiki}
              />
            ) : (
              <Markdown text={text} onWiki={wiki} />
            )}
          </div>
        )}
      </div>
      {!!unresolved.length && (
        <details className="unresolved">
          <summary>
            {unresolved.length} unresolved or ambiguous{" "}
            {unresolved.length === 1 ? "link" : "links"}
          </summary>
          {unresolved.map((l, i) => (
            <button key={i} onClick={() => wiki(l.raw)}>
              {l.raw}
              <span>
                {l.external
                  ? "External reference"
                  : l.candidates.length
                    ? "Choose target"
                    : "Create note"}
              </span>
            </button>
          ))}
        </details>
      )}
      <footer className="editor-status">
        <span aria-live="polite">
          {dirty ? (
            <Circle size={8} fill="currentColor" />
          ) : (
            <Check size={12} />
          )}{" "}
          {dirty ? "Unsaved edits" : status}
        </span>
        <span>{text.trim() ? text.trim().split(/\s+/).length : 0} words</span>
      </footer>
    </section>
  );
}
