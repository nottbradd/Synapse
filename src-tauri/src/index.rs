use crate::{
    flashcards::Card,
    links::{self, Edge, LinkIndex, WikiLink},
    notes::{self, Note},
    vault::{scoped_cards, Snapshot},
};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    sync::atomic::{AtomicU64, Ordering},
};

pub fn version() -> u64 {
    static VERSION: AtomicU64 = AtomicU64::new(1);
    VERSION.fetch_add(1, Ordering::Relaxed)
}

#[derive(Serialize)]
pub struct NotePatch {
    pub base: u64,
    pub version: u64,
    pub notes: Vec<Note>,
    pub link_sources: BTreeSet<String>,
    pub links: Vec<WikiLink>,
    pub added_edges: Vec<Edge>,
    pub removed_edges: Vec<Edge>,
    pub card_ids: BTreeSet<String>,
    pub cards: Vec<Card>,
    pub warnings: Vec<String>,
}

impl Snapshot {
    /// Apply one durable Markdown write. Parsing, card extraction and outgoing
    /// link discovery are confined to the edited file. A changed title can also
    /// change previously unresolved or ambiguous links in other notes.
    pub fn index_note(&mut self, id: &str, content: &str) -> NotePatch {
        let base = self.index_version;
        let place = self.notes.binary_search_by(|n| n.id.as_str().cmp(id));
        let before = place.ok().map(|i| &self.notes[i]);
        let old_title = before.map(|n| n.title.to_lowercase());
        let warning_prefix = format!("{id}: ");
        self.warnings.retain(|w| !w.starts_with(&warning_prefix));
        let parsed = notes::parse(id, content);
        let indexed_body = if parsed.is_ok() { content } else { "" };
        let mut note = parsed.unwrap_or_else(|e| {
            self.warnings.push(format!("{warning_prefix}{}", e.message));
            Note {
                id: id.into(),
                title: id.into(),
                subject: Default::default(),
                subject_id: String::new(),
                neuron_id: String::new(),
                revision: notes::hash(content),
                neighbors: 0,
            }
        });
        note.neighbors = before.map_or(0, |n| n.neighbors);
        let subject = self.organization.membership(&note);
        note.subject_id.clone_from(&subject.id);
        note.neuron_id.clone_from(&subject.neuron_id);
        if !subject.legacy {
            note.subject = subject.preset;
        }
        let parsed_cards = scoped_cards(&note, indexed_body, subject);
        let mut card_ids: BTreeSet<_> = parsed_cards.iter().map(|c| c.id.clone()).collect();
        if let Some(old) = self.card_sources.remove(id) {
            card_ids.extend(old.into_iter().map(|c| c.id));
        }
        if !parsed_cards.is_empty() {
            self.card_sources.insert(id.into(), parsed_cards);
        }
        // Stable source order is also the tie breaker used by a complete scan.
        let mut cards = Vec::new();
        if !card_ids.is_empty() {
            let mut seen = std::collections::HashSet::new();
            self.cards = self
                .card_sources
                .values()
                .flatten()
                .filter(|c| seen.insert(&c.id))
                .cloned()
                .collect();
            cards.extend(
                self.cards
                    .iter()
                    .filter(|c| card_ids.contains(&c.id))
                    .cloned(),
            );
        }

        let new_title = note.title.to_lowercase();
        let slot = match place {
            Ok(i) => {
                self.notes[i] = note;
                i
            }
            Err(i) => {
                self.notes.insert(i, note);
                i
            }
        };
        let index = LinkIndex::new(&self.notes);
        let mut touched = BTreeSet::new();
        let mut sources = BTreeSet::from([id.to_owned()]);
        let mut aliases = BTreeSet::new();
        if old_title.as_ref() != Some(&new_title) {
            aliases.extend(old_title);
            aliases.insert(new_title);
            if place.is_err() {
                let key = links::target(id);
                aliases.insert(key.rsplit('/').next().unwrap_or(&key).to_owned());
                aliases.insert(format!("./{key}"));
                aliases.insert(key);
            }
        }
        self.links.retain_mut(|link| {
            if link.source == id {
                touched.extend(link.edge());
                return false;
            }
            if !aliases.is_empty() && !link.external && aliases.contains(&links::target(&link.raw))
            {
                let old = link.clone();
                link.resolve(&index);
                if *link != old {
                    touched.extend(old.edge());
                    touched.extend(link.edge());
                    sources.insert(link.source.clone());
                }
            }
            true
        });
        let outgoing = links::for_note(
            &self.notes[slot],
            indexed_body,
            Some(&self.organization),
            &index,
        );
        touched.extend(outgoing.iter().filter_map(WikiLink::edge));
        let at = self.links.partition_point(|l| l.source.as_str() < id);
        self.links.splice(at..at, outgoing);
        let live: BTreeSet<_> = self
            .links
            .iter()
            .filter_map(WikiLink::edge)
            .filter(|e| touched.contains(e))
            .collect();
        let mut added_edges = Vec::new();
        let mut removed_edges = Vec::new();
        let mut degrees = HashMap::<String, isize>::new();
        for edge in touched {
            let position = self.edges.binary_search(&edge);
            let diff = match (position, live.contains(&edge)) {
                (Ok(i), false) => {
                    removed_edges.push(self.edges.remove(i));
                    -1
                }
                (Err(i), true) => {
                    self.edges.insert(i, edge.clone());
                    added_edges.push(edge.clone());
                    1
                }
                _ => continue,
            };
            *degrees.entry(edge.source).or_default() += diff;
            *degrees.entry(edge.target).or_default() += diff;
        }
        let mut changed = Vec::new();
        for note in &mut self.notes {
            let delta = degrees.get(&note.id).copied().unwrap_or_default();
            if delta != 0 || note.id == id {
                note.neighbors = note.neighbors.saturating_add_signed(delta);
                changed.push(note.clone());
            }
        }
        self.index_version = version();
        NotePatch {
            base,
            version: self.index_version,
            notes: changed,
            links: self
                .links
                .iter()
                .filter(|l| sources.contains(&l.source))
                .cloned()
                .collect(),
            link_sources: sources,
            added_edges,
            removed_edges,
            card_ids,
            cards,
            warnings: self.warnings.clone(),
        }
    }
}
