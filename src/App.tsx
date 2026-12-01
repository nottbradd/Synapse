import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertTriangle, FolderOpen, Settings2, LoaderCircle, X } from "lucide-react";
import { useWorkspace } from "./hooks/useWorkspace";
import { useModalFocus } from "./hooks/useModalFocus";
import BrandMark from "./components/BrandMark";
import Graph from "./components/Graph";
import Review from "./components/Review";
import Sidebar, { type Action } from "./components/Sidebar";
import EditorPanel from "./components/EditorPanel";
import OrganizationDialog from "./components/OrganizationDialog";
import Preferences from "./components/Preferences";
import { feedback } from "./interaction/events";
import StudyPanel from "./components/StudyPanel";
import SubjectArchive, {
  type RemovedSubject,
} from "./components/SubjectArchive";
import type { Snapshot } from "./types";
import { useStudy } from "./hooks/useStudy";
import { useReducedMotion } from "./hooks/useReducedMotion";
import {
  useStartup,
  foreground,
  nativeWindowShown,
} from "./startup/useStartup";
import { attachNativeFocus } from "./interaction/nativeFocus";
export default function App() {
  const w = useWorkspace();
  const reduced = useReducedMotion();
  const { vault, doc, busy, create, pending, linkChoice } = w;
  const drawer = useRef<HTMLDivElement>(null),
    retained = useRef(w);
  if (doc) retained.current = w;
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [studyPanel, setStudyPanel] = useState<{
    origin: string;
    view: "create" | "library";
  } | null>(null);
  const studyOrigin = JSON.stringify([
    vault?.root,
    vault?.organization.location,
    doc?.id,
  ]);
  const studyOpen = studyPanel?.origin === studyOrigin;
  const study = useStudy(vault?.root);
  useEffect(() => feedback.attach(), []);
  useEffect(() => {
    feedback.cancel();
  }, [vault?.root]);
  useEffect(() => {
    if (!isTauri()) return;
    const native = getCurrentWindow();
    return attachNativeFocus(
      {
        isFocused: () =>
          invoke<boolean>("workspace_is_foreground").catch(() =>
            native.isFocused(),
          ),
        onFocusChanged: (handler) => native.onFocusChanged(handler),
        onActivation: (handler) =>
          native.listen<boolean>("synapse-foreground", handler),
        listen: (event, handler) => native.listen(event, handler),
      },
      (focused) => {
        feedback.setNativeFocus(focused);
        foreground(focused);
      },
      window,
      document,
      nativeWindowShown,
    );
  }, []);
  const [action, setAction] = useState<Action | null>(null),
    [noteSubject, setNoteSubject] = useState(""),
    [compactCollapsed, setCompactCollapsed] = useState(true),
    [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const [removed, setRemoved] = useState<RemovedSubject | null>(null);
  useEffect(() => {
    if (w.opening) setRemoved(null);
  }, [w.opening]);
  const [restoring, setRestoring] = useState(false);
  function archiveChanged(next: Snapshot, entry?: RemovedSubject) {
    w.setVault(next);
    if (doc && (!next.notes.some((n) => n.id === doc.id) || !entry)) {
      w.setDoc(null);
      w.setText("");
      w.setConflict(null);
    }
    setRemoved(entry ?? null);
    w.setQuery("");
    void study.refresh();
  }
  async function undo(entry: RemovedSubject) {
    if (restoring || vault?.root !== entry.root) return;
    setRestoring(true);
    try {
      await w.flushLocation();
      archiveChanged(
        await invoke<Snapshot>("restore_subject", {
          vaultRoot: entry.root,
          archiveId: entry.id,
        }),
      );
    } catch (e) {
      w.fail(e, true);
    } finally {
      setRestoring(false);
    }
  }
  const modal = preferencesOpen
    ? "preferences"
    : linkChoice
      ? "link"
      : pending
        ? "unsaved"
        : create !== null
          ? "note"
          : action
            ? `organization-${action.kind}`
            : w.review
              ? "review"
              : "";
  useModalFocus(modal);
  const startupRoot = useStartup(w.initialReady, reduced, !!modal);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy || action || w.review || preferencesOpen)
        return;
      if (linkChoice) w.setLinkChoice(null);
      else if (pending) w.setPending(null);
      else if (create !== null) w.setCreate(null);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function newNote(subject?: string) {
    w.guard("Create a note?", () => {
      if (!vault) return;
      const org = vault.organization;
      const network = org.location.neuron_id;
      const destination =
        subject ??
        w.selected?.subject_id ??
        org.location.subject_id ??
        (network
          ? org.subjects.find((s) => s.neuron_id === network)?.id
          : org.fallback_subject);
      if (!destination) {
        setAction({ kind: "new-subject", id: network ?? undefined });
        return;
      }
      setNoteSubject(destination);
      w.setCreate("");
      w.setCreateAtRoot(false);
    });
  }
  function showAction(a: Action) {
    w.guard("Continue with unsaved edits?", () => {
      w.setReview(false);
      setAction(a);
    });
  }
  const notePath = (create ?? "").trim().replaceAll("\\", "/").toLowerCase();
  const pathOwner =
    w.createAtRoot &&
    vault?.organization.subjects.find(
      (s) => s.root && notePath.startsWith(s.root.toLowerCase() + "/"),
    );
  const destination = pathOwner ? pathOwner.id : noteSubject;
  const targetSubject = vault?.organization.subjects.find(
    (s) => s.id === destination,
  );
  const targetNetwork = vault?.organization.neurons.find(
    (n) => n.id === targetSubject?.neuron_id,
  );
  const compact = width < 700;
  const sidebar = compact
    ? { ...w, collapsed: compactCollapsed, setCollapsed: setCompactCollapsed }
    : w;
  const left = sidebar.collapsed ? 88 : width <= 1100 ? 272 : 312;
  const maxEditorWidth = Math.max(
    320,
    width - left - (width <= 1100 ? 284 : 180),
  );
  const editorWidth = compact
    ? width - 32
    : Math.min(studyOpen ? 560 : w.panelWidth, maxEditorWidth);
  useLayoutEffect(
    () =>
      w.exploration.setPresentation(
        {
          panelWidth: w.panelWidth,
          mode: w.mode,
          auxiliary: studyOpen ? studyPanel?.view : undefined,
        },
        (view, selected) =>
          setStudyPanel(
            view
              ? {
                  origin: JSON.stringify([
                    vault?.root,
                    vault?.organization.location,
                    selected,
                  ]),
                  view,
                }
              : null,
          ),
      ),
    [
      w.exploration,
      w.panelWidth,
      w.mode,
      studyOpen,
      studyPanel?.view,
      vault?.root,
      vault?.organization.location,
    ],
  );
  return (
    <main
      ref={startupRoot}
      className="app"
      data-workspace-ready={w.initialReady || undefined}
      data-compact-reader={compact && (doc || studyOpen) ? "true" : undefined}
      data-motion={reduced ? "reduced" : "full"}
    >
      {w.opening && (
        <section
          className="vault-opening"
          aria-label="Open notes folder"
          aria-live="polite"
        >
          <FolderOpen size={30} aria-hidden="true" />
          <h1>{w.opening.issue ? "Couldn’t open folder" : "Opening notes…"}</h1>
          <p className="opening-path" dir="auto">
            {w.opening.path}
          </p>
          {w.opening.issue && (
            <>
              <p role="alert">{w.opening.issue}</p>
              <div className="opening-actions">
                <button className="primary" onClick={w.retryOpen}>
                  Retry
                </button>
                <button onClick={() => void w.chooseVault()}>
                  Choose another folder
                </button>
                <button onClick={w.cancelOpen}>
                  {vault ? "Return to workspace" : "Back"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <div
        className="workspace-contents"
        inert={!!w.opening}
        aria-hidden={w.opening ? true : undefined}
      >
        {!w.initialReady ? (
          <div className="sr-only" role="status">
            Opening notes…
          </div>
        ) : !vault ? (
          <div className="welcome">
            <BrandMark size={48} />
            <h1 data-swarm="text">Synapse</h1>
            <button
              className="primary"
              data-swarm="box"
              disabled={busy}
              onClick={() => void w.chooseVault()}
            >
              {busy ? (
                <LoaderCircle className="spin" size={18} />
              ) : (
                <FolderOpen size={18} />
              )}
              Open notes folder
            </button>
            <button data-swarm="box" onClick={() => setPreferencesOpen(true)}>
              <Settings2 size={16} />
              Preferences
            </button>
          </div>
        ) : (
          <>
            <Graph
              key={vault.root}
              snapshot={vault}
              exploration={w.exploration}
              onNavigate={w.navigateGraph}
              selected={doc?.id}
              query={w.query}
              left={left}
              drawer={drawer}
              editorWidth={editorWidth}
              auxiliaryOpen={studyOpen}
              onOpen={w.openNote}
              onLocation={w.selectLocation}
              onNewNetwork={() => showAction({ kind: "new-neuron" })}
              onArchives={() => showAction({ kind: "archives" })}
              onNewNote={() =>
                newNote(
                  w.exploration.scope.kind === "subnetwork"
                    ? w.exploration.scope.subject
                    : undefined,
                )
              }
              onNewSubject={(id) => showAction({ kind: "new-subject", id })}
            />
            <Sidebar
              key={`sidebar:${vault.root}`}
              w={sidebar}
              onAction={showAction}
              onNewNote={newNote}
              onPreferences={() => setPreferencesOpen(true)}
              onStudy={(view) =>
                w.guard("Open study tools?", () => {
                  w.setReview(false);
                  if (studyOpen)
                    window.dispatchEvent(
                      new CustomEvent("synapse-study-screen", { detail: view }),
                    );
                  else setStudyPanel({ origin: studyOrigin, view });
                })
              }
              remindersReady={
                study.view?.data.reminders.filter((r) => r.pending_due !== null)
                  .length ?? 0
              }
            />
            {(studyOpen ||
              (retained.current.doc &&
                retained.current.vault?.root === vault.root)) && (
              <div
                ref={drawer}
                inert={!doc && !studyOpen}
                aria-hidden={!doc && !studyOpen}
                className="editor-shell glass"
                style={{ width: editorWidth }}
              >
                {!studyOpen && !compact && (
                  <div
                    className="resize-handle"
                    role="separator"
                    tabIndex={0}
                    aria-label="Resize editor"
                    aria-orientation="vertical"
                    aria-valuemin={320}
                    aria-valuemax={maxEditorWidth}
                    aria-valuenow={editorWidth}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        w.setPanelWidth(
                          Math.min(maxEditorWidth, editorWidth + 24),
                        );
                      }
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        w.setPanelWidth(Math.max(320, editorWidth - 24));
                      }
                    }}
                    onPointerDown={(e) =>
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }
                    onPointerMove={(e) => {
                      if (e.currentTarget.hasPointerCapture(e.pointerId))
                        w.setPanelWidth(
                          Math.max(
                            320,
                            Math.min(maxEditorWidth, width - e.clientX - 16),
                          ),
                        );
                    }}
                  />
                )}
                {studyOpen ? (
                  <StudyPanel
                    key={studyOrigin}
                    snapshot={vault}
                    currentNote={doc?.id}
                    initialView={studyPanel.view}
                    view={study.view}
                    loadError={study.error}
                    onRefresh={study.refresh}
                    onSnapshot={w.setVault}
                    onOpen={(id) => {
                      setStudyPanel(null);
                      w.openNote(id);
                    }}
                    onClose={() => setStudyPanel(null)}
                    onSettings={() => setPreferencesOpen(true)}
                  />
                ) : (
                  <EditorPanel
                    {...(doc ? w : retained.current)}
                    panelWidth={editorWidth}
                  />
                )}
              </div>
            )}
            {removed?.root === vault.root && (
              <div className="completion-toast glass" role="status">
                <span>{removed.name} archived</span>
                <button
                  disabled={restoring}
                  onClick={() =>
                    w.guard("Restore subject?", () => void undo(removed))
                  }
                >
                  {restoring ? "Restoring…" : "Undo"}
                </button>
                <button
                  aria-label="Dismiss archive notice"
                  onClick={() => setRemoved(null)}
                >
                  <X size={15} />
                </button>
              </div>
            )}
            {(w.status.startsWith("Imported ") ||
              w.status === "Subject exported") &&
              !doc && (
                <div className="completion-toast glass" role="status">
                  {w.status}
                  <button
                    aria-label="Dismiss status"
                    onClick={() => w.setStatus("All changes saved")}
                  >
                    <X size={15} />
                  </button>
                </div>
              )}
          </>
        )}
      </div>
      {preferencesOpen && (
        <Preferences onClose={() => setPreferencesOpen(false)} />
      )}
      {!w.opening && (w.error || !!vault?.warnings.length) && (
        <div className="notification glass" role="alert">
          <AlertTriangle size={18} />
          <div className="selectable">
            {w.error || vault?.warnings.join("\n")}
          </div>
          <button
            aria-label="Dismiss notification"
            onClick={() => {
              w.setError("");
              if (vault) w.setVault({ ...vault, warnings: [] });
            }}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {w.review && vault && (
        <Review
          snapshot={vault}
          onRate={w.rate}
          onClose={() => w.setReview(false)}
          onSource={w.openNote}
          onWiki={w.wiki}
          onNewNote={(subject) => {
            w.setReview(false);
            newNote(subject);
          }}
          onRefresh={() => void w.refresh()}
        />
      )}
      {action &&
        vault &&
        (action.kind === "archives" || action.kind === "delete-subject" ? (
          <SubjectArchive
            key={action.id ?? "archives"}
            subjectId={action.id}
            w={w}
            onClose={() => setAction(null)}
            onChange={archiveChanged}
          />
        ) : (
          <OrganizationDialog
            action={{ ...action, kind: action.kind }}
            w={w}
            onClose={() => setAction(null)}
          />
        ))}
      {create !== null && vault && (
        <div className="overlay">
          <form
            className="dialog glass"
            role="dialog"
            aria-modal="true"
            aria-label="New note"
            onSubmit={(e) => {
              e.preventDefault();
              void w.createNote(destination);
            }}
          >
            <header>
              <h2>New note</h2>
              <button
                type="button"
                aria-label="Close dialog"
                disabled={busy}
                onClick={() => w.setCreate(null)}
              >
                <X size={18} />
              </button>
            </header>
            <p className="creation-destination">
              Network <strong>{targetNetwork?.name}</strong>
            </p>
            <label>
              Subject
              <select
                aria-label="Note subject"
                disabled={!!pathOwner}
                value={destination}
                onChange={(e) => setNoteSubject(e.target.value)}
              >
                {vault.organization.neurons.map((n) => (
                  <optgroup key={n.id} label={n.name}>
                    {vault.organization.subjects
                      .filter((s) => s.neuron_id === n.id)
                      .map((s) => (
                        <option value={s.id} key={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label>
              {w.createAtRoot ? "Vault-relative note path" : "Note name"}
              <input
                autoFocus
                placeholder="Motion/Conservation of momentum"
                value={create}
                onChange={(e) => w.setCreate(e.target.value)}
              />
            </label>
            <p>Use / to create a subfolder</p>
            <footer>
              <button
                type="button"
                disabled={busy}
                onClick={() => w.setCreate(null)}
              >
                Cancel
              </button>
              <button
                className="primary"
                type="submit"
                disabled={busy || !create.trim()}
              >
                Create note
              </button>
            </footer>
          </form>
        </div>
      )}
      {pending && (
        <div className="overlay">
          <section
            className="dialog glass"
            role="alertdialog"
            aria-modal="true"
            aria-label={pending.title}
          >
            <h2>{pending.title}</h2>
            <p>{pending.detail}</p>
            <footer>
              <button disabled={busy} onClick={() => w.setPending(null)}>
                Cancel
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  const next = pending.action;
                  w.setPending(null);
                  next();
                }}
              >
                Discard edits
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void w.save().then((ok) => {
                    if (ok) {
                      const next = pending.action;
                      w.setPending(null);
                      next();
                    } else w.setPending(null);
                  })
                }
              >
                Save and continue
              </button>
            </footer>
          </section>
        </div>
      )}
      {linkChoice && (
        <div className="overlay">
          <section
            className="dialog glass"
            role="dialog"
            aria-modal="true"
            aria-label="Resolve WikiLink"
          >
            <header>
              <h2>
                {linkChoice.external
                  ? "External reference"
                  : linkChoice.ids.length
                    ? "Choose a note"
                    : "Note not found"}
              </h2>
              <button
                aria-label="Close dialog"
                onClick={() => w.setLinkChoice(null)}
              >
                <X size={18} />
              </button>
            </header>
            <p className="selectable">[[{linkChoice.raw}]]</p>
            {linkChoice.external && (
              <p>
                This reference points outside the imported subject. Edit its
                WikiLink to connect it to a note in this vault.
              </p>
            )}
            {linkChoice.ids.map((id) => (
              <button
                className="choice"
                key={id}
                onClick={() => {
                  w.setLinkChoice(null);
                  w.openNote(id);
                }}
              >
                {id}
              </button>
            ))}
            <footer>
              <button onClick={() => w.setLinkChoice(null)}>Close</button>
              {!linkChoice.external && !linkChoice.ids.length && (
                <button
                  className="primary"
                  onClick={() => {
                    const name = linkChoice.raw
                      .split(/[|#]/)[0]
                      .replace(/^\.\//, "");
                    w.setLinkChoice(null);
                    w.guard("Create a linked note?", () => {
                      setNoteSubject(
                        w.selected?.subject_id ??
                          vault!.organization.fallback_subject,
                      );
                      w.setCreate(name);
                      w.setCreateAtRoot(
                        linkChoice.raw.split(/[|#]/)[0].includes("/") ||
                          linkChoice.raw.includes("\\"),
                      );
                    });
                  }}
                >
                  Create missing note
                </button>
              )}
            </footer>
          </section>
        </div>
      )}
    </main>
  );
}
