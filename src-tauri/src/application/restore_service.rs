use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, SystemTimeError, UNIX_EPOCH},
};

use serde::Serialize;
use sqlx::SqlitePool;
use thiserror::Error;
use uuid::Uuid;

use crate::{
    infrastructure::{
        recovery::{self, PendingRestore, RecoveryError},
        storage::StoragePaths,
    },
    persistence::{
        Database, DatabaseError, LibrarySnapshot, SnapshotPersistenceError, SnapshotStore,
    },
};

use super::{
    scan_coordinator::{ScanCoordinator, ScanCoordinatorError},
    snapshot_service::{parse_and_validate, SnapshotError},
};

const SCAN_QUIESCE_TIMEOUT: Duration = Duration::from_secs(5);
const SCAN_QUIESCE_POLL: Duration = Duration::from_millis(25);

#[derive(Clone)]
pub struct LibraryRestoreService {
    database: Database,
    paths: StoragePaths,
    scans: ScanCoordinator,
}

impl LibraryRestoreService {
    pub fn new(database: &Database, paths: StoragePaths, scans: ScanCoordinator) -> Self {
        Self {
            database: database.clone(),
            paths,
            scans,
        }
    }

    pub async fn schedule_restore(
        &self,
        json: &str,
        confirmed: bool,
    ) -> Result<RestoreSchedule, RestoreError> {
        if !confirmed {
            return Err(RestoreError::ConfirmationRequired);
        }
        if recovery::pending_exists(&self.paths)? {
            return Err(RestoreError::Recovery(RecoveryError::PendingAlreadyExists));
        }
        let mut snapshot = parse_and_validate(json)?;
        let pause = self.scans.pause_new_scans().await?;
        self.cancel_and_wait_for_scans().await?;
        let adjusted_installations = revalidate_installations(&mut snapshot);

        let recovery_directory = recovery::recovery_directory(&self.paths);
        fs::create_dir_all(&recovery_directory).map_err(|source| RestoreError::Io {
            operation: "prepare recovery storage",
            path: recovery_directory.clone(),
            source,
        })?;
        let identity = Uuid::new_v4();
        let timestamp = unix_milliseconds()?;
        let staging = recovery_directory.join(format!("staging-{identity}"));
        fs::create_dir(&staging).map_err(|source| RestoreError::Io {
            operation: "create replacement staging directory",
            path: staging.clone(),
            source,
        })?;
        let staging_paths = StoragePaths {
            root: staging.clone(),
            database: staging.join("replacement.sqlite3"),
            logs: staging.join("logs"),
            backups: staging.join("migration-backups"),
            temp: staging.join("temp"),
            webview: staging.join("webview"),
        };

        let replacement_database = Database::initialize(&staging_paths).await?;
        let replacement_store = SnapshotStore::new(&replacement_database);
        replacement_store.replace_with(&snapshot).await?;
        let verified = replacement_store.export().await?;
        if !same_library_payload(&snapshot, &verified) {
            replacement_database.pool().close().await;
            return Err(RestoreError::VerificationFailed);
        }
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(replacement_database.pool())
            .await?;
        replacement_database.pool().close().await;

        let replacement_file = format!("pending-replacement-{identity}.sqlite3");
        let replacement_path = recovery_directory.join(&replacement_file);
        fs::rename(&staging_paths.database, &replacement_path).map_err(|source| {
            RestoreError::Io {
                operation: "retain verified replacement database",
                path: replacement_path.clone(),
                source,
            }
        })?;

        let backup_file = format!("recovery-backup-{timestamp}-{identity}.sqlite3");
        let backup_path = recovery_directory.join(&backup_file);
        create_recovery_backup(self.database.pool(), &backup_path).await?;
        let superseded_file = format!("superseded-{timestamp}-{identity}.sqlite3");
        let pending = PendingRestore::new(
            replacement_file,
            backup_file,
            superseded_file,
            snapshot.dataset.id.clone(),
        );
        recovery::write_pending(&self.paths, &pending)?;
        // No new changes may be acknowledged into the dataset scheduled for replacement.
        pause.until_restart();

        tracing::info!(
            event = "library_restore_scheduled",
            dataset_id = %snapshot.dataset.id,
            adjusted_installations,
            "a verified library restore will be applied at the next startup"
        );
        Ok(RestoreSchedule {
            restart_required: true,
            recovery_backup_created: true,
            adjusted_installations,
        })
    }

