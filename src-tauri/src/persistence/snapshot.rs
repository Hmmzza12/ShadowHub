use std::time::{SystemTime, SystemTimeError, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use thiserror::Error;

use super::Database;

pub const SNAPSHOT_FORMAT: &str = "shadow-hub-library";
pub const SNAPSHOT_FORMAT_VERSION: u32 = 1;

#[derive(Clone)]
pub struct SnapshotStore {
    pool: SqlitePool,
}

impl SnapshotStore {
    pub fn new(database: &Database) -> Self {
        Self {
            pool: database.pool().clone(),
        }
    }

    pub async fn export(&self) -> Result<LibrarySnapshot, SnapshotPersistenceError> {
        let mut transaction = self.pool.begin().await?;
        let (dataset_id, library_revision, created_at, updated_at) =
            sqlx::query_as::<_, (String, i64, i64, i64)>(
                "SELECT dataset_id, library_revision, created_at, updated_at \
                 FROM library_meta WHERE singleton = 1",
            )
            .fetch_one(&mut *transaction)
            .await?;
        let schema_version = sqlx::query_scalar::<_, i64>(
            "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = TRUE",
        )
        .fetch_one(&mut *transaction)
        .await?;

        let sources = sqlx::query_as::<_, SourceInstanceSnapshot>(
            "SELECT id, source_type_id, display_name, enabled, created_at, updated_at \
             FROM source_instances ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let games = sqlx::query_as::<_, GameSnapshot>(
            "SELECT id, title, title_sort, created_at, updated_at FROM games ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let game_sources = sqlx::query_as::<_, GameSourceSnapshot>(
            "SELECT id, game_id, source_instance_id, external_id, ownership_status, \
                    first_seen_at, last_seen_at \
             FROM game_sources ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let installations = sqlx::query_as::<_, InstallationSnapshot>(
            "SELECT id, game_source_id, location_key, state, install_path, \
                    discovered_at, updated_at \
             FROM installations ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let field_provenance = sqlx::query_as::<_, FieldProvenanceSnapshot>(
            "SELECT game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at \
             FROM field_provenance ORDER BY game_id, field_name",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let play_sessions = sqlx::query_as::<_, PlaySessionSnapshot>(
            "SELECT id, game_id, started_at, ended_at, created_at \
             FROM play_sessions ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        transaction.commit().await?;

        Ok(LibrarySnapshot {
            format: SNAPSHOT_FORMAT.to_owned(),
            format_version: SNAPSHOT_FORMAT_VERSION,
            exported_at: unix_milliseconds()?,
            dataset: DatasetSnapshot {
                id: dataset_id,
                schema_version,
                library_revision,
                created_at,
                updated_at,
            },
            sources,
            games,
            game_sources,
            installations,
            field_provenance,
            play_sessions,
        })
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LibrarySnapshot {
    pub format: String,
    pub format_version: u32,
    pub exported_at: i64,
    pub dataset: DatasetSnapshot,
    pub sources: Vec<SourceInstanceSnapshot>,
    pub games: Vec<GameSnapshot>,
    pub game_sources: Vec<GameSourceSnapshot>,
    pub installations: Vec<InstallationSnapshot>,
    pub field_provenance: Vec<FieldProvenanceSnapshot>,
    pub play_sessions: Vec<PlaySessionSnapshot>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatasetSnapshot {
    pub id: String,
    pub schema_version: i64,
    pub library_revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceInstanceSnapshot {
    pub id: String,
    pub source_type_id: String,
    pub display_name: String,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameSnapshot {
    pub id: String,
    pub title: String,
    pub title_sort: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameSourceSnapshot {
    pub id: String,
    pub game_id: String,
    pub source_instance_id: String,
    pub external_id: String,
    pub ownership_status: String,
    pub first_seen_at: i64,
    pub last_seen_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallationSnapshot {
    pub id: String,
    pub game_source_id: String,
    pub location_key: String,
    pub state: String,
    pub install_path: Option<String>,
    pub discovered_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FieldProvenanceSnapshot {
    pub game_id: String,
    pub field_name: String,
    pub provenance_kind: String,
    pub game_source_id: Option<String>,
    pub provider_id: Option<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaySessionSnapshot {
    pub id: String,
    pub game_id: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub created_at: i64,
}

fn unix_milliseconds() -> Result<i64, SnapshotPersistenceError> {
    let value = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    i64::try_from(value).map_err(|_| SnapshotPersistenceError::TimestampOverflow)
}

#[derive(Debug, Error)]
pub enum SnapshotPersistenceError {
    #[error("the library snapshot database read failed: {0}")]
    Database(#[from] sqlx::Error),
    #[error("the system clock is before the Unix epoch: {0}")]
    Clock(#[from] SystemTimeError),
    #[error("the current timestamp cannot be represented as signed milliseconds")]
    TimestampOverflow,
}
