use std::{
    io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, SystemTimeError, UNIX_EPOCH},
};

use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};
use thiserror::Error;
use uuid::Uuid;

use crate::infrastructure::storage::StoragePaths;

use super::{backup, migrations};

const MAX_CONNECTIONS: u32 = 4;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone)]
pub struct Database {
    pool: SqlitePool,
}

impl Database {
    pub async fn initialize(paths: &StoragePaths) -> Result<Self, DatabaseError> {
        let database_existed =
            paths
                .database
                .try_exists()
                .map_err(|source| DatabaseError::InspectPath {
                    path: paths.database.clone(),
                    source,
                })?;
        let options = connection_options(&paths.database);
        let pool = SqlitePoolOptions::new()
            .max_connections(MAX_CONNECTIONS)
            .connect_with(options)
            .await
            .map_err(|source| DatabaseError::Open {
                path: paths.database.clone(),
                source,
            })?;

        if let Err(error) = prepare(&pool, paths, database_existed).await {
            pool.close().await;
            return Err(error);
        }

        Ok(Self { pool })
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn dataset_id(&self) -> Result<String, DatabaseError> {
        sqlx::query_scalar("SELECT dataset_id FROM library_meta WHERE singleton = 1")
            .fetch_one(&self.pool)
            .await
            .map_err(Into::into)
    }

    pub const fn max_connections() -> u32 {
        MAX_CONNECTIONS
    }
}

async fn prepare(
    pool: &SqlitePool,
    paths: &StoragePaths,
    database_existed: bool,
) -> Result<(), DatabaseError> {
    let state = migrations::inspect(pool).await?;
    let has_user_schema = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM sqlite_schema \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await?
        > 0;

    let backup = if database_existed && has_user_schema && state.has_pending {
        Some(
            backup::create(
                pool,
                &paths.backups,
                state.current_version,
                state.target_version,
            )
            .await?,
        )
    } else {
        None
    };

    migrations::run(pool).await?;
    initialize_library_identity(pool).await?;

    if backup.is_some() {
        backup::prune(&paths.backups)?;
    }

    Ok(())
}

fn connection_options(path: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Full)
        .busy_timeout(BUSY_TIMEOUT)
}

async fn initialize_library_identity(pool: &SqlitePool) -> Result<(), DatabaseError> {
    let now = unix_milliseconds()?;
    sqlx::query(
        "INSERT INTO library_meta \
         (singleton, dataset_id, library_revision, created_at, updated_at) \
         VALUES (1, ?, 0, ?, ?) \
         ON CONFLICT(singleton) DO NOTHING",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(now)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(())
}

fn unix_milliseconds() -> Result<i64, DatabaseError> {
    let value = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    i64::try_from(value).map_err(|_| DatabaseError::TimestampOverflow)
}

#[derive(Debug, Error)]
pub enum DatabaseError {
    #[error("could not inspect the SQLite database path {path}: {source}")]
    InspectPath {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("could not open the SQLite database at {path}: {source}")]
    Open {
        path: PathBuf,
        #[source]
        source: sqlx::Error,
    },
    #[error(
        "the database schema version {found} is newer than or unsupported by this build (maximum {supported})"
    )]
    UnsupportedSchema { found: i64, supported: i64 },
    #[error("database migration failed: {0}")]
    Migration(#[from] sqlx::migrate::MigrateError),
    #[error(transparent)]
    Backup(#[from] backup::BackupError),
    #[error("a database operation failed: {0}")]
    Query(#[from] sqlx::Error),
    #[error("the system clock is before the Unix epoch: {0}")]
    Clock(#[from] SystemTimeError),
    #[error("the current timestamp cannot be represented as signed milliseconds")]
    TimestampOverflow,
}