    async fn cancel_and_wait_for_scans(&self) -> Result<(), RestoreError> {
        for scan in self.scans.active_scans().await? {
            self.scans.cancel_scan(&scan.run_id).await?;
        }
        let deadline = tokio::time::Instant::now() + SCAN_QUIESCE_TIMEOUT;
        loop {
            if self.scans.active_scans().await?.is_empty() {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(RestoreError::ScansStillActive);
            }
            tokio::time::sleep(SCAN_QUIESCE_POLL).await;
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSchedule {
    pub restart_required: bool,
    pub recovery_backup_created: bool,
    pub adjusted_installations: usize,
}

fn revalidate_installations(snapshot: &mut LibrarySnapshot) -> usize {
    let mut adjusted = 0;
    for installation in &mut snapshot.installations {
        let valid = installation
            .install_path
            .as_deref()
            .map(Path::new)
            .is_some_and(|path| path.is_absolute() && path.try_exists().unwrap_or(false));
        if installation.state == "installed" && !valid {
            installation.state = "unknown".to_owned();
            installation.install_path = None;
            adjusted += 1;
        } else if installation.install_path.is_some() && !valid {
            installation.install_path = None;
            adjusted += 1;
        }
    }
    adjusted
}

fn same_library_payload(expected: &LibrarySnapshot, actual: &LibrarySnapshot) -> bool {
    // JSON carries history, not permission to write external roots or backup bytes.
    let mut saves = expected.saves.clone();
    for profile in &mut saves.profiles {
        profile.active = false;
    }
    for snapshot in &mut saves.snapshots {
        if snapshot.state != "pruned" {
            snapshot.state = "missing".into();
        }
    }
    for job in &mut saves.jobs {
        if matches!(job.state.as_str(), "prepared" | "applying") {
            job.state = "needs_recovery".into();
        }
    }
    expected.dataset.id == actual.dataset.id
        && expected.dataset.library_revision == actual.dataset.library_revision
        && expected.dataset.created_at == actual.dataset.created_at
        && expected.dataset.updated_at == actual.dataset.updated_at
        && expected.sources == actual.sources
        && expected.games == actual.games
        && expected.game_sources == actual.game_sources
        && expected.installations == actual.installations
        && expected.field_provenance == actual.field_provenance
        && expected.play_sessions == actual.play_sessions
        && expected.identifiers == actual.identifiers
        && expected.decisions == actual.decisions
        && expected.preserved_fields == actual.preserved_fields
        && expected.scan_paths == actual.scan_paths
        && expected.preferred_sources == actual.preferred_sources
        && expected.tracking == actual.tracking
        && expected.reported_playtime == actual.reported_playtime
        && expected.corrections == actual.corrections
        && expected.metadata == actual.metadata
        && expected.emulation == actual.emulation
        && saves == actual.saves
}

async fn create_recovery_backup(pool: &SqlitePool, path: &Path) -> Result<(), RestoreError> {
    let path_text = path
        .to_str()
        .ok_or_else(|| RestoreError::NonUnicodePath(path.to_path_buf()))?;
    sqlx::query("VACUUM INTO ?")
        .bind(path_text)
        .execute(pool)
        .await
        .map_err(|source| RestoreError::Backup {
            path: path.to_path_buf(),
            source,
        })?;
    Ok(())
}

fn unix_milliseconds() -> Result<u128, RestoreError> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())
}

#[derive(Debug, Error)]
pub enum RestoreError {
    #[error("explicit confirmation is required before scheduling a restore")]
    ConfirmationRequired,
    #[error("active scans did not stop safely before the restore timeout")]
    ScansStillActive,
    #[error("the separately built replacement database did not verify")]
    VerificationFailed,
    #[error("a recovery path is not Unicode: {0}")]
    NonUnicodePath(PathBuf),
    #[error("could not create recovery backup {path}: {source}")]
    Backup {
        path: PathBuf,
        #[source]
        source: sqlx::Error,
    },
    #[error("could not {operation} at {path}: {source}")]
    Io {
        operation: &'static str,
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error(transparent)]
    Clock(#[from] SystemTimeError),
    #[error(transparent)]
    Snapshot(#[from] SnapshotError),
    #[error(transparent)]
    SnapshotPersistence(#[from] SnapshotPersistenceError),
    #[error(transparent)]
    Database(#[from] DatabaseError),
    #[error(transparent)]
    ScanCoordinator(#[from] ScanCoordinatorError),
    #[error(transparent)]
    Recovery(#[from] RecoveryError),
    #[error(transparent)]
    Sql(#[from] sqlx::Error),
}
