import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "../startup/dialogs";
import {
  inLocation,
  message,
  type Document,
  type Snapshot,
  type Location,
  type Organization,
  type OrganizationAction,
  type Rating,
} from "../types";
import { applyNotePatch, type NotePatch } from "../notePatch";
import { displayText } from "../components/editorText";
import { resolveWiki } from "../wiki";
import { feedback } from "../interaction/events";
import {
  baseScope,
  Exploration,
  scopeKey,
  type GraphAction,
} from "../interaction/exploration";
type Pending = { title: string; detail: string; action: () => void };
type PendingLocation = {
  root: string;
  location: Location;
  previous: Location[];
};
const sameLocation = (a: Location, b: Location) =>
  a.neuron_id === b.neuron_id && a.subject_id === b.subject_id;
// Resolve by stable subject ID when another editor has reassigned it to a network.
function availableLocation(
  org: Organization,
  choice: Location,
): Location | undefined {
  if (choice.subject_id) {
    const subject = org.subjects.find((s) => s.id === choice.subject_id);
    return subject && { subject_id: subject.id, neuron_id: subject.neuron_id };
  }
  return !choice.neuron_id || org.neurons.some((n) => n.id === choice.neuron_id)
    ? choice
    : undefined;
}
export function useWorkspace() {
  const [initialReady, setInitialReady] = useState(false);
  const [exploration] = useState(() => new Exploration());
  const [, renderNavigation] = useState(0);
  const [vault, setVault] = useState<Snapshot | null>(null),
    [doc, setDoc] = useState<Document | null>(null),
    [text, setText] = useState("");
  const [opening, setOpening] = useState<{
    path: string;
    issue?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [status, setStatus] = useState("All changes saved"),
    [query, setQuery] = useState(""),
    [collapsed, setCollapsed] = useState(false);
  const [mode, setMode] = useState<"edit" | "split" | "read">("read"),
    [panelWidth, setPanelWidth] = useState(480);
  const [review, setReview] = useState(false),
    [createAtRoot, setCreateAtRoot] = useState(false),
    [create, setCreate] = useState<string | null>(null),
    [pending, setPending] = useState<Pending | null>(null),
    [conflict, setConflict] = useState<{ disk: Document | null } | null>(null);
  const [linkChoice, setLinkChoice] = useState<{
    raw: string;
    ids: string[];
    external?: boolean;
  } | null>(null);
  const dirty = useMemo(
    () =>
      !!doc &&
      text !== doc.content &&
      displayText(text) !== displayText(doc.content),
    [doc, text],
  );
  const focusCreated = useRef<string | null>(null);
  const synced = useRef<Snapshot | null>(null);
  if (vault && synced.current !== vault) {
    exploration.sync(vault);
    synced.current = vault;
  }
  const current = useRef({ vault, doc, text, dirty, busy });
  current.current = { vault, doc, text, dirty, busy };
  const loadSerial = useRef(0);
  const loadingNote = useRef(false);
  const desired = useRef<PendingLocation | null>(null);
  const persisting = useRef<Promise<void> | null>(null);
  const saving = useRef(false);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  const fail = useCallback((e: unknown, audible = false) => {
    setError(message(e));
    if (audible) feedback.action({ kind: "error" });
  }, []);
  const applySnapshot = useCallback(
    async (next: Snapshot) => {
      const old = current.current;
      if (old.vault && old.vault.root !== next.root) return;
      if (
        old.vault?.root === next.root &&
        (old.vault.index_version ?? 0) > (next.index_version ?? 0)
      )
        return;
      const choice = desired.current;
      if (choice?.root === next.root) {
        const location = [choice.location, ...choice.previous]
          .map((l) => availableLocation(next.organization, l))
          .find((l) => l !== undefined);
        if (location) {
          if (!sameLocation(location, choice.location))
            desired.current = { ...choice, location };
          next = { ...next, organization: { ...next.organization, location } };
        } else desired.current = null;
      }
      setVault(next);
      if (!old.doc) return;
      const info = next.notes.find((n) => n.id === old.doc!.id);
      if (info?.revision === old.doc.revision) return;
      try {
        const disk = info
          ? await invoke<Document>("read_note", {
              vaultRoot: next.root,
              id: old.doc.id,
            })
          : null;
        if (
          current.current.doc?.id !== old.doc.id ||
          current.current.doc.revision !== old.doc.revision ||
          current.current.vault?.root !== next.root
        )
          return;
        if (current.current.dirty) {
          setConflict({ disk });
          setStatus("Disk changes need your attention");
        } else if (disk) {
          setDoc(disk);
          setText(disk.content);
          setStatus("Updated from disk");
        } else {
          setDoc(null);
          setText("");
          setStatus("Note removed from disk");
        }
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );
  useEffect(() => {
    if (!isTauri()) {
      setInitialReady(true);
      setError(
        "Open Synapse as a desktop app to access your local vault. Run npm run tauri dev.",
      );
      return;
    }
    let cancelled = false;
    setBusy(true);
    performance.mark("synapse.workspace:restore-start");
    void invoke<Snapshot | null>("restore_vault")
      .then((s) => {
        performance.mark("synapse.workspace:restore-read");
        if (!cancelled) setVault(s);
      })
      .catch((e: unknown) => fail(e))
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
          setInitialReady(true);
        }
      });
    const unlisten = listen<Snapshot>("vault-changed", (e) => {
      void applySnapshot(e.payload);
    });
    const unerror = listen<[string, string]>(
      "watcher-error",
      ({ payload: [source, issue] }) => {
        if (current.current.vault?.root === source)
          setError(`File watcher: ${issue}. Use Refresh to rescan.`);
      },
    );
    return () => {
      cancelled = true;
      void unlisten.then((f) => f());
      void unerror.then((f) => f());
    };
  }, [applySnapshot, fail]);
  const guard = useCallback(
    (title: string, action: () => void, allowLoading = false) => {
      if (current.current.busy && !(allowLoading && loadingNote.current))
        return;
      if (current.current.dirty)
        setPending({
          title,
          detail:
            "This note has unsaved edits. Save them before continuing, or explicitly discard them.",
          action,
        });
      else action();
    },
    [],
  );
  useEffect(() => {
    if (!isTauri()) return;
    const cleanup = getCurrentWindow().onCloseRequested((e) => {
      e.preventDefault();
      guard("Close Synapse?", () => {
        void Promise.resolve(persisting.current)
          .then(() => invoke("close_synapse_window", { quit: false }))
          .catch(fail);
      });
    });
    const quit = listen("synapse-quit-requested", () =>
      guard("Quit Synapse?", () => {
        void Promise.resolve(persisting.current)
          .then(() => invoke("close_synapse_window", { quit: true }))
          .catch(fail);
      }),
    );
    return () => {
      void cleanup.then((f) => f());
      void quit.then((f) => f());
    };
  }, [guard, fail]);
  async function openFolder(path: string) {
    setOpening({ path });
    setBusy(true);
    setError("");
    setStatus("All changes saved");
    try {
      await persisting.current;
      const next = await invoke<Snapshot>("open_vault", { path });
      feedback.cancel();
      ++loadSerial.current;
      desired.current = null;
      loadingNote.current = false;
      focusCreated.current = null;
      setVault(next);
      setDoc(null);
      setText("");
      setConflict(null);
      setQuery("");
      setReview(false);
      setError("");
      setOpening(null);
    } catch (e) {
      setOpening({ path, issue: message(e) });
    } finally {
      setBusy(false);
    }
  }
  async function chooseVault() {
    guard("Switch vault?", () => {
      void (async () => {
        setBusy(true);
        setError("");
        try {
          const path = await open({
            directory: true,
            multiple: false,
            title: "Open notes folder",
          });
          if (typeof path === "string") await openFolder(path);
        } catch (e) {
          fail(e, true);
        } finally {
          setBusy(false);
        }
      })();
    });
  }
  function openNote(
    id: string,
    reason: "select" | "follow" = "select",
    source?: string,
  ) {
    if (
      current.current.doc?.id === id &&
      (exploration.scope.kind === "all-notes" ||
        (exploration.scope.kind === "topic" && exploration.scope.note === id))
    )
      return;
    guard(
      "Open another note?",
      () => {
        void (async () => {
          const root = current.current.vault?.root;
          if (!root) return;
          const serial = ++loadSerial.current;
          loadingNote.current = true;
          setBusy(true);
          setError("");
          try {
            const next = await invoke<Document>("read_note", {
              vaultRoot: root,
              id,
            });
            if (serial === loadSerial.current) {
              const voice = exploration.selectNote(id);
              setDoc(next);
              setText(next.content);
              setConflict(null);
              setReview(false);
              setStatus("All changes saved");
              feedback.action({
                kind: reason,
                node: id,
                source,
                role: voice.role,
                level: voice.level,
                subject: current.current.vault?.notes.find((n) => n.id === id)
                  ?.subject_id,
              });
            }
          } catch (e) {
            fail(e, true);
          } finally {
            if (serial === loadSerial.current) {
              loadingNote.current = false;
              setBusy(false);
            }
          }
        })();
      },
      true,
    );
  }
  function navigateGraph(action: GraphAction) {
    if (action === "all-notes" && exploration.scope.kind === "all-notes")
      return;
    guard(
      "Leave this note?",
      () => {
        void (async () => {
          const snapshot = current.current.vault;
          if (!snapshot) return;
          exploration.sync(snapshot);
          const previous = action === "back" ? exploration.previous : undefined;
          if (action === "back" && !previous) return;
          const noteId =
            action === "linked" ? current.current.doc?.id : previous?.selected;
          if (action === "linked" && !noteId) return;
          const serial = ++loadSerial.current;
          loadingNote.current = true;
          setBusy(true);
          try {
            const next = noteId
              ? await invoke<Document>("read_note", {
                  vaultRoot: snapshot.root,
                  id: noteId,
                })
              : null;
            if (
              serial !== loadSerial.current ||
              current.current.vault?.root !== snapshot.root
            )
              return;
            if (action === "back") exploration.back();
            else if (action === "all-notes")
              exploration.enter({ kind: "all-notes" });
            else if (action === "fit-network") exploration.checkpoint();
            else if (action === "linked" && next)
              exploration.enterNote(next.id);
            else if (action === "location")
              exploration.enter(baseScope(snapshot.organization.location));
            else if (action === "overview")
              exploration.overview(snapshot.organization.location.neuron_id);
            else if (typeof action === "object")
              exploration.enter({
                kind: "subnetwork",
                subject: action.subject,
              });
            if (previous?.panelWidth) setPanelWidth(previous.panelWidth);
            if (previous?.mode) setMode(previous.mode);
            exploration.restoreAuxiliary?.(previous?.auxiliary, next?.id);
            setDoc(next);
            setText(next?.content ?? "");
            setConflict(null);
            setReview(false);
            renderNavigation((v) => v + 1);
            const scope = exploration.scope;
            if (action !== "fit-network")
              feedback.action({
                kind: typeof action === "object" ? "focus" : "leave",
                node: scope.kind === "topic" ? scope.note : undefined,
                subject:
                  scope.kind === "subnetwork" ? scope.subject : undefined,
                role:
                  scope.kind === "topic"
                    ? scope.level > 1
                      ? "concept"
                      : "topic"
                    : "subnetwork",
                level: scope.kind === "topic" ? scope.level : 0,
              });
          } catch (e) {
            fail(e, true);
          } finally {
            if (serial === loadSerial.current) {
              loadingNote.current = false;
              setBusy(false);
            }
          }
        })();
      },
      true,
    );
  }
  async function save(): Promise<boolean> {
    const state = current.current;
    if (!state.doc || !state.vault || state.busy || saving.current)
      return false;
    if (!state.dirty) return true;
    const original = state.doc,
      root = state.vault.root;
    saving.current = true;
    setBusy(true);
    setError("");
    setStatus("Saving…");
    let committed = false;
    const acknowledge = (revision: string) => {
      if (committed) return;
      committed = true;
      if (
        current.current.doc?.id !== original.id ||
        current.current.vault?.root !== root
      )
        return;
      setDoc({ ...original, content: state.text, revision });
      setConflict(null);
      setStatus("All changes saved");
    };
    const receipt = new Channel<string>();
    receipt.onmessage = acknowledge;
    try {
      const patch = await invoke<NotePatch>("write_note", {
        vaultRoot: root,
        id: original.id,
        content: state.text,
        revision: original.revision || null,
        receipt,
      });
      const revision = patch.notes.find((n) => n.id === original.id)!.revision;
      acknowledge(revision);
      if (current.current.vault?.root !== root) return true;
      const activeVersion = current.current.vault?.index_version ?? 0;
      if (activeVersion < patch.base) {
        await applySnapshot(
          await invoke<Snapshot>("refresh_vault", { vaultRoot: root }),
        );
      } else {
        setVault((v) =>
          v?.root === root && v.index_version === patch.base
            ? applyNotePatch(v, patch)
            : v,
        );
      }
      const targets = patch.added_edges
        .filter((e) => e.source === original.id || e.target === original.id)
        .map((e) => (e.source === original.id ? e.target : e.source));
      if (targets.length)
        feedback.action({
          kind: "connect",
          node: original.id,
          targets,
          subject: patch.notes.find((n) => n.id === original.id)?.subject_id,
        });
      return current.current.text === state.text;
    } catch (e) {
      if (committed) {
        fail(
          "The note was saved. Refresh the vault to update its graph.",
          true,
        );
        return current.current.text === state.text;
      }
      if (typeof e === "object" && e && "code" in e && e.code === "conflict") {
        try {
          const disk = await invoke<Document>("read_note", {
            vaultRoot: state.vault.root,
            id: state.doc.id,
          });
          setConflict({ disk });
        } catch {
          setConflict({ disk: null });
        }
      }
      fail(e, true);
      setStatus("Save failed — edits retained");
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      // CodeMirror handles Mod-S inside the editor; do not issue a second save.
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);
  function wiki(raw: string, source = doc?.id ?? "") {
    if (!vault) return;
    if (
      vault.links.some(
        (l) => l.source === source && l.raw === raw && l.external,
      )
    ) {
      setLinkChoice({ raw, ids: [], external: true });
      return;
    }
    const targets = resolveWiki(raw, source, vault.notes);
    if (targets.length === 1) openNote(targets[0].id, "follow", source);
    else setLinkChoice({ raw, ids: targets.map((n) => n.id) });
  }
  async function createNote(subjectId: string) {
    if (create === null || !vault || busy) return;
    setBusy(true);
    setError("");
    const id =
      create.trim().replaceAll("\\", "/").replace(/\.md$/i, "") + ".md";
    try {
      await persisting.current;
      const [next, created] = await invoke<[Snapshot, Document]>(
        "create_note",
        {
          vaultRoot: vault.root,
          subjectId,
          path: id,
          vaultRelative: createAtRoot,
        },
      );
      setVault(next);
      exploration.selectNote(created.id);
      focusCreated.current = created.id;
      setMode("edit");
      setDoc(created);
      setText(created.content);
      setCreate(null);
      setConflict(null);
      setStatus("Note created");
      feedback.action({ kind: "select", node: created.id, subject: subjectId });
    } catch (e) {
      fail(e, true);
    } finally {
      setBusy(false);
    }
  }
  async function organize(
    action: OrganizationAction,
  ): Promise<Snapshot | null> {
    const vault = current.current.vault;
    if (!vault) return null;
    setBusy(true);
    setError("");
    try {
      await persisting.current;
      const next = await invoke<Snapshot>("organize", {
        vaultRoot: vault.root,
        action,
      });
      setVault(next);
      return next;
    } finally {
      setBusy(false);
    }
  }
  function selectLocation(location: Location) {
    const active = current.current.vault;
    if (!active) return;
    if (
      sameLocation(
        desired.current?.location ?? active.organization.location,
        location,
      ) &&
      scopeKey(exploration.scope) === scopeKey(baseScope(location)) &&
      !current.current.doc
    )
      return;
    guard(
      "Switch location?",
      () => {
        const root = active.root;
        if (!availableLocation(active.organization, location)) return;
        loadSerial.current++;
        loadingNote.current = false;
        setBusy(false);
        setDoc(null);
        setText("");
        setConflict(null);
        setReview(false);
        setQuery("");
        setError("");
        // A click in the already persisted scope can also leave a linked-note or All Notes view.
        if (sameLocation(active.organization.location, location))
          exploration.enter(baseScope(location));
        setVault((v) =>
          v?.root === root
            ? { ...v, organization: { ...v.organization, location } }
            : v,
        );
        feedback.action({
          kind: location.neuron_id ? "focus" : "leave",
          subject: location.subject_id ?? undefined,
        });
        // Retain distinct earlier clicks only while the write is in flight. If the
        // last target disappears, the last surviving choice still wins.
        const queued = desired.current;
        const previous =
          queued?.root === root
            ? [queued.location, ...queued.previous]
            : [active.organization.location];
        desired.current = {
          root,
          location,
          previous: previous.filter((l) => !sameLocation(l, location)),
        };
        if (persisting.current) return;
        persisting.current = (async () => {
          while (desired.current) {
            const request = desired.current;
            try {
              await invoke("persist_location", {
                vaultRoot: request.root,
                location: request.location,
              });
              if (desired.current === request) desired.current = null;
            } catch (e) {
              if (desired.current !== request) continue;
              const invalid =
                typeof e === "object" &&
                e !== null &&
                "code" in e &&
                e.code === "location";
              if (!invalid) desired.current = null;
              if (current.current.vault?.root === request.root) {
                try {
                  await applySnapshot(
                    await invoke<Snapshot>("refresh_vault", {
                      vaultRoot: request.root,
                    }),
                  );
                } catch (refreshError) {
                  fail(refreshError);
                }
                if (desired.current === request) desired.current = null;
                if (!invalid || !desired.current) fail(e, true);
              } else desired.current = null;
            }
          }
          persisting.current = null;
        })();
      },
      true,
    );
  }
  async function refresh() {
    if (!vault || busy) return;
    setBusy(true);
    try {
      await applySnapshot(
        await invoke<Snapshot>("refresh_vault", { vaultRoot: vault.root }),
      );
      setStatus("Vault refreshed");
    } catch (e) {
      fail(e, true);
    } finally {
      setBusy(false);
    }
  }
  async function rate(id: string, rating: Rating) {
    if (!vault) return false;
    try {
      const next = await invoke<Snapshot>("rate_card", {
        vaultRoot: vault.root,
        id,
        rating,
      });
      setVault(next);
      feedback.action({
        kind: rating === "again" ? "forgot" : "remembered",
        subject: vault.cards.find((c) => c.id === id)?.subject_id,
      });
      return true;
    } catch (e) {
      fail(e, true);
      return false;
    }
  }
  const visible = useMemo(() => {
    const needle = query.toLowerCase();
    const notes = vault?.notes ?? [];
    return needle
      ? notes.filter((n) => `${n.title} ${n.id}`.toLowerCase().includes(needle))
      : notes;
  }, [vault?.notes, query]);
  const due =
    vault?.cards.filter(
      (c) =>
        inLocation(c, vault.organization.location) &&
        (!vault.history.cards[c.id] || vault.history.cards[c.id].due <= now),
    ).length ?? 0;
  const selected = vault?.notes.find((n) => n.id === doc?.id);
  const unresolved =
    vault?.links.filter((l) => l.source === doc?.id && !l.target) ?? [];
  const flushLocation = useCallback(() => persisting.current, []);
  return {
    initialReady,
    opening,
    retryOpen: () => opening?.issue && void openFolder(opening.path),
    cancelOpen: () => setOpening(null),
    takeCreatedFocus(id: string) {
      if (focusCreated.current !== id) return false;
      focusCreated.current = null;
      return true;
    },
    exploration,
    navigateGraph,
    vault,
    setVault,
    doc,
    setDoc,
    text,
    setText,
    busy,
    setBusy,
    fail,
    organize,
    selectLocation,
    flushLocation,
    error,
    setError,
    status,
    setStatus,
    query,
    setQuery,
    collapsed,
    setCollapsed,
    mode,
    setMode,
    panelWidth,
    setPanelWidth,
    review,
    setReview,
    create,
    createAtRoot,
    setCreateAtRoot,
    setCreate,
    pending,
    setPending,
    conflict,
    setConflict,
    linkChoice,
    setLinkChoice,
    dirty,
    guard,
    chooseVault,
    openNote,
    save,
    wiki,
    createNote,
    refresh,
    rate,
    visible,
    due,
    selected,
    unresolved,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;
