use crate::notes::{self, Note};
use regex::Regex;
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    sync::LazyLock,
};
pub static WIKI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[\[([^\[\]\n]+)\]\]").unwrap());
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WikiLink {
    pub source: String,
    pub raw: String,
    pub target: Option<String>,
    pub candidates: Vec<String>,
    pub external: bool,
}
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Ord, PartialOrd)]
pub struct Edge {
    pub source: String,
    pub target: String,
}
pub fn target(raw: &str) -> String {
    raw.split('|')
        .next()
        .unwrap_or(raw)
        .split('#')
        .next()
        .unwrap_or(raw)
        .trim()
        .replace('\\', "/")
        .to_lowercase()
        .trim_end_matches(".md")
        .to_owned()
}
// Build the same path, basename and title lookups once per vault scan.
pub(crate) struct LinkIndex<'a> {
    paths: HashMap<String, Vec<&'a str>>,
    aliases: HashMap<String, BTreeSet<&'a str>>,
}
impl<'a> LinkIndex<'a> {
    pub(crate) fn new(notes: &'a [Note]) -> Self {
        let mut index = Self {
            paths: HashMap::new(),
            aliases: HashMap::new(),
        };
        for note in notes {
            let id = note.id.as_str();
            let lower = id.to_lowercase();
            let path = lower.trim_end_matches(".md");
            index.paths.entry(path.to_owned()).or_default().push(id);
            let basename = path.rsplit('/').next().unwrap_or(path);
            index
                .aliases
                .entry(basename.to_owned())
                .or_default()
                .insert(id);
            index
                .aliases
                .entry(note.title.to_lowercase())
                .or_default()
                .insert(id);
        }
        index
    }
    pub(crate) fn resolve(&self, raw: &str, source: &str) -> Vec<String> {
        let key = target(raw);
        if key.is_empty() {
            return vec![source.to_owned()];
        }
        if key.contains('/') {
            return self
                .paths
                .get(key.strip_prefix("./").unwrap_or(&key))
                .into_iter()
                .flatten()
                .map(|id| (*id).to_owned())
                .collect();
        }
        self.aliases
            .get(&key)
            .into_iter()
            .flatten()
            .map(|id| (*id).to_owned())
            .collect()
    }
}
#[cfg(test)]
pub fn resolve(raw: &str, source: &str, notes: &[Note]) -> Vec<String> {
    LinkIndex::new(notes).resolve(raw, source)
}
pub fn build(notes: &mut [Note], contents: &HashMap<String, String>) -> (Vec<WikiLink>, Vec<Edge>) {
    build_scoped(notes, contents, None)
}
pub fn build_scoped(
    notes: &mut [Note],
    contents: &HashMap<String, String>,
    org: Option<&crate::organization::Organization>,
) -> (Vec<WikiLink>, Vec<Edge>) {
    let mut links = Vec::new();
    let mut edges = BTreeSet::new();
    let index = LinkIndex::new(notes);
    for note in notes.iter() {
        let content = contents.get(&note.id).map(String::as_str).unwrap_or("");
        for link in for_note(note, content, org, &index) {
            if let Some(edge) = link.edge() {
                edges.insert((edge.source, edge.target));
            }
            links.push(link);
        }
    }
    let mut degrees = HashMap::new();
    for (a, b) in &edges {
        *degrees.entry(a.as_str()).or_default() += 1;
        *degrees.entry(b.as_str()).or_default() += 1;
    }
    for note in notes {
        note.neighbors = degrees.get(note.id.as_str()).copied().unwrap_or(0);
    }
    (
        links,
        edges
            .into_iter()
            .map(|(source, target)| Edge { source, target })
            .collect(),
    )
}
impl WikiLink {
    pub(crate) fn edge(&self) -> Option<Edge> {
        let other = self.target.as_ref().filter(|to| *to != &self.source)?;
        let (a, b) = if self.source < *other {
            (&self.source, other)
        } else {
            (other, &self.source)
        };
        Some(Edge {
            source: a.clone(),
            target: b.clone(),
        })
    }
    pub(crate) fn resolve(&mut self, index: &LinkIndex<'_>) {
        self.candidates = if self.external {
            Vec::new()
        } else {
            index.resolve(&self.raw, &self.source)
        };
        self.target = (self.candidates.len() == 1).then(|| self.candidates[0].clone());
    }
}
pub(crate) fn for_note(
    note: &Note,
    content: &str,
    org: Option<&crate::organization::Organization>,
    index: &LinkIndex<'_>,
) -> Vec<WikiLink> {
    let body = notes::body(content).map(|(_, b)| b).unwrap_or("");
    let subject = org.and_then(|o| o.subject(&note.subject_id).ok());
    let relative = subject
        .and_then(|s| s.root.as_ref())
        .and_then(|r| note.id.strip_prefix(&format!("{r}/")))
        .unwrap_or(&note.id);
    let outside = subject.and_then(|s| s.external_links.get(relative));
    WIKI.captures_iter(&notes::prose(body, false))
        .map(|cap| {
            let raw = cap[1].to_string();
            let external = outside.is_some_and(|list| list.contains(&raw));
            let mut link = WikiLink {
                source: note.id.clone(),
                raw,
                external,
                candidates: Vec::new(),
                target: None,
            };
            link.resolve(index);
            link
        })
        .collect()
}
