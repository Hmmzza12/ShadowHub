use std::collections::BTreeSet;

use sqlx::{migrate::Migrator, SqlitePool};

use super::DatabaseError;

pub(super) static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

/// The newest migration this build carries: the highest schema a library snapshot may come from.
pub fn latest_version() -> i64 {
    MIGRATOR
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap_or(0)
}

#[derive(Debug)]
pub(super) struct MigrationState {
    pub current_version: i64,
    pub target_version: i64,
    pub has_pending: bool,
}

pub(super) async fn inspect(pool: &SqlitePool) -> Result<MigrationState, DatabaseError> {
    let target_version = MIGRATOR
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap_or(0);

    let ledger_exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await?
        > 0;

    let applied = if ledger_exists {
        sqlx::query_scalar::<_, i64>(
            "SELECT version FROM _sqlx_migrations WHERE success = TRUE ORDER BY version",
        )
        .fetch_all(pool)
        .await?
    } else {
        Vec::new()
    };

    if let Some(version) = applied
        .iter()
        .copied()
        .find(|version| !MIGRATOR.version_exists(*version))
    {
        return Err(DatabaseError::UnsupportedSchema {
            found: version,
            supported: target_version,
        });
    }

    let applied: BTreeSet<_> = applied.into_iter().collect();
    let has_pending = MIGRATOR
        .iter()
        .any(|migration| !applied.contains(&migration.version));
    let current_version = applied.iter().next_back().copied().unwrap_or(0);

    Ok(MigrationState {
        current_version,
        target_version,
        has_pending,
    })
}

pub(super) async fn run(pool: &SqlitePool) -> Result<(), DatabaseError> {
    MIGRATOR.run(pool).await?;
    Ok(())
}
