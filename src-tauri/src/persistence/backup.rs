use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, SystemTimeError, UNIX_EPOCH},
};

use sqlx::SqlitePool;
use thiserror::Error;
use uuid::Uuid;

const BACKUP_PREFIX: &str = "migration-backup-v";
const BACKUP_SUFFIX: &str = ".sqlite3";
const RETAINED_BACKUPS: usize = 3;

#[derive(Debug, Error)]
pub enum BackupError {
    #[error("could not prepare the migration backup directory {path}: {source}")]
    PrepareDirectory {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("the system clock could not be used to name a migration backup: {0}")]
    Clock(#[from] SystemTimeError),
    #[error("the migration backup path cannot be represented safely for SQLite: {0}")]
    NonUnicodePath(PathBuf),
    #[error("could not create the pre-migration backup at {path}: {source}")]
    Create {
        path: PathBuf,
        #[source]
        source: sqlx::Error,
    },
    #[error("could not inspect migration backups in {path}: {source}")]
    ReadDirectory {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("could not inspect migration backup {path}: {source}")]
    Inspect {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("could not prune old migration backup {path}: {source}")]
    Prune {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

pub(super) async fn create(
    pool: &SqlitePool,
    directory: &Path,
    current_version: i64,
    target_version: i64,
) -> Result<PathBuf, BackupError> {
    fs::create_dir_all(directory).map_err(|source| BackupError::PrepareDirectory {
        path: directory.to_path_buf(),
        source,
    })?;

    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let filename = format!(
        "{BACKUP_PREFIX}{current_version}-to-v{target_version}-{timestamp}-{}.sqlite3",
        Uuid::new_v4()
    );
    let path = directory.join(filename);
    let path_text = path
        .to_str()
        .ok_or_else(|| BackupError::NonUnicodePath(path.clone()))?;

    sqlx::query("VACUUM INTO ?")
        .bind(path_text)
        .execute(pool)
        .await
        .map_err(|source| BackupError::Create {
            path: path.clone(),
            source,
        })?;

    Ok(path)
}

pub(super) fn prune(directory: &Path) -> Result<(), BackupError> {
    let entries = fs::read_dir(directory).map_err(|source| BackupError::ReadDirectory {
        path: directory.to_path_buf(),
        source,
    })?;
    let mut backups = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|source| BackupError::ReadDirectory {
            path: directory.to_path_buf(),
            source,
        })?;
        let path = entry.path();
        if !entry
            .file_type()
            .map_err(|source| BackupError::Inspect {
                path: path.clone(),
                source,
            })?
            .is_file()
            || !is_recognized(&path)
        {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .map_err(|source| BackupError::Inspect {
                path: path.clone(),
                source,
            })?;
        backups.push((modified, path));
    }

    backups.sort_by(|left, right| right.cmp(left));
    for (_, path) in backups.into_iter().skip(RETAINED_BACKUPS) {
        fs::remove_file(&path).map_err(|source| BackupError::Prune { path, source })?;
    }
    Ok(())
}

fn is_recognized(path: &Path) -> bool {
    let Some(filename) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let Some(body) = filename
        .strip_prefix(BACKUP_PREFIX)
        .and_then(|name| name.strip_suffix(BACKUP_SUFFIX))
    else {
        return false;
    };
    let Some((from, remainder)) = body.split_once("-to-v") else {
        return false;
    };
    let Some((to, remainder)) = remainder.split_once('-') else {
        return false;
    };
    let Some((timestamp, id)) = remainder.split_once('-') else {
        return false;
    };

    from.parse::<i64>().is_ok()
        && to.parse::<i64>().is_ok()
        && timestamp.parse::<u128>().is_ok()
        && Uuid::parse_str(id).is_ok()
}

#[cfg(test)]
mod tests {
    use std::{fs, thread, time::Duration};

    use tempfile::TempDir;

    use super::*;

    #[test]
    fn pruning_retains_only_three_recognized_backups() {
        let temporary = TempDir::new().unwrap();
        for sequence in 0..5 {
            let path = temporary.path().join(format!(
                "migration-backup-v0-to-v1-{sequence}-{}.sqlite3",
                Uuid::new_v4()
            ));
            fs::write(path, sequence.to_string()).unwrap();
            thread::sleep(Duration::from_millis(10));
        }
        let unrelated = temporary.path().join("notes.txt");
        let recovery = temporary.path().join("recovery-copy.sqlite3");
        fs::write(&unrelated, "keep").unwrap();
        fs::write(&recovery, "keep").unwrap();

        prune(temporary.path()).unwrap();

        let recognized = fs::read_dir(temporary.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| is_recognized(&entry.path()))
            .count();
        assert_eq!(recognized, RETAINED_BACKUPS);
        assert!(unrelated.exists());
        assert!(recovery.exists());
    }
}
