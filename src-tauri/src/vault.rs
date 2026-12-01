use crate::{
    errors::{Error, Result},
    flashcards::{self, Card, History},
    links::{self, Edge, WikiLink},
    notes::{self, Note},
    organization::{self, Organization},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    io::Write,
    path::{Component, Path, PathBuf},
};
use walkdir::WalkDir;
pub const IGNORED: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".synapse",
    ".obsidian",
    ".trash",
];
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Snapshot {
    pub index_version: u64,
    // Keep every source of a duplicate card so that editing its first occurrence
    // can promote the next source without rereading any other Markdown.
    #[serde(skip)]
    pub(crate) card_sources: BTreeMap<String, Vec<Card>>,
    pub root: String,
    pub name: String,
    pub organization: Organization,
    pub notes: Vec<Note>,
    pub links: Vec<WikiLink>,
    pub edges: Vec<Edge>,
    pub cards: Vec<Card>,
    pub history: History,
    pub warnings: Vec<String>,
    pub review_error: Option<String>,
}
pub fn contained(root: &Path, id: &str, markdown: bool) -> Result<PathBuf> {
    let normalized = id.replace('\\', "/");
    if normalized.is_empty()
        || normalized.contains(':')
        || normalized.starts_with('/')
        || normalized.split('/').any(|s| {
            s.is_empty()
                || s == "."
                || s == ".."
                || s.ends_with([' ', '.'])
                || s.contains(['<', '>', '"', '|', '?', '*', '\0'])
                || s.chars().any(char::is_control)
                || IGNORED.contains(&s.to_lowercase().as_str())
                || reserved(s)
        })
    {
        return Err(Error::new("path", "Use a vault-relative path without traversal, reserved names, or hidden metadata folders."));
    }
    if markdown && !normalized.to_lowercase().ends_with(".md") {
        return Err(Error::new("path", "Note paths must end in .md"));
    }
    let mut path = root.to_path_buf();
    for part in Path::new(&normalized).components() {
        if let Component::Normal(part) = part {
            path.push(part);
        } else {
            return Err(Error::new("path", "Invalid relative path"));
        }
        match std::fs::symlink_metadata(&path) {
            Ok(meta) => {
                if meta.file_type().is_symlink()
                    || organization::reparse(&meta)
                    || !path.canonicalize()?.starts_with(root)
                {
                    return Err(Error::new(
                        "path",
                        "Symlink or junction paths are not supported",
                    ));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(path)
}
fn reserved(s: &str) -> bool {
    let stem = s.split('.').next().unwrap_or(s).to_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}
pub fn read(root: &Path, id: &str) -> Result<notes::Document> {
    let content = std::fs::read_to_string(contained(root, id, true)?)?;
    Ok(notes::Document {
        id: id.into(),
        revision: notes::hash(&content),
        content,
    })
}
// Windows readers can briefly allow reads while denying replacement of a file.
fn retry_file_lock(
    path: &Path,
    error: &std::io::Error,
    delays: &mut impl Iterator<Item = u64>,
) -> bool {
    if !cfg!(windows)
        || !matches!(error.raw_os_error(), Some(5 | 32 | 33))
        || path.metadata().is_ok_and(|m| m.permissions().readonly())
    {
        return false;
    }
    if let Some(delay) = delays.next() {
        std::thread::sleep(std::time::Duration::from_millis(delay));
        return true;
    }
    false
}
fn disk_revision(path: &Path, delays: &mut impl Iterator<Item = u64>) -> Result<Option<String>> {
    loop {
        match std::fs::read_to_string(path) {
            Ok(s) => return Ok(Some(notes::hash(&s))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) if retry_file_lock(path, &e, delays) => continue,
            Err(e) => return Err(e.into()),
        }
    }
}

pub fn atomic_write(
    root: &Path,
    id: &str,
    content: &str,
    expected: Option<&str>,
    markdown: bool,
) -> Result<()> {
    let path = contained(root, id, markdown)?;
    let mut delays = [8, 16, 32, 64, 96].into_iter();
    if disk_revision(&path, &mut delays)?.as_deref() != expected {
        return Err(Error::new(
            "conflict",
            "The file changed on disk. Compare the disk version before saving.",
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("path", "No parent directory"))?;
    std::fs::create_dir_all(parent)?;
    contained(root, id, markdown)?;
    let mut temp = tempfile::Builder::new()
        .prefix(".synapse-save-")
        .tempfile_in(parent)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    loop {
        // Check both containment and revision again on every replacement attempt.
        contained(root, id, markdown)?;
        if disk_revision(&path, &mut delays)?.as_deref() != expected {
            return Err(Error::new(
                "conflict",
                "The file changed during save. Your edits remain in the editor.",
            ));
        }
        if expected.is_none() {
            temp.persist_noclobber(&path)
                .map_err(|e| Error::new("conflict", e.error))?;
            return Ok(());
        }
        match temp.persist(&path) {
            Ok(_) => return Ok(()),
            Err(e) if retry_file_lock(&path, &e.error, &mut delays) => temp = e.file,
            Err(_) if markdown && path.metadata().is_ok_and(|m| m.permissions().readonly()) => {
                return Err(Error::new(
                    "io",
                    "This note is read-only. Make the file writable and choose Save again.",
                ))
            }
            Err(e) => return Err(Error::new("io", e.error)),
        }
    }
}
pub fn scan(root: &Path) -> Result<Snapshot> {
    scan_with_timing(root, |_, _| {})
}

fn scan_with_timing(
    root: &Path,
    mut record: impl FnMut(&str, std::time::Duration),
) -> Result<Snapshot> {
    use std::time::Instant;
    let start = Instant::now();
    crate::transactions::recover(root)?;
    crate::archive::recover(root)?;
    let mut notes = Vec::new();
    let mut contents = HashMap::new();
    let mut card_sources = BTreeMap::new();
    let mut warnings = Vec::new();
    let mut paths = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            !IGNORED
                .iter()
                .any(|n| e.file_name().to_string_lossy().eq_ignore_ascii_case(n))
        })
    {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                warnings.push(e.to_string());
                continue;
            }
        };
        if !entry.file_type().is_file()
            || !entry
                .path()
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            continue;
        }
        let id = entry
            .path()
            .strip_prefix(root)
            .map_err(|e| Error::new("path", e))?
            .to_string_lossy()
            .replace('\\', "/");
        paths.push(id);
    }
    // Overlap Windows file opens while keeping the normal path and reparse checks
    // on every read. Each worker owns its output; final order is deterministic.
    let read_batch = |ids: &[String]| {
        ids.iter()
            .map(|id| {
                let content =
                    contained(root, id, true).and_then(|path| Ok(std::fs::read_to_string(path)?));
                (id, content)
            })
            .map(|(id, content)| (id.clone(), content))
            .collect::<Vec<_>>()
    };
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(8));
    let batches = if paths.len() < 128 || workers == 1 {
        vec![read_batch(&paths)]
    } else {
        std::thread::scope(|scope| {
            let tasks = paths
                .chunks(paths.len().div_ceil(workers))
                .map(|chunk| {
                    std::thread::Builder::new().spawn_scoped(scope, move || read_batch(chunk))
                })
                .collect::<std::io::Result<Vec<_>>>()?;
            tasks
                .into_iter()
                .map(|job| {
                    job.join()
                        .map_err(|_| Error::new("read", "Could not finish reading the folder"))
                })
                .collect::<Result<Vec<_>>>()
        })?
    };
    record("enumerate_and_read", start.elapsed());
    for (id, result) in batches.into_iter().flatten() {
        let content = match result {
            Ok(content) => content,
            Err(e) => {
                warnings.push(format!("{}: {}", id, e.message));
                continue;
            }
        };
        match notes::parse(&id, &content) {
            Ok(note) => {
                notes.push(note);
                contents.insert(id, content);
            }
            Err(e) => {
                warnings.push(format!("{}: {}", id, e.message));
                notes.push(Note {
                    title: id.clone(),
                    id,
                    subject: Default::default(),
                    subject_id: String::new(),
                    neuron_id: String::new(),
                    revision: notes::hash(&content),
                    neighbors: 0,
                });
            }
        }
    }
    notes.sort_by(|a, b| a.id.cmp(&b.id));
    record("read_and_parse", start.elapsed());
    let adopting = Instant::now();
    let organization = organization::ensure(root, &notes)?;
    record("organization", adopting.elapsed());
    let indexing = Instant::now();
    for note in &mut notes {
        let subject = organization.membership(note);
        note.subject_id = subject.id.clone();
        note.neuron_id = subject.neuron_id.clone();
        if !subject.legacy {
            note.subject = subject.preset;
        }
        let found = scoped_cards(
            note,
            contents.get(&note.id).map(String::as_str).unwrap_or(""),
            subject,
        );
        if !found.is_empty() {
            card_sources.insert(note.id.clone(), found);
        }
    }
    let mut seen = std::collections::HashSet::new();
    let cards: Vec<_> = card_sources
        .values()
        .flatten()
        .filter(|c| seen.insert(c.id.clone()))
        .cloned()
        .collect();
    let (links, edges) = links::build_scoped(&mut notes, &contents, Some(&organization));
    let (history, review_error) = match flashcards::migrate(root, &cards) {
        Ok(h) => (h, None),
        Err(e) => (History::default(), Some(e.message)),
    };
    record("index", indexing.elapsed());
    Ok(Snapshot {
        index_version: 0,
        card_sources,
        root: root.to_string_lossy().into(),
        name: root
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into(),
        notes,
        organization,
        links,
        edges,
        cards,
        history,
        warnings,
        review_error,
    })
}
#[cfg(test)]
#[test]
#[ignore = "requires a supplied fixture; copies only its Markdown into a temporary vault"]
fn profile_disposable_open() {
    let fixture = std::path::PathBuf::from(std::env::var_os("SYNAPSE_QA_FIXTURE").unwrap());
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    for entry in WalkDir::new(&fixture)
        .into_iter()
        .filter_entry(|e| e.file_name() != ".synapse")
    {
        let entry = entry.unwrap();
        if entry.file_type().is_file() && entry.path().extension().is_some_and(|e| e == "md") {
            let dest = root.join(entry.path().strip_prefix(&fixture).unwrap());
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::copy(entry.path(), dest).unwrap();
        }
    }
    for phase in ["fresh", "restore"] {
        let snap = scan_with_timing(&root, |stage, d| {
            println!("{phase} {stage} {:.2} ms", d.as_secs_f64() * 1000.)
        })
        .unwrap();
        println!(
            "{phase} {} notes, {} links",
            snap.notes.len(),
            snap.edges.len()
        );
    }
}

pub(crate) fn scoped_cards(
    note: &Note,
    content: &str,
    subject: &organization::SubjectRecord,
) -> Vec<Card> {
    let mut cards = flashcards::parse(note, content);
    for card in &mut cards {
        if let Some(key) = subject.card_keys.get(&card.content_id) {
            card.content_id = key.clone();
        }
        card.id = format!("{}:{}", subject.id, card.content_id);
    }
    cards
}
