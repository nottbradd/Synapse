import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import { message, type Snapshot } from "../types";
import type { Workspace } from "../hooks/useWorkspace";

interface Impact {
  token: string;
  name: string;
  notes: string[];
  flashcards: string[];
  quizzes: string[];
  reminders: string[];
  batches: string[];
  attempts: number;
  reviews: number;
  attachments: number;
}
interface Entry {
  id: string;
  name: string;
  network: string;
  notes: number;
  created_at: number;
}
export interface RemovedSubject {
  root: string;
  id: string;
  name: string;
}
const count = (n: number, word: string, plural = word + "s") =>
  `${n} ${n === 1 ? word : plural}`;
function Contents({ items, label }: { items: string[]; label: string }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(50);
  if (!items.length) return null;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{label}</summary>
      {open && (
        <>
          <ul>
            {items.slice(0, limit).map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
          {items.length > limit && (
            <button onClick={() => setLimit((n) => n + 50)}>Show more</button>
          )}
        </>
      )}
    </details>
  );
}
export default function SubjectArchive({
  subjectId,
  w,
  onClose,
  onChange,
}: {
  subjectId?: string;
  w: Workspace;
  onClose: () => void;
  onChange: (s: Snapshot, removed?: RemovedSubject) => void;
}) {
  const root = w.vault!.root;
  const [impact, setImpact] = useState<Impact | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0);
  const flush = w.flushLocation;
  useEffect(() => {
    let active = true;
    void (async () => {
      await flush();
      if (subjectId) {
        const result = await invoke<Impact>("subject_impact", {
          vaultRoot: root,
          subjectId,
        });
        if (active) setImpact(result);
      } else {
        const result = await invoke<Entry[]>("archived_subjects", {
          vaultRoot: root,
        });
        if (active) setEntries(result);
      }
    })().catch((e) => {
      if (active) setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [root, subjectId, retry, flush]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [busy, onClose]);
  const name =
    impact?.name ??
    w.vault!.organization.subjects.find((s) => s.id === subjectId)?.name;
  const populated =
    impact &&
    impact.notes.length +
      impact.flashcards.length +
      impact.quizzes.length +
      impact.reminders.length +
      impact.batches.length +
      impact.attempts +
      impact.reviews >
      0;
  async function change(id?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await flush();
      if (id)
        onChange(
          await invoke<Snapshot>("restore_subject", {
            vaultRoot: root,
            archiveId: id,
          }),
        );
      else if (impact && subjectId) {
        const result = await invoke<{ archive_id: string; snapshot: Snapshot }>(
          "archive_subject",
          { vaultRoot: root, subjectId, token: impact.token },
        );
        onChange(result.snapshot, {
          root,
          id: result.archive_id,
          name: impact.name,
        });
      }
      onClose();
    } catch (e) {
      setError(message(e));
      if (subjectId) {
        setImpact(null);
        setRetry((r) => r + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  const loading = !impact && !entries && !error;
  const title = subjectId ? "Delete subject" : "Archived subjects";
  return (
    <div className="overlay">
      <section
        className="dialog glass archive-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          <button aria-label="Close dialog" disabled={busy} onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        {loading && (
          <p role="status">
            {subjectId
              ? "Checking notes and study materials…"
              : "Loading archived subjects…"}
          </p>
        )}
        {impact && (
          <>
            <p>
              {populated ? (
                <>
                  Archive <strong>{name}</strong> with the following contents?
                </>
              ) : (
                <>
                  <strong>{name}</strong> is empty. Remove it from this network?
                </>
              )}
            </p>
            {populated && (
              <div className="archive-contents">
                <Contents
                  items={impact.notes}
                  label={count(impact.notes.length, "note")}
                />
                <Contents
                  items={impact.flashcards}
                  label={count(impact.flashcards.length, "flashcard")}
                />
                <Contents
                  items={impact.quizzes}
                  label={count(impact.quizzes.length, "quiz", "quizzes")}
                />
                <Contents
                  items={impact.reminders}
                  label={count(impact.reminders.length, "reminder")}
                />
                <Contents
                  items={impact.batches}
                  label={count(impact.batches.length, "flashcard set")}
                />
                {!!(impact.attempts || impact.reviews) && (
                  <p>
                    {[
                      impact.attempts && count(impact.attempts, "quiz attempt"),
                      impact.reviews && count(impact.reviews, "card schedule"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                {impact.attachments > 0 && (
                  <p>
                    {count(impact.attachments, "attachment")} backed up. Shared
                    files stay available.
                  </p>
                )}
              </div>
            )}
            <p>
              Undo this change now, or restore the subject later from Networks →
              Archived subjects.
            </p>
          </>
        )}
        {entries &&
          (entries.length ? (
            <ul className="archive-entries">
              {entries.map((e) => (
                <li key={e.id}>
                  <div>
                    <strong>{e.name}</strong>
                    <span>
                      {e.network} · {count(e.notes, "note")} ·{" "}
                      {new Date(e.created_at * 1000).toLocaleDateString()}
                    </span>
                  </div>
                  <button
                    disabled={busy}
                    aria-label={`Restore ${e.name}`}
                    onClick={() => void change(e.id)}
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              No archived subjects. Subjects you delete from a network will
              appear here.
            </p>
          ))}
        {error && (
          <p className="form-error" role="alert">
            {error}{" "}
            {((!subjectId && !entries) || (subjectId && !impact)) && (
              <button
                disabled={busy}
                onClick={() => {
                  setError("");
                  setRetry((r) => r + 1);
                }}
              >
                Try again
              </button>
            )}
          </p>
        )}
        <footer>
          <button disabled={busy} onClick={onClose}>
            {subjectId ? "Cancel" : "Close"}
          </button>
          {subjectId && (
            <button
              className="primary"
              disabled={!impact || busy}
              onClick={() => void change()}
            >
              {busy
                ? "Archiving…"
                : populated
                  ? "Archive subject"
                  : "Delete subject"}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
