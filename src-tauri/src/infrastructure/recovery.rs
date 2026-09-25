use std::{
    ffi::OsString,
    fs, io,
    path::{Component, Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::storage::StoragePaths;

const MARKER_FILE: &str = "pending-restore.json";
const MARKER_TEMP_FILE: &str = "pending-restore.json.tmp";
const MARKER_FORMAT_VERSION: u32 = 1;
const MAX_MARKER_BYTES: u64 = 64 * 1024;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PendingRestore {
    format_version: u32,
    replacement_file: String,
    backup_file: String,
    superseded_file: String,
    dataset_id: String,
}

impl PendingRestore {
    pub(crate) fn new(
        replacement_file: String,
        backup_file: String,
        superseded_file: String,
        dataset_id: String,
    ) -> Self {
        Self {
            format_version: MARKER_FORMAT_VERSION,
            replacement_file,
            backup_file,
            superseded_file,
            dataset_id,
        }
    }
}

pub(crate) fn write_pending(
    paths: &StoragePaths,
    pending: &PendingRestore,
) -> Result<(), RecoveryError> {
    let recovery = recovery_directory(paths);
    fs::create_dir_all(&recovery).map_err(|source| RecoveryError::Io {
        operation: "prepare recovery directory",
        path: recovery.clone(),
        source,
    })?;
    validate_pending(&recovery, pending)?;
    let marker = paths.root.join(MARKER_FILE);
    if marker.exists() {
        return Err(RecoveryError::PendingAlreadyExists);
    }
    let temporary = paths.root.join(MARKER_TEMP_FILE);
    let bytes = serde_json::to_vec(pending)?;
    fs::write(&temporary, bytes).map_err(|source| RecoveryError::Io {
        operation: "write pending restore marker",
        path: temporary.clone(),
        source,
    })?;
    fs::rename(&temporary, &marker).map_err(|source| RecoveryError::Io {
        operation: "publish pending restore marker",
        path: marker,
        source,
    })?;
    Ok(())
}

pub(crate) fn pending_exists(paths: &StoragePaths) -> Result<bool, RecoveryError> {
    paths
        .root
        .join(MARKER_FILE)
        .try_exists()
        .map_err(|source| RecoveryError::Io {
            operation: "inspect pending restore marker",
            path: paths.root.join(MARKER_FILE),
            source,
        })
}

pub fn apply_pending(paths: &StoragePaths) -> Result<Option<AppliedRestore>, RecoveryError> {
    let marker_path = paths.root.join(MARKER_FILE);
    let metadata = match fs::metadata(&marker_path) {
        Ok(metadata) => metadata,
        Err(source) if source.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(RecoveryError::Io {
                operation: "inspect pending restore marker",
                path: marker_path,
                source,
            });
        }
    };
    if metadata.len() > MAX_MARKER_BYTES {
        return Err(RecoveryError::InvalidMarker);
    }
    let bytes = fs::read(&marker_path).map_err(|source| RecoveryError::Io {
        operation: "read pending restore marker",
        path: marker_path.clone(),
        source,
    })?;
    let pending: PendingRestore = serde_json::from_slice(&bytes)?;
    let recovery = recovery_directory(paths);
    validate_pending(&recovery, &pending)?;
    let replacement = recovery.join(&pending.replacement_file);
    let backup = recovery.join(&pending.backup_file);
    let superseded = recovery.join(&pending.superseded_file);
    if !backup.is_file() {
        return Err(RecoveryError::MissingRecoveryBackup(backup));
    }

    if replacement.is_file() {
        if paths.database.exists() {
            if superseded.exists() {
                return Err(RecoveryError::AmbiguousState);
            }
            move_database(&paths.database, &superseded)?;
        } else if !superseded.is_file() {
            return Err(RecoveryError::MissingActiveDatabase);
        }
        if let Err(source) = fs::rename(&replacement, &paths.database) {
            move_database(&superseded, &paths.database)?;
            return Err(RecoveryError::Io {
                operation: "activate replacement database",
                path: paths.database.clone(),
                source,
            });
        }
    } else if !paths.database.is_file() || !superseded.is_file() {
        return Err(RecoveryError::AmbiguousState);
    }

    Ok(Some(AppliedRestore {
        marker_path,
        active: paths.database.clone(),
        replacement,
        superseded,
        dataset_id: pending.dataset_id,
    }))
}

pub struct AppliedRestore {
    marker_path: PathBuf,
    active: PathBuf,
    replacement: PathBuf,
    superseded: PathBuf,
    dataset_id: String,
}

impl AppliedRestore {
    pub fn expected_dataset_id(&self) -> &str {
        &self.dataset_id
    }

    pub fn commit(self) -> Result<(), RecoveryError> {
        fs::remove_file(&self.marker_path).map_err(|source| RecoveryError::Io {
            operation: "finalize pending restore",
            path: self.marker_path,
            source,
        })
    }

    pub fn rollback(self) -> Result<(), RecoveryError> {
        if self.active.exists() {
            move_database(&self.active, &self.replacement)?;
        }
        move_database(&self.superseded, &self.active)
    }
}

pub(crate) fn recovery_directory(paths: &StoragePaths) -> PathBuf {
    paths.root.join("recovery")
}

fn validate_pending(recovery: &Path, pending: &PendingRestore) -> Result<(), RecoveryError> {
    if pending.format_version != MARKER_FORMAT_VERSION || pending.dataset_id.trim().is_empty() {
        return Err(RecoveryError::InvalidMarker);
    }
    for filename in [
        &pending.replacement_file,
        &pending.backup_file,
        &pending.superseded_file,
    ] {
        if filename.is_empty()
            || Path::new(filename).components().count() != 1
            || !matches!(
                Path::new(filename).components().next(),
                Some(Component::Normal(_))
            )
            || !recovery.join(filename).starts_with(recovery)
        {
            return Err(RecoveryError::InvalidMarker);
        }
    }
    Ok(())
}

fn move_database(from: &Path, to: &Path) -> Result<(), RecoveryError> {
    fs::rename(from, to).map_err(|source| RecoveryError::Io {
        operation: "move recovery database",
        path: from.to_path_buf(),
        source,
    })?;
    for suffix in ["-wal", "-shm"] {
        let from_sidecar = sidecar(from, suffix);
        if from_sidecar.exists() {
            let to_sidecar = sidecar(to, suffix);
            fs::rename(&from_sidecar, &to_sidecar).map_err(|source| RecoveryError::Io {
                operation: "move recovery database sidecar",
                path: from_sidecar,
                source,
            })?;
        }
    }
    Ok(())
}

fn sidecar(database: &Path, suffix: &str) -> PathBuf {
    let mut value = OsString::from(database.as_os_str());
    value.push(suffix);
    PathBuf::from(value)
}

#[derive(Debug, Error)]
pub enum RecoveryError {
    #[error("a restore is already pending")]
    PendingAlreadyExists,
    #[error("the pending restore marker is invalid")]
    InvalidMarker,
    #[error("the pending restore marker could not be decoded: {0}")]
    MarkerJson(#[from] serde_json::Error),
    #[error("the recovery backup is missing: {0}")]
    MissingRecoveryBackup(PathBuf),
    #[error("the active database is missing during recovery")]
    MissingActiveDatabase,
    #[error("the restore files are in an ambiguous state")]
    AmbiguousState,
    #[error("could not {operation} at {path}: {source}")]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    fn fixture() -> (TempDir, StoragePaths) {
        let temporary = TempDir::new().unwrap();
        let root = temporary.path().to_path_buf();
        let paths = StoragePaths {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root,
        };
        fs::create_dir_all(recovery_directory(&paths)).unwrap();
        (temporary, paths)
    }

    fn pending() -> PendingRestore {
        PendingRestore::new(
            "replacement.sqlite3".into(),
            "backup.sqlite3".into(),
            "superseded.sqlite3".into(),
            "dataset-restored".into(),
        )
    }

    #[test]
    fn apply_preserves_corrupt_active_data_and_can_roll_back() {
        let (_temporary, paths) = fixture();
        let recovery = recovery_directory(&paths);
        fs::write(&paths.database, b"corrupt active bytes").unwrap();
        fs::write(
            recovery.join("replacement.sqlite3"),
            b"verified replacement",
        )
        .unwrap();
        fs::write(recovery.join("backup.sqlite3"), b"recovery backup").unwrap();
        write_pending(&paths, &pending()).unwrap();

        let applied = apply_pending(&paths).unwrap().unwrap();
        assert_eq!(fs::read(&paths.database).unwrap(), b"verified replacement");
        assert_eq!(
            fs::read(recovery.join("superseded.sqlite3")).unwrap(),
            b"corrupt active bytes"
        );
        applied.rollback().unwrap();
        assert_eq!(fs::read(&paths.database).unwrap(), b"corrupt active bytes");
        assert_eq!(
            fs::read(recovery.join("replacement.sqlite3")).unwrap(),
            b"verified replacement"
        );
    }

    #[test]
    fn apply_resumes_after_interruption_between_the_two_renames() {
        let (_temporary, paths) = fixture();
        let recovery = recovery_directory(&paths);
        fs::write(recovery.join("superseded.sqlite3"), b"original").unwrap();
        fs::write(recovery.join("replacement.sqlite3"), b"replacement").unwrap();
        fs::write(recovery.join("backup.sqlite3"), b"backup").unwrap();
        write_pending(&paths, &pending()).unwrap();

        let applied = apply_pending(&paths).unwrap().unwrap();
        assert_eq!(fs::read(&paths.database).unwrap(), b"replacement");
        applied.commit().unwrap();
        assert!(!paths.root.join(MARKER_FILE).exists());
    }

    #[test]
    fn apply_recognizes_an_interruption_after_replacement_activation() {
        let (_temporary, paths) = fixture();
        let recovery = recovery_directory(&paths);
        fs::write(&paths.database, b"replacement").unwrap();
        fs::write(recovery.join("superseded.sqlite3"), b"original").unwrap();
        fs::write(recovery.join("backup.sqlite3"), b"backup").unwrap();
        write_pending(&paths, &pending()).unwrap();

        let applied = apply_pending(&paths).unwrap().unwrap();
        assert_eq!(applied.expected_dataset_id(), "dataset-restored");
        applied.commit().unwrap();
        assert_eq!(fs::read(&paths.database).unwrap(), b"replacement");
    }

    #[test]
    fn marker_rejects_paths_outside_the_recovery_directory() {
        let (_temporary, paths) = fixture();
        let invalid = PendingRestore::new(
            "../replacement.sqlite3".into(),
            "backup.sqlite3".into(),
            "superseded.sqlite3".into(),
            "dataset".into(),
        );
        assert!(matches!(
            write_pending(&paths, &invalid),
            Err(RecoveryError::InvalidMarker)
        ));
    }
}
