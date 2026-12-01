use crate::{commands::Inner, vault};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, Weak,
    },
    time::Duration,
};
use tauri::Emitter;
pub struct Guard {
    _watcher: RecommendedWatcher,
    stop: Arc<AtomicBool>,
}
impl Drop for Guard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
#[derive(Default)]
struct Batch {
    full: bool,
    organization: bool,
    notes: std::collections::BTreeSet<String>,
    directories: std::collections::BTreeSet<std::path::PathBuf>,
}
impl Batch {
    fn add(&mut self, event: notify::Event, root: &Path) {
        use notify::{event::ModifyKind, EventKind};
        if event.need_rescan() {
            self.full = true;
            return;
        }
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        if event.paths.is_empty() {
            self.full = true;
        }
        let meta = root.join(".synapse");
        for p in event.paths {
            let name = p.file_name().unwrap_or_default();
            if name.to_string_lossy().starts_with(".synapse-save-") && p.extension().is_none() {
                continue;
            }
            if p.starts_with(meta.join("subject-archives")) {
                continue;
            }
            if p == meta.join("organization.json") {
                self.organization = true;
                continue;
            }
            if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) {
                if let Ok(rel) = p.strip_prefix(root) {
                    self.notes.insert(rel.to_string_lossy().replace('\\', "/"));
                } else {
                    self.full = true;
                }
                continue;
            }
            if p.is_dir() && matches!(event.kind, EventKind::Modify(ModifyKind::Any)) {
                self.directories.insert(p);
            } else if name == "flashcards.json"
                || name == "organization.json"
                || p.is_dir()
                || matches!(
                    event.kind,
                    EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
                )
            {
                self.full = true;
            }
        }
    }
    fn empty(&self) -> bool {
        !self.full && !self.organization && self.notes.is_empty() && self.directories.is_empty()
    }
    fn reconcile(&self, root: &Path, inner: &mut Inner) -> crate::errors::Result<bool> {
        if let Some(snapshot) = &mut inner.snapshot {
            let accounted = self.directories.iter().all(|dir| {
                (self.organization && dir == &root.join(".synapse"))
                    || self
                        .notes
                        .iter()
                        .any(|id| root.join(id).parent() == Some(dir.as_path()))
            });
            if !self.full
                && accounted
                && (!self.organization
                    || crate::organization::indexed_revision(root, &snapshot.organization)?
                        .is_some())
            {
                let mut changed = false;
                for id in &self.notes {
                    let Some(old) = snapshot.notes.iter().find(|n| n.id == *id) else {
                        return rescan(root, inner);
                    };
                    let Ok(doc) = vault::read(root, id) else {
                        return rescan(root, inner);
                    };
                    if old.revision != doc.revision {
                        snapshot.index_note(id, &doc.content);
                        changed = true;
                    }
                }
                return Ok(changed);
            }
        }
        rescan(root, inner)
    }
}
fn rescan(root: &Path, inner: &mut Inner) -> crate::errors::Result<bool> {
    let mut fresh = vault::scan(root)?;
    fresh.index_version = inner.snapshot.as_ref().map_or(0, |s| s.index_version);
    if inner.snapshot.as_ref() == Some(&fresh) {
        return Ok(false);
    }
    fresh.index_version = crate::index::version();
    inner.snapshot = Some(fresh);
    Ok(true)
}
pub fn start(
    root: &Path,
    state: Weak<Mutex<Inner>>,
    app: tauri::AppHandle,
) -> crate::errors::Result<Guard> {
    let (tx, rx) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let _ = tx.send(event);
    })
    .map_err(|e| crate::errors::Error::new("watcher", e))?;
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|e| crate::errors::Error::new("watcher", e))?;
    let root = root.to_owned();
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    std::thread::spawn(move || {
        let accumulate = |batch: &mut Batch, event: notify::Result<notify::Event>| match event {
            Ok(e) => batch.add(e, &root),
            Err(e) => {
                let _ = app.emit("watcher-error", (&root, e.to_string()));
                batch.full = true;
            }
        };
        while !stopped.load(Ordering::Relaxed) {
            let event = match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(e) => e,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => break,
            };
            let mut batch = Batch::default();
            accumulate(&mut batch, event);
            if batch.empty() {
                continue;
            }
            let until = std::time::Instant::now() + Duration::from_millis(500);
            while std::time::Instant::now() < until {
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(next) => accumulate(&mut batch, next),
                    Err(_) => break,
                }
            }
            if stopped.load(Ordering::Relaxed) {
                break;
            }
            let Some(state) = state.upgrade() else {
                break;
            };
            let Ok(mut inner) = state.lock() else {
                break;
            };
            if inner.root.as_ref() != Some(&root) {
                break;
            }
            match batch.reconcile(&root, &mut inner) {
                Ok(true) => {
                    let _ = app.emit("vault-changed", inner.snapshot.as_ref());
                }
                Ok(false) => {}
                Err(e) => {
                    let _ = app.emit("watcher-error", (&root, e.message));
                }
            }
        }
    });
    Ok(Guard {
        _watcher: watcher,
        stop,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::{
        event::{Flag, ModifyKind},
        Event, EventKind,
    };
    #[test]
    fn own_write_is_absorbed_and_external_note_in_same_batch_is_reconciled() {
        let vault_dir = tempfile::tempdir().unwrap();
        let root = vault_dir.path().canonicalize().unwrap();
        for name in ["A.md", "B.md", "untouched.md"] {
            std::fs::write(root.join(name), name).unwrap();
        }
        let mut inner = Inner::default();
        let mut index = vault::scan(&root).unwrap();
        std::fs::write(root.join("A.md"), "[[B]]").unwrap();
        index.index_note("A.md", "[[B]]");
        let version = index.index_version;
        let last = index
            .notes
            .iter()
            .find(|n| n.id == "untouched.md")
            .unwrap()
            .revision
            .clone();
        inner.snapshot = Some(index);
        // A full scan would discover this sentinel. No event for it was submitted.
        std::fs::write(root.join("untouched.md"), "sentinel").unwrap();
        let mut event = Batch::default();
        event.directories.insert(root.clone());
        event.notes.insert("A.md".into());
        assert!(!event.reconcile(&root, &mut inner).unwrap());
        assert_eq!(inner.snapshot.as_ref().unwrap().index_version, version);
        std::fs::write(root.join("B.md"), "New :: Card").unwrap();
        event.notes.insert("B.md".into());
        assert!(event.reconcile(&root, &mut inner).unwrap());
        let indexed = inner.snapshot.as_ref().unwrap();
        assert_eq!(indexed.cards[0].question, "New");
        assert_eq!(
            indexed
                .notes
                .iter()
                .find(|n| n.id == "untouched.md")
                .unwrap()
                .revision,
            last
        );
    }
    #[test]
    fn mixed_saves_keep_each_note_and_rescan_request() {
        let root = Path::new("vault");
        let mut batch = Batch::default();
        for path in [
            ".synapse/organization.json",
            "A.md",
            "B.md",
            ".synapse-save-tmp",
        ] {
            batch.add(
                Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.join(path)),
                root,
            );
        }
        assert!(batch.organization && !batch.full);
        assert_eq!(batch.notes.len(), 2);
        batch.add(Event::new(EventKind::Any).set_flag(Flag::Rescan), root);
        assert!(batch.full);
    }
}
