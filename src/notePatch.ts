import type { Card, Edge, Note, Snapshot, WikiLink } from "./types";

export interface NotePatch {
  base: number;
  version: number;
  notes: Note[];
  link_sources: string[];
  links: WikiLink[];
  removed_edges: Edge[];
  added_edges: Edge[];
  card_ids: string[];
  cards: Card[];
  warnings: string[];
}

export function applyNotePatch(snapshot: Snapshot, patch: NotePatch): Snapshot {
  const changed = new Map(patch.notes.map((n) => [n.id, n]));
  const notes = snapshot.notes.map((n) => {
    const fresh = changed.get(n.id);
    changed.delete(n.id);
    return fresh ?? n;
  });
  notes.push(...changed.values());
  const sources = new Set(patch.link_sources);
  const cards = new Set(patch.card_ids);
  const key = (e: Edge) => e.source + "\u0000" + e.target;
  const removed = new Set(patch.removed_edges.map(key));
  return {
    ...snapshot,
    index_version: patch.version,
    notes,
    links: [
      ...snapshot.links.filter((l) => !sources.has(l.source)),
      ...patch.links,
    ],
    edges:
      removed.size || patch.added_edges.length
        ? [
            ...snapshot.edges.filter((e) => !removed.has(key(e))),
            ...patch.added_edges,
          ]
        : snapshot.edges,
    cards: cards.size
      ? [...snapshot.cards.filter((c) => !cards.has(c.id)), ...patch.cards]
      : snapshot.cards,
    warnings: patch.warnings,
  };
}
