//! Intent is persisted before staging. Renames use held handles and never clobber.
use super::{fs, model::*};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub root_id: String,
    pub path: String,
    pub before: Option<Entry>,
    pub after: Option<Entry>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Journal {
    pub version: u32,
    pub id: String,
    pub steps: Vec<Step>,
}
impl Journal {
    pub fn new(id: String, before: &Manifest, after: &Manifest) -> Self {
        let mut map: BTreeMap<(String, String), Step> = BTreeMap::new();
        for entry in &before.files {
            map.insert(
                (entry.root_id.clone(), entry.path.clone()),
                Step {
                    root_id: entry.root_id.clone(),
                    path: entry.path.clone(),
                    before: Some(entry.clone()),
                    after: None,
                },
            );
        }
        for entry in &after.files {
            map.entry((entry.root_id.clone(), entry.path.clone()))
                .or_insert_with(|| Step {
                    root_id: entry.root_id.clone(),
                    path: entry.path.clone(),
                    before: None,
                    after: None,
                })
                .after = Some(entry.clone());
        }
        Self {
            version: 1,
            id,
            steps: map.into_values().filter(|s| s.before != s.after).collect(),
        }
    }
    fn paths(&self, index: usize, roots: &[Root]) -> Result<(PathBuf, PathBuf, PathBuf)> {
        if self.version != 1 || !valid_id(&self.id) || self.steps.len() > MAX_FILES * 2 {
            return Err("invalid_restore_journal".into());
        }
        let step = self.steps.get(index).ok_or("invalid_restore_step")?;
        if !valid_relative(&step.path) {
            return Err("invalid_restore_path".into());
        }
        for entry in step.before.iter().chain(&step.after) {
            if entry.path != step.path
                || entry.root_id != step.root_id
                || !valid_hash(&entry.hash)
                || entry.size > MAX_FILE_BYTES
            {
                return Err("invalid_restore_entry".into());
            }
        }
        let root = roots
            .iter()
            .find(|r| r.id == step.root_id)
            .ok_or("restore_root_missing")?;
        let target = if root.kind == "file" {
            let path = PathBuf::from(&root.path);
            if path.file_name().and_then(|n| n.to_str()) != Some(&step.path) {
                return Err("restore_file_scope_mismatch".into());
            }
            path
        } else {
            Path::new(&root.path).join(&step.path)
        };
        let parent = target.parent().ok_or("restore_parent_missing")?;
        Ok((
            target.clone(),
            parent.join(format!(".shadow-restore-{}-{index}.old", self.id)),
            parent.join(format!(".shadow-restore-{}-{index}.new", self.id)),
        ))
    }
}
struct Held {
    target: PathBuf,
    old_path: PathBuf,
    new_path: PathBuf,
    old: Option<File>,
    new: Option<File>,
    old_moved: bool,
    new_moved: bool,
}
pub struct Prepared {
    items: Vec<Held>,
    _guards: Vec<fs::Guards>,
}
fn check(file: &mut File, entry: &Entry) -> Result<()> {
    if fs::hash_file(file, entry.size, &AtomicBool::new(false))? != entry.hash {
        return Err("restore_current_content_changed".into());
    }
    Ok(())
}
pub fn prepare(
    journal: &Journal,
    roots: &[Root],
    data: &Path,
    base: &Path,
    after: &Manifest,
    cancel: &AtomicBool,
) -> Result<Prepared> {
    fs::verify(base, after, cancel)?;
    let mut prepared = Prepared {
        items: vec![],
        _guards: vec![],
    };
    for root in roots {
        prepared._guards.push(fs::root_guard(root, data)?);
    }
    for (i, step) in journal.steps.iter().enumerate() {
        fs::check_cancel(cancel)?;
        let (target, old_path, new_path) = journal.paths(i, roots)?;
        // Create only missing descendants under the already approved directory.
        let parent = target.parent().ok_or("restore_parent_missing")?;
        let mut missing = Vec::new();
        let mut existing = parent;
        while !existing.exists() {
            missing.push(existing.to_owned());
            existing = existing.parent().ok_or("restore_parent_missing")?;
        }
        prepared._guards.push(fs::guard(existing)?);
        for dir in missing.into_iter().rev() {
            std::fs::create_dir(&dir).map_err(|_| "restore_directory_create_failed")?;
            prepared._guards.push(fs::guard(&dir)?);
        }
        prepared._guards.push(fs::guard(parent)?);
        if old_path.exists() || new_path.exists() {
            return Err("restore_artifact_conflict".into());
        }
        let old = if let Some(entry) = &step.before {
            let mut f = fs::movable(&target, false)?;
            check(&mut f, entry)?;
            Some(f)
        } else {
            if target.exists() {
                return Err("restore_new_file_conflict".into());
            }
            None
        };
        let mut held = Held {
            target,
            old_path,
            new_path,
            old,
            new: None,
            old_moved: false,
            new_moved: false,
        };
        if let Some(entry) = &step.after {
            let mut source = fs::open_read(&base.join(&after.id).join(&entry.hash))?;
            check(&mut source, entry)?;
            use std::io::Seek;
            source.rewind().map_err(|_| "restore_read_failed")?;
            held.new = Some(fs::movable(&held.new_path, true)?);
            let output = held.new.as_mut().ok_or("restore_stage_missing")?;
            // Keep stage handle in the rollback owner even if copying/flush fails.
            let copy = std::io::copy(&mut source.take(entry.size + 1), output)
                .map_err(|_| "restore_stage_write_failed".to_string())
                .and_then(|_| {
                    output
                        .flush()
                        .map_err(|_| "restore_stage_write_failed".to_string())
                })
                .and_then(|_| {
                    output
                        .sync_all()
                        .map_err(|_| "restore_stage_flush_failed".to_string())
                });
            prepared.items.push(held);
            copy?;
        } else {
            prepared.items.push(held);
        }
    }
    Ok(prepared)
}
impl Prepared {
    pub fn apply(&mut self, cancel: &AtomicBool, fail_after: Option<usize>) -> Result<()> {
        for (i, item) in self.items.iter_mut().enumerate() {
            fs::check_cancel(cancel)?;
            if fail_after == Some(i) {
                return Err("synthetic_restore_interruption".into());
            }
            if let Some(file) = &item.old {
                fs::rename_handle(file, &item.old_path)?;
                item.old_moved = true;
            }
            if let Some(file) = &item.new {
                fs::rename_handle(file, &item.target)?;
                item.new_moved = true;
            }
        }
        Ok(())
    }
    pub fn rollback(&mut self) -> Result<()> {
        for item in self.items.iter_mut().rev() {
            if item.new_moved {
                fs::rename_handle(
                    item.new.as_ref().ok_or("restore_stage_missing")?,
                    &item.new_path,
                )?;
                item.new_moved = false;
            }
            if item.old_moved {
                fs::rename_handle(
                    item.old.as_ref().ok_or("restore_original_missing")?,
                    &item.target,
                )?;
                item.old_moved = false;
            }
        }
        for item in &mut self.items {
            if let Some(file) = item.new.take() {
                fs::delete_handle(file)?;
            }
        }
        Ok(())
    }
    pub fn cleanup(mut self) -> Result<()> {
        for item in &mut self.items {
            if item.old_moved {
                if let Some(file) = item.old.take() {
                    fs::delete_handle(file)?;
                }
            }
        }
        Ok(())
    }
}
impl Drop for Prepared {
    fn drop(&mut self) {
        // Staging failures have not touched originals. Never silently roll back applied
        // writes: the persisted journal must retain authority after database failures.
        for item in &mut self.items {
            if !item.new_moved {
                if let Some(file) = item.new.take() {
                    let _ = fs::delete_handle(file);
                }
            }
        }
    }
}
/// Explicit restart recovery: restore originals only if observed files match the journal.
pub fn recover(journal: &Journal, roots: &[Root], data: &Path, completed: bool) -> Result<()> {
    let mut guards = vec![];
    for root in roots {
        guards.push(fs::root_guard(root, data)?);
    }
    let mut held = Vec::new();
    for (i, step) in journal.steps.iter().enumerate() {
        let (target, old, new) = journal.paths(i, roots)?;
        guards.push(fs::guard(target.parent().ok_or("restore_parent_missing")?)?);
        let mut old_file = if old.exists() {
            Some(fs::movable(&old, false)?)
        } else {
            None
        };
        if let Some(f) = &mut old_file {
            check(
                f,
                step.before.as_ref().ok_or("restore_unexpected_original")?,
            )?;
        }
        let mut new_file = if new.exists() {
            Some(fs::movable(&new, false)?)
        } else {
            None
        };
        if let Some(f) = &mut new_file {
            check(f, step.after.as_ref().ok_or("restore_unexpected_stage")?)?;
        }
        let mut target_file = if target.exists() {
            Some(fs::movable(&target, false)?)
        } else {
            None
        };
        let needs_undo = old_file.is_some() || step.before.is_none();
        if let Some(f) = &mut target_file {
            let expected = if completed || needs_undo {
                step.after.as_ref()
            } else {
                step.before.as_ref()
            };
            check(f, expected.ok_or("restore_external_conflict")?)?;
        }
        if !completed && step.before.is_some() && old_file.is_none() && target_file.is_none() {
            return Err("restore_original_missing".into());
        }
        held.push((target, old_file, new_file, target_file, needs_undo));
    }
    // All checks precede the first recovery mutation.
    for (target, old, new, current, needs_undo) in held.into_iter().rev() {
        if completed {
            if let Some(f) = old {
                fs::delete_handle(f)?;
            }
        } else if needs_undo {
            if let Some(f) = current {
                fs::delete_handle(f)?;
            }
            if let Some(f) = old {
                fs::rename_handle(&f, &target)?;
            }
        }
        if let Some(f) = new {
            fs::delete_handle(f)?;
        }
    }
    Ok(())
}
