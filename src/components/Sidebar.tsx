import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Layers,
  Network,
  Settings2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-react";
import type { Workspace } from "../hooks/useWorkspace";
import NoteTree from "./NoteTree";
import BrandMark from "./BrandMark";
import { revealSubjectRow } from "../interaction/sidebarScroll";
export type Action = {
  kind:
    | "new-neuron"
    | "new-subject"
    | "rename"
    | "assign"
    | "import"
    | "export"
    | "delete-subject"
    | "archives";
  id?: string;
};
export default function Sidebar({
  w,
  onAction,
  onNewNote,
  onPreferences,
  onStudy,
  remindersReady,
}: {
  w: Workspace;
  onAction: (a: Action) => void;
  onNewNote: (subject?: string) => void;
  onPreferences: () => void;
  onStudy: (view: "create" | "library") => void;
  remindersReady: number;
}) {
  const {
    vault,
    collapsed,
    setCollapsed,
    busy,
    query,
    setQuery,
    visible,
    doc,
    openNote,
    selectLocation,
  } = w;
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const bySubject = useMemo(() => {
    const groups = new Map<string, typeof visible>();
    for (const n of visible) {
      const arr = groups.get(n.subject_id);
      if (arr) arr.push(n);
      else groups.set(n.subject_id, [n]);
    }
    return groups;
  }, [visible]);
  const [menu, setMenu] = useState<{
    id: string;
    neuron: boolean;
    opener: HTMLButtonElement;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = menuRef.current;
    if (!menu || !popup) return;
    const position = () => {
      const r = menu.opener.getBoundingClientRect();
      const above = r.bottom + popup.offsetHeight + 8 > window.innerHeight;
      popup.style.top = `${Math.max(8, above ? r.top - popup.offsetHeight : r.bottom)}px`;
      popup.style.left = `${Math.max(8, Math.min(r.right - popup.offsetWidth, window.innerWidth - popup.offsetWidth - 8))}px`;
      popup.style.transformOrigin = above ? "right bottom" : "right top";
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(popup);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    popup.querySelector<HTMLButtonElement>("button")?.focus();
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Tab") {
        if (e.key === "Escape") e.preventDefault();
        setMenu(null);
        menu.opener.focus();
      }
    };
    const arrows = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".context-menu button"),
      );
      const index = buttons.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      buttons[
        (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
          buttons.length
      ]?.focus();
    };
    window.addEventListener("keydown", arrows);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("keydown", arrows);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      resize.disconnect();
    };
  }, [menu]);
  const hierarchy = useRef<HTMLElement>(null);
  const subjectId =
    w.selected?.subject_id ?? vault?.organization.location.subject_id;
  const networkId = vault?.organization.subjects.find(
    (s) => s.id === subjectId,
  )?.neuron_id;
  useLayoutEffect(() => {
    if (!subjectId || !networkId || collapsed) return;
    setClosed((previous) => {
      if (!previous.has(networkId)) return previous;
      const next = new Set(previous);
      next.delete(networkId);
      return next;
    });
    const reveal = () => {
      const list = hierarchy.current;
      const row = list?.querySelector<HTMLElement>(
        `[data-subject-id="${CSS.escape(subjectId)}"]`,
      );
      if (!list || !row) return;
      revealSubjectRow(list, row);
    };
    reveal();
    const frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [subjectId, networkId, collapsed]);
  if (!vault) return null;
  const org = vault.organization,
    location = org.location,
    allNotes = w.exploration.scope.kind === "all-notes";
  const toggle = (id: string) =>
    setClosed((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const action = (a: Action) => {
    menu?.opener.focus();
    setMenu(null);
    onAction(a);
  };
  const disclosure = (id: string, name: string) => (
    <button
      className="disclosure"
      aria-label={`${closed.has(id) ? "Expand" : "Collapse"} ${name}`}
      aria-expanded={!closed.has(id)}
      onClick={() => toggle(id)}
    >
      {closed.has(id) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
    </button>
  );
  const more = (id: string, neuron: boolean) => (
    <button
      data-menu-id={id}
      className="row-more"
      title={neuron ? "Network actions" : "Subject actions"}
      aria-haspopup="menu"
      aria-controls={menu?.id === id ? "organization-menu" : undefined}
      aria-label={`Actions for ${neuron ? org.neurons.find((n) => n.id === id)?.name : org.subjects.find((s) => s.id === id)?.name}`}
      aria-expanded={menu?.id === id}
      onClick={(e) =>
        setMenu(
          menu?.id === id
            ? null
            : {
                id,
                neuron,
                opener: e.currentTarget,
              },
        )
      }
    >
      <MoreHorizontal size={16} />
    </button>
  );
  return (
    <>
      <aside
        className={`sidebar glass ${collapsed ? "collapsed" : ""}`}
        aria-label="Vault navigation"
        data-swarm-surface=""
      >
        <header className="sidebar-head">
          <span className="brand">
            <BrandMark size={24} />
            {!collapsed && <span data-swarm="text">Synapse</span>}
          </span>
          <button
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            data-swarm="box"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? (
              <PanelLeftOpen size={17} />
            ) : (
              <PanelLeftClose size={17} />
            )}
          </button>
        </header>
        {collapsed ? (
          <div className="rail" data-swarm="box">
            <button
              title="All Notes"
              aria-label="All Notes"
              aria-current={allNotes ? "page" : undefined}
              onClick={() => w.navigateGraph("all-notes")}
            >
              <Network size={18} />
            </button>
            <button
              title="Create study materials"
              aria-label="Create study materials"
              onClick={() => onStudy("create")}
            >
              <Plus size={18} />
            </button>
            <button
              title="Study library"
              aria-label="Study library"
              onClick={() => onStudy("library")}
            >
              <BookOpen size={18} />
            </button>
            <button
              title="Preferences"
              aria-label="Preferences"
              onClick={onPreferences}
            >
              <Settings2 size={18} />
            </button>
            <button
              title="Search notes"
              aria-label="Search notes"
              onClick={() => {
                setCollapsed(false);
                setTimeout(
                  () => document.getElementById("note-search")?.focus(),
                  0,
                );
              }}
            >
              <Search size={18} />
            </button>
            <button
              title="New note"
              aria-label="New note"
              disabled={busy}
              onClick={() => onNewNote()}
            >
              <Plus size={19} />
            </button>
            <button
              title="Review"
              aria-label="Review"
              onClick={() => w.guard("Start review?", () => w.setReview(true))}
            >
              <BookOpen size={19} />
            </button>
            <button
              title="Open notes folder"
              aria-label="Open notes folder"
              disabled={busy}
              onClick={() => void w.chooseVault()}
            >
              <FolderOpen size={19} />
            </button>
          </div>
        ) : (
          <>
            <div className="vault-heading" data-swarm="box">
              <strong title={vault.root} data-swarm-label="">
                {vault.name}
              </strong>
              <button
                title="Open notes folder"
                aria-label="Open notes folder"
                disabled={busy}
                onClick={() => void w.chooseVault()}
              >
                <FolderOpen size={17} />
              </button>
            </div>
            <label className="search" data-swarm="box">
              <Search size={16} />
              <input
                id="note-search"
                data-swarm-label=""
                aria-label="Search notes"
                placeholder="Search notes"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button aria-label="Clear search" onClick={() => setQuery("")}>
                  <X size={14} />
                </button>
              )}
            </label>
            {w.exploration.scope.kind !== "subnetwork" && (
              <button
                className="new-note"
                data-swarm="box"
                disabled={busy}
                onClick={() => onNewNote()}
              >
                <Plus size={17} />
                <span data-swarm-label="">New note</span>
              </button>
            )}
            <nav
              ref={hierarchy}
              className="hierarchy"
              aria-label="Networks and subjects"
            >
              <div className="vault-views" data-swarm="box">
                <button
                  className={`all-row ${!allNotes && !location.neuron_id ? "selected" : ""}`}
                  aria-current={
                    !allNotes && !location.neuron_id ? "page" : undefined
                  }
                  onClick={() =>
                    selectLocation({ neuron_id: null, subject_id: null })
                  }
                >
                  <Layers size={16} />
                  <span data-swarm-label="">Networks</span>
                </button>
                <button
                  className={`all-row ${allNotes ? "selected" : ""}`}
                  aria-current={allNotes ? "page" : undefined}
                  onClick={() => w.navigateGraph("all-notes")}
                >
                  <Network size={16} />
                  <span data-swarm-label="">All Notes</span>
                </button>
              </div>
              {org.neurons.map((neuron) => (
                <div className="neuron-group" key={neuron.id}>
                  <div
                    className={`tree-row neuron-row ${!allNotes && location.neuron_id === neuron.id && !location.subject_id ? "selected" : ""}`}
                    data-swarm="box"
                  >
                    {disclosure(neuron.id, neuron.name)}
                    <button
                      className="row-name"
                      data-swarm-label=""
                      title={neuron.name}
                      aria-current={
                        !allNotes &&
                        location.neuron_id === neuron.id &&
                        !location.subject_id
                          ? "page"
                          : undefined
                      }
                      onClick={() =>
                        selectLocation({
                          neuron_id: neuron.id,
                          subject_id: null,
                        })
                      }
                    >
                      {neuron.name}
                    </button>
                    {more(neuron.id, true)}
                  </div>
                  {(!closed.has(neuron.id) || query) &&
                    org.subjects
                      .filter((s) => s.neuron_id === neuron.id)
                      .map((subject) => {
                        const notes = bySubject.get(subject.id) ?? [];
                        return (
                          <div key={subject.id} className="subject-group">
                            <div
                              className={`tree-row subject-row ${!allNotes && location.subject_id === subject.id ? "selected" : ""}`}
                              data-subject-id={subject.id}
                              data-swarm="duplicate"
                            >
                              {disclosure(subject.id, subject.name)}
                              <span
                                className="subject-dot"
                                style={{ background: subject.color }}
                              />
                              <button
                                className="row-name"
                                data-swarm-label=""
                                title={subject.name}
                                aria-current={
                                  !allNotes &&
                                  location.subject_id === subject.id
                                    ? "page"
                                    : undefined
                                }
                                onClick={() =>
                                  selectLocation({
                                    neuron_id: neuron.id,
                                    subject_id: subject.id,
                                  })
                                }
                              >
                                {subject.name}
                              </button>
                              {more(subject.id, false)}
                            </div>
                            {(!closed.has(subject.id) || query) && (
                              <div
                                className={
                                  notes.length > 48
                                    ? "note-rows dense-note-rows"
                                    : "note-rows"
                                }
                                data-swarm="box"
                              >
                                <NoteTree
                                  notes={notes}
                                  subject={subject}
                                  selected={doc?.id}
                                  closed={closed}
                                  query={query}
                                  toggle={toggle}
                                  open={openNote}
                                />
                                {!notes.length && (
                                  <span className="tree-empty">
                                    {query ? "No matches" : "No notes"}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                </div>
              ))}
            </nav>
            <div className="sidebar-actions" data-swarm="box">
              {!(
                w.exploration.scope.kind === "overview" &&
                !w.exploration.scope.neuron
              ) && (
                <button
                  disabled={busy}
                  onClick={() => action({ kind: "new-neuron" })}
                >
                  <Plus size={16} />
                  New network
                </button>
              )}
              {!(
                w.exploration.scope.kind === "overview" &&
                !!w.exploration.scope.neuron
              ) && (
                <button
                  disabled={busy}
                  onClick={() =>
                    action({
                      kind: "new-subject",
                      id: location.neuron_id ?? org.neurons[0]?.id,
                    })
                  }
                >
                  <Plus size={16} />
                  New subject
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => action({ kind: "import" })}
              >
                <Upload size={16} />
                Import subject
              </button>
            </div>
            <footer className="sidebar-footer" data-swarm="box">
              <div className="study-entries">
                <button onClick={() => onStudy("create")}>
                  <Plus size={17} />
                  <span data-swarm-label="">Create study materials</span>
                </button>
                <button onClick={() => onStudy("library")}>
                  <BookOpen size={17} />
                  <span data-swarm-label="">Study library</span>
                  {remindersReady > 0 && <span>{remindersReady}</span>}
                </button>
              </div>
              <button
                title="Preferences"
                aria-label="Preferences"
                onClick={onPreferences}
              >
                <Settings2 size={16} />
              </button>
              <button
                className="review-entry"
                disabled={busy}
                onClick={() =>
                  w.guard("Start review?", () => w.setReview(true))
                }
              >
                <BookOpen size={17} />
                <span data-swarm-label="">Review</span> <span>{w.due}</span>
              </button>
              <button
                title="Refresh vault"
                aria-label="Refresh vault"
                disabled={busy}
                onClick={() => void w.refresh()}
              >
                <RefreshCw size={16} />
              </button>
            </footer>
          </>
        )}
      </aside>
      {menu && (
        <>
          <div
            className="menu-dismiss"
            onClick={() => {
              menu.opener.focus();
              setMenu(null);
            }}
          />
          <div
            ref={menuRef}
            id="organization-menu"
            className="context-menu glass"
            role="menu"
            aria-label="Organization actions"
          >
            <button
              role="menuitem"
              onClick={() => action({ kind: "rename", id: menu.id })}
            >
              {menu.neuron ? "Rename network" : "Rename subject"}
            </button>
            {menu.neuron ? (
              <button
                role="menuitem"
                onClick={() => action({ kind: "new-subject", id: menu.id })}
              >
                New subject
              </button>
            ) : (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    onNewNote(menu.id);
                  }}
                >
                  New note
                </button>
                <button
                  role="menuitem"
                  onClick={() => action({ kind: "assign", id: menu.id })}
                >
                  Assign to network
                </button>
                <button
                  role="menuitem"
                  onClick={() => action({ kind: "export", id: menu.id })}
                >
                  Export subject
                </button>
                <button
                  role="menuitem"
                  onClick={() =>
                    action({ kind: "delete-subject", id: menu.id })
                  }
                >
                  Delete subject
                </button>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
