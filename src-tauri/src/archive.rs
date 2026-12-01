use crate::{
    commands::{self, Backend},
    errors::{Error, Result},
    flashcards::{self, History, Review},
    notes,
    organization::{self, Location, Organization, SubjectRecord},
    packages, study, transactions,
    vault::{self, Snapshot},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use tauri::State;

const PENDING: &str = "pending-subject-archive.json";
const COLLECTION: &str = "subject-archives";
fn problem(detail: impl ToString) -> Error {
    Error::new("archive", detail)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    schema: u8,
    subject: SubjectRecord,
    network_name: String,
    files: BTreeMap<String, String>,
    assets: BTreeMap<String, String>,
    legacy: BTreeMap<String, String>,
    reviews: BTreeMap<String, Review>,
    study: study::Store,
    was_fallback: bool,
    replacement: Option<SubjectRecord>,
    created_at: i64,
}
#[derive(Serialize)]
pub struct Impact {
    token: String,
    name: String,
    notes: Vec<String>,
    flashcards: Vec<String>,
    quizzes: Vec<String>,
    reminders: Vec<String>,
    attempts: usize,
    reviews: usize,
    batches: Vec<String>,
    attachments: usize,
}
#[derive(Serialize)]
pub struct Entry {
    id: String,
    name: String,
    network: String,
    created_at: i64,
    notes: usize,
}
#[derive(Serialize)]
pub struct Archived {
    snapshot: Snapshot,
    archive_id: String,
}

fn folder(root: &Path, id: &str) -> Result<PathBuf> {
    study::uuid(id)?;
    vault::contained(
        &organization::area(root)?,
        &format!("{COLLECTION}/{id}"),
        false,
    )
}
fn manifest(root: &Path, id: &str) -> Result<Archive> {
    let dir = folder(root, id)?.canonicalize()?;
    let data: Archive = serde_json::from_str(&fs::read_to_string(vault::contained(
        &dir,
        "subject.json",
        false,
    )?)?)?;
    if data.schema != 1
        || data
            .files
            .values()
            .chain(data.assets.values())
            .any(|s| !organization::hash_id(s))
    {
        return Err(problem("Unsupported or damaged subject archive."));
    }
    study::uuid(&data.subject.id)?;
    study::validate(&data.study)?;
    Ok(data)
}
fn read_state(dir: &Path) -> Result<Option<String>> {
    transactions::current(dir, "state")
}
fn file_hash(path: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    std::io::copy(&mut fs::File::open(path)?, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}
fn split<T>(items: &mut Vec<T>, keep: impl Fn(&T) -> bool) -> Vec<T> {
    let (remaining, owned) = std::mem::take(items).into_iter().partition(keep);
    *items = remaining;
    owned
}
fn take_study(
    store: &mut study::Store,
    sid: &str,
    files: &BTreeMap<String, String>,
) -> study::Store {
    let quizzes = split(&mut store.quizzes, |q| q.subject_id != sid);
    let attempts = split(&mut store.attempts, |a| {
        !quizzes.iter().any(|q| q.id == a.quiz_id)
    });
    let reminders = split(&mut store.reminders, |r| {
        r.draft.subject_id.as_deref() != Some(sid)
            && !r
                .draft
                .source_id
                .as_ref()
                .is_some_and(|id| files.contains_key(id))
    });
    let flashcard_batches = split(&mut store.flashcard_batches, |b| b.subject_id != sid);
    let (receipts, remaining) =
        std::mem::take(&mut store.receipts)
            .into_iter()
            .partition(|(_, r)| {
                quizzes.iter().any(|q| q.id == r.target)
                    || reminders.iter().any(|n| n.id == r.target)
                    || files.contains_key(&r.target)
            });
    store.receipts = remaining;
    study::Store {
        quizzes,
        attempts,
        reminders,
        flashcard_batches,
        receipts,
        ..Default::default()
    }
}
fn restore_study(store: &mut study::Store, saved: &study::Store) -> Result<()> {
    if saved
        .receipts
        .keys()
        .any(|k| store.receipts.contains_key(k))
    {
        return Err(problem(
            "A saved study entry already uses an archived identifier.",
        ));
    }
    store.quizzes.extend_from_slice(&saved.quizzes);
    store.attempts.extend_from_slice(&saved.attempts);
    store.reminders.extend_from_slice(&saved.reminders);
    store
        .flashcard_batches
        .extend_from_slice(&saved.flashcard_batches);
    store.receipts.extend(saved.receipts.clone());
    study::validate(store)
}

struct Plan {
    archive: Archive,
    impact: Impact,
    org: Organization,
    history: History,
    store: study::Store,
    before: (Organization, History, study::Store),
}
fn plan(root: &Path, sid: &str) -> Result<Plan> {
    // Destructive decisions use a fresh disk inventory, including notes written since preview.
    let snapshot = vault::scan(root)?;
    if let Some(err) = snapshot.review_error {
        return Err(problem(err));
    }
    if !snapshot.warnings.is_empty() {
        // A malformed header can still be archived byte-for-byte. An unreadable note cannot.
        for warning in &snapshot.warnings {
            if !snapshot
                .notes
                .iter()
                .any(|n| warning.starts_with(&format!("{}: ", n.id)))
            {
                return Err(problem(format!(
                    "Resolve this unreadable file before archiving: {warning}"
                )));
            }
        }
    }
    let mut org = snapshot.organization;
    let subject = org.subject(sid)?.clone();
    let net = org
        .neurons
        .iter()
        .find(|n| n.id == subject.neuron_id)
        .ok_or_else(|| problem("Network unavailable"))?;
    let network_name = net.name.clone();
    let mut files = BTreeMap::new();
    let mut assets = BTreeMap::new();
    for n in snapshot.notes.iter().filter(|n| n.subject_id == sid) {
        let doc = vault::read(root, &n.id)?;
        files.insert(n.id.clone(), doc.revision);
        // Attachments remain live at their original paths, including references expressed
        // in other Markdown dialects. Also back up recognized local media for restoration.
        for (_, url) in packages::media_refs(&doc.content).unwrap_or_default() {
            if let Ok(Some(rel)) = packages::local_path(&n.id, &url) {
                if packages::attachment(&rel) && !assets.contains_key(&rel) {
                    if let Ok(path) = vault::contained(root, &rel, false) {
                        if path.is_file() {
                            assets.insert(rel, file_hash(&path)?);
                        }
                    }
                }
            }
        }
    }
    let mut store = study::load(root)?.data;
    let before = (org.clone(), snapshot.history.clone(), store.clone());
    let study = take_study(&mut store, sid, &files);
    let mut history = snapshot.history;
    let prefix = format!("{sid}:");
    let (reviews, remaining) = std::mem::take(&mut history.cards)
        .into_iter()
        .partition(|(k, _)| k.starts_with(&prefix));
    history.cards = remaining;
    let legacy = org
        .legacy_notes
        .iter()
        .filter(|(_, v)| v.as_str() == sid)
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let was_fallback = org.fallback_subject == sid;
    let archive = Archive {
        schema: 1,
        subject,
        network_name,
        files,
        assets,
        legacy,
        reviews,
        study,
        was_fallback,
        replacement: None,
        created_at: 0,
    };
    // The confirmation covers all affected file revisions, study contents and assignments.
    let token = notes::hash(&serde_json::to_string(&archive)?);
    let impact = Impact {
        token,
        name: archive.subject.name.clone(),
        notes: archive.files.keys().cloned().collect(),
        flashcards: snapshot
            .cards
            .iter()
            .filter(|c| c.subject_id == sid)
            .map(|c| c.question.clone())
            .collect(),
        quizzes: archive
            .study
            .quizzes
            .iter()
            .map(|q| q.draft.title.clone())
            .collect(),
        reminders: archive
            .study
            .reminders
            .iter()
            .map(|r| r.draft.title.clone())
            .collect(),
        attempts: archive.study.attempts.len(),
        reviews: archive.reviews.len(),
        batches: archive
            .study
            .flashcard_batches
            .iter()
            .map(|b| b.draft.title.clone())
            .collect(),
        attachments: archive.assets.len(),
    };
    org.legacy_notes.retain(|_, v| v != sid);
    Ok(Plan {
        archive,
        impact,
        org,
        history,
        store,
        before,
    })
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    before: Option<String>,
    after: String,
}
impl Change {
    fn new<T: Serialize>(root: &Path, file: &str, value: &T, baseline: &T) -> Result<Option<Self>> {
        let after = serde_json::to_string_pretty(value)?;
        if after == serde_json::to_string_pretty(baseline)? {
            return Ok(None);
        }
        let before = transactions::current(root, file)?;
        // The loaded baseline and the current file must agree, even if external
        // software happened to write between inventory and journal creation.
        if let Some(text) = &before {
            let disk: serde_json::Value = serde_json::from_str(text)?;
            let equal = match file {
                "organization.json" => {
                    serde_json::to_value(serde_json::from_value::<Organization>(disk)?)?
                }
                "flashcards.json" => serde_json::to_value(flashcards::decode(text)?)?,
                _ => serde_json::to_value(serde_json::from_value::<study::Store>(disk)?)?,
            };
            if equal != serde_json::to_value(baseline)? {
                return Err(problem(
                    "The vault changed during this operation. Reopen the preview and try again.",
                ));
            }
        } else if file == "organization.json"
            || (file == "study.json"
                && serde_json::to_value(baseline)?
                    != serde_json::to_value(study::Store::default())?)
            || (file == "flashcards.json"
                && serde_json::to_value(baseline)? != serde_json::to_value(History::default())?)
        {
            return Err(problem(
                "Metadata changed during this operation. Reopen the preview.",
            ));
        }
        Ok(Some(Self { before, after }))
    }
    fn check(&self, root: &Path, file: &str) -> Result<()> {
        let current = transactions::current(root, file)?;
        if !transactions::acceptable(&current, self.before.as_deref(), &self.after) {
            return Err(problem(format!(
                "{file} changed outside Synapse. Existing data has been preserved."
            )));
        }
        if current.as_deref() != Some(&self.after)
            && fs::metadata(root.join(file)).is_ok_and(|m| m.permissions().readonly())
        {
            return Err(problem(format!(
                "{file} is read-only. Restore write access and try again."
            )));
        }
        Ok(())
    }
    fn apply(&self, root: &Path, file: &str) -> Result<()> {
        if transactions::current(root, file)?.as_deref() != Some(&self.after) {
            vault::atomic_write(
                root,
                file,
                &self.after,
                self.before.as_ref().map(|s| notes::hash(s)).as_deref(),
                false,
            )?;
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    id: String,
    restore: bool,
    org: Change,
    history: Option<Change>,
    study: Option<Change>,
}
fn journal(
    root: &Path,
    id: &str,
    restore: bool,
    org: &Organization,
    history: &History,
    store: &study::Store,
    before: &(Organization, History, study::Store),
) -> Result<Journal> {
    let meta = organization::area(root)?;
    Ok(Journal {
        id: id.into(),
        restore,
        org: Change::new(&meta, "organization.json", org, &before.0)?
            .ok_or_else(|| problem("Subject already in that state"))?,
        history: Change::new(root, "flashcards.json", history, &before.1)?,
        study: Change::new(&meta, "study.json", store, &before.2)?,
    })
}

fn paths(root: &Path, dir: &Path, id: &str, restoring: bool) -> Result<(PathBuf, PathBuf)> {
    let live = vault::contained(root, id, true)?;
    let stored = vault::contained(dir, &format!("notes/{id}"), true)?;
    Ok(if restoring {
        (stored, live)
    } else {
        (live, stored)
    })
}
fn check(root: &Path, dir: &Path, a: &Archive, j: &Journal, recovery: bool) -> Result<()> {
    let meta = organization::area(root)?;
    j.org.check(&meta, "organization.json")?;
    let after: Organization = serde_json::from_str(&j.org.after)?;
    organization::validate(root, &after)?;
    if let Some(c) = &j.history {
        c.check(root, "flashcards.json")?;
        flashcards::decode(&c.after)?;
    }
    if let Some(c) = &j.study {
        c.check(&meta, "study.json")?;
        study::validate(&serde_json::from_str(&c.after)?)?;
    }
    for (id, hash) in &a.files {
        let (from, to) = paths(root, dir, id, j.restore)?;
        let source = match (from.exists(), to.exists()) {
            (true, false) => from,
            (false, true) if recovery => to,
            // Both names can survive a crash between publishing and unlinking.
            (true, true) if recovery && file_hash(&to)? == *hash => from,
            _ => {
                return Err(problem(format!(
                    "Cannot move {id}. A file is missing or its destination is occupied."
                )))
            }
        };
        if file_hash(&source)? != *hash {
            return Err(problem(format!(
                "{id} changed. Existing files have been preserved."
            )));
        }
    }
    Ok(())
}
fn copy_missing(from: &Path, to: &Path, expected: &str) -> Result<()> {
    let parent = to
        .parent()
        .ok_or_else(|| problem("Invalid destination path"))?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    std::io::copy(&mut fs::File::open(from)?, tmp.as_file_mut())?;
    tmp.as_file().sync_all()?;
    if file_hash(tmp.path())? != expected {
        return Err(problem("A file changed during the copy. Try again."));
    }
    tmp.persist_noclobber(to).map_err(|e| problem(e.error))?;
    Ok(())
}
fn begin(root: &Path, a: &Archive, j: &Journal) -> Result<()> {
    let meta = organization::area(root)?;
    let dir = folder(root, &j.id)?.canonicalize()?;
    check(root, &dir, a, j, false)?;
    vault::atomic_write(&meta, PENDING, &serde_json::to_string(j)?, None, false)?;
    recover(root)
}
pub fn recover(root: &Path) -> Result<()> {
    let meta = organization::area(root)?;
    let Some(text) = transactions::current(&meta, PENDING)? else {
        return Ok(());
    };
    let j: Journal = serde_json::from_str(&text)?;
    let dir = folder(root, &j.id)?.canonicalize()?;
    let a = manifest(root, &j.id)?;
    check(root, &dir, &a, &j, true)?;
    for (id, hash) in &a.files {
        let (from, to) = paths(root, &dir, id, j.restore)?;
        if from.exists() {
            fs::create_dir_all(to.parent().ok_or_else(|| problem("Invalid note path"))?)?;
            let (from, to) = paths(root, &dir, id, j.restore)?;
            if !to.exists() {
                // Publishing with no replacement protects files created after preflight.
                // A verified copy also works on volumes that do not support hard links.
                if let Err(e) = fs::hard_link(&from, &to) {
                    if e.kind() == std::io::ErrorKind::AlreadyExists {
                        return Err(problem(format!("{id} already exists.")));
                    }
                    copy_missing(&from, &to, hash)?;
                }
            }
            if file_hash(&from)? != *hash || file_hash(&to)? != *hash {
                return Err(problem(format!(
                    "{id} changed while moving. Both copies have been preserved."
                )));
            }
            fs::remove_file(from)?;
        }
    }
    if j.restore {
        for (id, hash) in &a.assets {
            if !packages::attachment(id) {
                return Err(problem("Invalid archived attachment"));
            }
            let to = vault::contained(root, id, false)?;
            if !to.exists() {
                copy_missing(
                    &vault::contained(&dir, &format!("attachments/{id}"), false)?,
                    &to,
                    hash,
                )?;
            }
        }
    }
    if let Some(c) = &j.history {
        c.apply(root, "flashcards.json")?;
    }
    if let Some(c) = &j.study {
        c.apply(&meta, "study.json")?;
    }
    j.org.apply(&meta, "organization.json")?;
    let state = if j.restore { "restored" } else { "archived" };
    let prev = read_state(&dir)?;
    if prev.as_deref() != Some(state) {
        vault::atomic_write(
            &dir,
            "state",
            state,
            prev.as_ref().map(|s| notes::hash(s)).as_deref(),
            false,
        )?;
    }
    if transactions::current(&meta, PENDING)?.as_deref() != Some(&text) {
        return Err(problem("The recovery journal changed. Reopen the vault."));
    }
    fs::remove_file(vault::contained(&meta, PENDING, false)?)?;
    Ok(())
}
fn remove(root: &Path, sid: &str, token: &str) -> Result<String> {
    let Plan {
        mut archive,
        impact,
        mut org,
        history,
        store,
        before,
    } = plan(root, sid)?;
    if impact.token != token {
        return Err(problem(
            "Subject contents changed. Review the updated contents before deleting.",
        ));
    }
    let id = organization::id();
    archive.created_at = study::now();
    if archive.was_fallback {
        let mut fallback = archive.subject.clone();
        fallback.id = organization::id();
        fallback.name = org.unique_name(&fallback.neuron_id, "Unassigned", None);
        fallback.root = None;
        fallback.legacy = true;
        fallback.card_keys.clear();
        fallback.external_links.clear();
        fallback.preset = crate::subjects::Subject::General;
        fallback.color = organization::preset_details(fallback.preset).1.into();
        org.fallback_subject = fallback.id.clone();
        org.subjects.push(fallback.clone());
        archive.replacement = Some(fallback);
    }
    org.subjects.retain(|s| s.id != sid);
    if org.location.subject_id.as_deref() == Some(sid) {
        org.location = Location {
            neuron_id: Some(archive.subject.neuron_id.clone()),
            subject_id: None,
        };
    }
    organization::validate(root, &org)?;
    let j = journal(root, &id, false, &org, &history, &store, &before)?;
    let dir = folder(root, &id)?;
    fs::create_dir_all(
        dir.parent()
            .ok_or_else(|| problem("Invalid archive folder"))?,
    )?;
    fs::create_dir(&dir)?;
    let dir = dir.canonicalize()?;
    for (path, hash) in &archive.assets {
        copy_missing(
            &vault::contained(root, path, false)?,
            &vault::contained(&dir, &format!("attachments/{path}"), false)?,
            hash,
        )?;
    }
    vault::atomic_write(
        &dir,
        "subject.json",
        &serde_json::to_string_pretty(&archive)?,
        None,
        false,
    )?;
    begin(root, &archive, &j)?;
    Ok(id)
}
fn restore(root: &Path, id: &str) -> Result<()> {
    let snapshot = vault::scan(root)?;
    let dir = folder(root, id)?.canonicalize()?;
    let a = manifest(root, id)?;
    if read_state(&dir)?.as_deref() != Some("archived") {
        return Err(problem("This subject has already been restored."));
    }
    let mut org = snapshot.organization;
    let mut history = flashcards::load(root)?.0;
    let mut store = study::load(root)?.data;
    let before = (org.clone(), history.clone(), store.clone());
    if org.subjects.iter().any(|s| s.id == a.subject.id)
        || org.unique_name(&a.subject.neuron_id, &a.subject.name, None) != a.subject.name
    {
        return Err(problem(
            "A subject already uses this name or ID. Rename the active subject before restoring.",
        ));
    }
    if !org.neurons.iter().any(|n| n.id == a.subject.neuron_id) {
        return Err(problem("The original network is missing."));
    }
    if a.subject.root.as_ref().is_some_and(|r| {
        snapshot.notes.iter().any(|n| {
            n.id.to_lowercase()
                .starts_with(&format!("{}/", r.to_lowercase()))
        })
    }) {
        return Err(problem(
            "The original subject folder now contains other notes. Move them before restoring.",
        ));
    }
    for (path, sid) in &a.legacy {
        if org.legacy_notes.contains_key(path) || sid != &a.subject.id {
            return Err(problem("An original note now belongs to another subject."));
        }
        org.legacy_notes.insert(path.clone(), sid.clone());
    }
    for (key, value) in &a.reviews {
        if history.cards.insert(key.clone(), value.clone()).is_some() {
            return Err(problem(
                "An active review already uses an archived card ID.",
            ));
        }
    }
    restore_study(&mut store, &a.study)?;
    if let Some(replacement) = &a.replacement {
        if org.fallback_subject == replacement.id {
            org.fallback_subject = a.subject.id.clone();
            let used = snapshot
                .notes
                .iter()
                .any(|n| n.subject_id == replacement.id)
                || org.legacy_notes.values().any(|s| s == &replacement.id)
                || history
                    .cards
                    .keys()
                    .any(|k| k.starts_with(&format!("{}:", replacement.id)))
                || store.quizzes.iter().any(|q| q.subject_id == replacement.id)
                || store
                    .flashcard_batches
                    .iter()
                    .any(|b| b.subject_id == replacement.id)
                || store
                    .reminders
                    .iter()
                    .any(|r| r.draft.subject_id.as_deref() == Some(&replacement.id));
            if used {
                // A loose Markdown file added while the original fallback was archived
                // keeps the subject it was shown in, even after the fallback changes.
                for n in snapshot
                    .notes
                    .iter()
                    .filter(|n| n.subject_id == replacement.id)
                {
                    org.legacy_notes
                        .entry(n.id.clone())
                        .or_insert_with(|| replacement.id.clone());
                }
            } else {
                org.subjects.retain(|s| s != replacement);
            }
        }
    }
    org.subjects.push(a.subject.clone());
    org.location = Location {
        neuron_id: Some(a.subject.neuron_id.clone()),
        subject_id: Some(a.subject.id.clone()),
    };
    organization::validate(root, &org)?;
    let j = journal(root, id, true, &org, &history, &store, &before)?;
    begin(root, &a, &j)
}
#[tauri::command]
pub async fn subject_impact(
    state: State<'_, Backend>,
    vault_root: String,
    subject_id: String,
) -> Result<Impact> {
    commands::work(&state, move |i| {
        Ok(plan(&commands::root(i, &vault_root)?, &subject_id)?.impact)
    })
    .await
}

#[tauri::command]
pub async fn archive_subject(
    state: State<'_, Backend>,
    vault_root: String,
    subject_id: String,
    token: String,
) -> Result<Archived> {
    commands::work(&state, move |i| {
        let root = commands::root(i, &vault_root)?;
        let id = remove(&root, &subject_id, &token)?;
        Ok(Archived {
            snapshot: commands::refresh(i, &root)?,
            archive_id: id,
        })
    })
    .await
}
#[tauri::command]
pub async fn archived_subjects(
    state: State<'_, Backend>,
    vault_root: String,
) -> Result<Vec<Entry>> {
    commands::work(&state, move |i| {
        let root = commands::root(i, &vault_root)?;
        let collection = vault::contained(&organization::area(&root)?, COLLECTION, false)?;
        let mut result = Vec::new();
        if collection.is_dir() {
            for entry in fs::read_dir(collection)? {
                let entry = entry?;
                let id = entry.file_name().to_string_lossy().into_owned();
                if uuid::Uuid::parse_str(&id).is_err() {
                    continue;
                }
                let dir = folder(&root, &id)?.canonicalize()?;
                if read_state(&dir)?.as_deref() != Some("archived") {
                    continue;
                }
                let a = manifest(&root, &id)?;
                result.push(Entry {
                    id,
                    name: a.subject.name,
                    network: a.network_name,
                    created_at: a.created_at,
                    notes: a.files.len(),
                });
            }
        }
        result.sort_by_key(|e| std::cmp::Reverse(e.created_at));
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn restore_subject(
    state: State<'_, Backend>,
    vault_root: String,
    archive_id: String,
) -> Result<Snapshot> {
    commands::work(&state, move |i| {
        let root = commands::root(i, &vault_root)?;
        restore(&root, &archive_id)?;
        commands::refresh(i, &root)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changed_preview_restoration_collision_and_fallback_membership() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        fs::write(root.join("one.md"), "One :: First\n![shared](image.png)").unwrap();
        fs::write(root.join("image.png"), [1u8, 2, 3]).unwrap();
        let snap = vault::scan(&root).unwrap();
        let sid = snap.organization.fallback_subject.clone();
        let original = snap.organization.subject(&sid).unwrap().clone();
        let preview = plan(&root, &sid).unwrap();
        fs::write(root.join("one.md"), "One :: Changed\n![shared](image.png)").unwrap();
        assert!(remove(&root, &sid, &preview.impact.token).is_err());
        let current = plan(&root, &sid).unwrap();
        assert_eq!(current.impact.attachments, 1);
        let id = remove(&root, &sid, &current.impact.token).unwrap();
        let after = vault::scan(&root).unwrap();
        assert!(after.notes.is_empty());
        assert_ne!(after.organization.fallback_subject, sid);
        assert_eq!(fs::read(root.join("image.png")).unwrap(), [1, 2, 3]);
        fs::write(root.join("one.md"), "A different file").unwrap();
        assert!(restore(&root, &id).is_err());
        assert_eq!(
            fs::read_to_string(root.join("one.md")).unwrap(),
            "A different file"
        );
        fs::rename(root.join("one.md"), root.join("new work.md")).unwrap();
        fs::remove_file(root.join("image.png")).unwrap();
        restore(&root, &id).unwrap();
        let final_index = vault::scan(&root).unwrap();
        assert_eq!(final_index.organization.subject(&sid).unwrap(), &original);
        assert_eq!(final_index.organization.fallback_subject, sid);
        assert_eq!(
            final_index
                .notes
                .iter()
                .find(|n| n.id == "new work.md")
                .unwrap()
                .subject_id,
            after.organization.fallback_subject
        );
        assert_eq!(fs::read(root.join("image.png")).unwrap(), [1, 2, 3]);
        assert_eq!(final_index.organization.location.subject_id, Some(sid));
        assert!(restore(&root, &id).is_err());
    }
    #[test]
    fn interrupted_move_resumes_without_overwriting_an_external_edit() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        for id in ["A.md", "B.md"] {
            fs::write(root.join(id), id).unwrap();
        }
        let snap = vault::scan(&root).unwrap();
        let sid = snap.organization.fallback_subject.clone();
        let token = plan(&root, &sid).unwrap().impact.token;
        let id = remove(&root, &sid, &token).unwrap();
        let saved = manifest(&root, &id).unwrap();
        let dir = folder(&root, &id).unwrap().canonicalize().unwrap();
        let snapshot = vault::scan(&root).unwrap();
        let mut org = snapshot.organization;
        let store = study::load(&root).unwrap().data;
        let before = (org.clone(), snapshot.history.clone(), store.clone());
        org.subjects.push(saved.subject.clone());
        org.legacy_notes.extend(saved.legacy.clone());
        let j = journal(&root, &id, true, &org, &snapshot.history, &store, &before).unwrap();
        let meta = organization::area(&root).unwrap();
        vault::atomic_write(
            &meta,
            PENDING,
            &serde_json::to_string(&j).unwrap(),
            None,
            false,
        )
        .unwrap();
        let (from, to) = paths(&root, &dir, "A.md", true).unwrap();
        fs::rename(from, &to).unwrap();
        fs::write(&to, "External change").unwrap();
        assert!(recover(&root).is_err());
        assert_eq!(fs::read_to_string(&to).unwrap(), "External change");
        assert!(!root.join("B.md").exists());
        fs::write(&to, "A.md").unwrap();
        recover(&root).unwrap();
        assert_eq!(fs::read_to_string(root.join("B.md")).unwrap(), "B.md");
        assert!(!meta.join(PENDING).exists());
        recover(&root).unwrap();
    }
}
