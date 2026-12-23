use std::{fs, path::Path, time::Duration};

use shadow_hub_lib::{
    infrastructure::storage::StoragePaths,
    persistence::{latest_schema_version, Database, DatabaseError},
};
use sqlx::{raw_sql, sqlite::SqliteConnectOptions, Executor, SqlitePool};
use tempfile::TempDir;
use uuid::Uuid;

fn storage_paths(root: &Path) -> StoragePaths {
    let root = root.to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    fs::create_dir_all(&paths.root).unwrap();
    fs::create_dir_all(&paths.backups).unwrap();
    paths
}

async fn raw_pool(path: &Path) -> SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true);
    SqlitePool::connect_with(options).await.unwrap()
}

async fn close(database: Database) {
    database.pool().close().await;
}

fn backup_files(directory: &Path) -> Vec<std::path::PathBuf> {
    fs::read_dir(directory)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.starts_with("migration-backup-v") && name.ends_with(".sqlite3")
                })
        })
        .collect()
}

async fn seed_game(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
         VALUES ('game-1', 'Game One', 'game one', 100, 100)",
    )
    .execute(pool)
    .await
    .unwrap();
}

async fn seed_source(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO source_instances \
         (id, source_type_id, display_name, enabled, created_at, updated_at) \
         VALUES ('source-1', 'fake', 'Fake source', 1, 100, 100)",
    )
    .execute(pool)
    .await
    .unwrap();
}

async fn seed_game_source(pool: &SqlitePool) {
    seed_game(pool).await;
    seed_source(pool).await;
    sqlx::query(
        "INSERT INTO game_sources \
         (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
         VALUES ('game-source-1', 'game-1', 'source-1', 'external-1', 'owned', 100, 100)",
    )
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn fresh_database_applies_migration_and_records_identity() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());

    let database = Database::initialize(&paths).await.unwrap();
    let tables = sqlx::query_scalar::<_, String>(
        "SELECT name FROM sqlite_schema \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' \
         ORDER BY name",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        tables,
        vec![
            "_sqlx_migrations",
            "achievement_custom_definitions",
            "achievement_definitions",
            "achievement_file_folders",
            "achievement_file_settings",
            "achievement_game_summary",
            "achievement_item_extras",
            "achievement_manual_unlocks",
            "achievement_observations",
            "achievement_provider_preferences",
            "achievement_providers",
            "achievement_rarity_cache",
            "achievement_settings",
            "achievement_sync_state",
            "achievement_unlock_notices",
            "achievement_user_corrections",
            "art_match_skips",
            "art_matches",
            "artwork_assets",
            "artwork_attempts",
            "artwork_credits",
            "artwork_preferences",
            "artwork_variants",
            "association_decisions",
            "catalogue_identifiers",
            "cloud_account",
            "cloud_bindings",
            "cloud_imports",
            "cloud_jobs",
            "collection_entries",
            "couch_settings",
            "emulator_profiles",
            "extension_settings",
            "field_provenance",
            "folder_executables",
            "game_info_cache",
            "game_launch_settings",
            "game_overview_cache",
            "game_progress",
            "game_sources",
            "game_sync_keys",
            "games",
            "installation_checks",
            "installations",
            "launch_prefs",
            "library_meta",
            "library_sync_games",
            "library_sync_state",
            "local_achievement_rules",
            "local_bindings",
            "local_evaluation_state",
            "local_pack_versions",
            "local_packs",
            "local_unlock_audit",
            "maintenance_done",
            "manual_games",
            "merge_preserved_fields",
            "metadata_audit",
            "metadata_observations",
            "metadata_refresh",
            "metadata_values",
            "play_sessions",
            "playtime_corrections",
            "preferred_game_sources",
            "presentation_settings",
            "profile_showcase",
            "progress_settings",
            "provider_key_checks",
            "provider_matches",
            "removed_games",
            "reported_playtime",
            "retro_achievements_account",
            "retro_achievements_game_lists",
            "retro_achievements_hashes",
            "retro_achievements_matches",
            "rom_files",
            "rom_groups",
            "rom_launch_preferences",
            "rom_sources",
            "rpcs3_settings",
            "rpcs3_trophy_matches",
            "save_profiles",
            "save_restore_batch_items",
            "save_restore_batches",
            "save_restore_jobs",
            "save_roots",
            "save_settings",
            "save_size_skips",
            "save_snapshot_files",
            "save_snapshots",
            "save_suggestions_later",
            "scan_runs",
            "session_tracking",
            "source_identifiers",
            "source_instances",
            "source_scan_paths",
            "steam_app_catalog",
            "steam_store_cache",
            "store_match_states",
            "ui_preferences",
            "user_collection_members",
            "user_collections",
            "user_profile",
            "version_notice",
            "wishlist_entries",
            "wishlist_meta",
        ]
    );

    let (version, success, checksum_size) = sqlx::query_as::<_, (i64, bool, i64)>(
        "SELECT version, success, length(checksum) FROM _sqlx_migrations \
         ORDER BY version DESC LIMIT 1",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(version, latest_schema_version());
    assert!(success);
    assert!(checksum_size > 0);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT version FROM schema_version")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        latest_schema_version()
    );

    let (dataset_id, revision) = sqlx::query_as::<_, (String, i64)>(
        "SELECT dataset_id, library_revision FROM library_meta WHERE singleton = 1",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    Uuid::parse_str(&dataset_id).unwrap();
    assert_eq!(revision, 0);
    assert!(backup_files(&paths.backups).is_empty());
}

#[tokio::test(flavor = "current_thread")]
async fn reopening_preserves_data_and_dataset_identity() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let first = Database::initialize(&paths).await.unwrap();
    seed_game(first.pool()).await;
    let identity = sqlx::query_scalar::<_, String>("SELECT dataset_id FROM library_meta")
        .fetch_one(first.pool())
        .await
        .unwrap();
    close(first).await;

    let second = Database::initialize(&paths).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games WHERE id = 'game-1'")
            .fetch_one(second.pool())
            .await
            .unwrap(),
        "Game One"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT dataset_id FROM library_meta")
            .fetch_one(second.pool())
            .await
            .unwrap(),
        identity
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM _sqlx_migrations")
            .fetch_one(second.pool())
            .await
            .unwrap(),
        latest_schema_version()
    );
    assert!(backup_files(&paths.backups).is_empty());
}

#[tokio::test(flavor = "current_thread")]
async fn every_connection_uses_required_sqlite_pragmas() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    let mut connections = Vec::new();

    for _ in 0..Database::max_connections() {
        let mut connection = database.pool().acquire().await.unwrap();
        let foreign_keys = sqlx::query_scalar::<_, i64>("PRAGMA foreign_keys")
            .fetch_one(&mut *connection)
            .await
            .unwrap();
        let journal_mode = sqlx::query_scalar::<_, String>("PRAGMA journal_mode")
            .fetch_one(&mut *connection)
            .await
            .unwrap();
        let synchronous = sqlx::query_scalar::<_, i64>("PRAGMA synchronous")
            .fetch_one(&mut *connection)
            .await
            .unwrap();
        let busy_timeout = sqlx::query_scalar::<_, i64>("PRAGMA busy_timeout")
            .fetch_one(&mut *connection)
            .await
            .unwrap();
        assert_eq!(foreign_keys, 1);
        assert_eq!(journal_mode, "wal");
        assert_eq!(synchronous, 2);
        assert_eq!(busy_timeout, 5_000);
        connections.push(connection);
    }
    assert_eq!(connections.len(), 4);
}

#[tokio::test(flavor = "current_thread")]
async fn schema_constraints_and_indexes_enforce_foundation_invariants() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    let pool = database.pool();

    assert!(sqlx::query(
        "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
         VALUES ('bad-title', ' ', 'bad', 1, 1)",
    )
    .execute(pool)
    .await
    .is_err());
    seed_game_source(pool).await;

    assert!(sqlx::query(
        "INSERT INTO game_sources \
         (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
         VALUES ('duplicate', 'game-1', 'source-1', 'external-1', 'owned', 100, 100)",
    )
    .execute(pool)
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO game_sources \
         (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
         VALUES ('blank-external', 'game-1', 'source-1', ' ', 'owned', 100, 100)",
    )
    .execute(pool)
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO game_sources \
         (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
         VALUES ('bad-fk', 'missing', 'source-1', 'external-2', 'owned', 100, 100)",
    )
    .execute(pool)
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO game_sources \
         (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
         VALUES ('bad-status', 'game-1', 'source-1', 'external-3', 'invalid', 100, 100)",
    )
    .execute(pool)
    .await
    .is_err());

    sqlx::query(
        "INSERT INTO installations \
         (id, game_source_id, location_key, state, discovered_at, updated_at) \
         VALUES ('install-1', 'game-source-1', 'default', 'installed', 100, 100)",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(sqlx::query(
        "INSERT INTO installations \
         (id, game_source_id, location_key, state, discovered_at, updated_at) \
         VALUES ('install-2', 'game-source-1', 'default', 'installed', 100, 100)",
    )
    .execute(pool)
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO installations \
         (id, game_source_id, location_key, state, discovered_at, updated_at) \
         VALUES ('install-3', 'game-source-1', 'other', 'invalid', 100, 100)",
    )
    .execute(pool)
    .await
    .is_err());

    sqlx::query(
        "INSERT INTO field_provenance \
         (game_id, field_name, provenance_kind, updated_at) \
         VALUES ('game-1', 'title', 'user', 100)",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(sqlx::query(
        "INSERT INTO field_provenance \
         (game_id, field_name, provenance_kind, updated_at) \
         VALUES ('game-1', 'title', 'system', 101)",
    )
    .execute(pool)
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO field_provenance \
         (game_id, field_name, provenance_kind, updated_at) \
         VALUES ('game-1', 'summary', 'provider', 100)",
    )
    .execute(pool)
    .await
    .is_err());

    assert!(sqlx::query(
        "INSERT INTO play_sessions (id, game_id, started_at, ended_at, created_at) \
         VALUES ('bad-session', 'game-1', 200, 100, 200)",
    )
    .execute(pool)
    .await
    .is_err());
    sqlx::query(
        "INSERT INTO play_sessions (id, game_id, started_at, ended_at, created_at) \
         VALUES ('session-1', 'game-1', 100, 200, 100)",
    )
    .execute(pool)
    .await
    .unwrap();
    assert!(sqlx::query("DELETE FROM games WHERE id = 'game-1'")
        .execute(pool)
        .await
        .is_err());

    let expected_indexes = [
        "ix_games_title_sort_id",
        "ix_game_sources_game_id",
        "ix_game_sources_source_instance_game",
        "ix_installations_state_game_source",
        "ix_play_sessions_game_started",
        "ix_scan_runs_source_started",
        "ux_scan_runs_active_source",
    ];
    let indexes = sqlx::query_scalar::<_, String>(
        "SELECT name FROM sqlite_schema WHERE type = 'index' AND name NOT LIKE 'sqlite_%'",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    for expected in expected_indexes {
        assert!(
            indexes.iter().any(|actual| actual == expected),
            "{expected}"
        );
    }
}

#[tokio::test(flavor = "current_thread")]
async fn only_one_active_scan_is_allowed_per_source() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    seed_source(database.pool()).await;

    sqlx::query(
        "INSERT INTO scan_runs (id, source_instance_id, status, created_at) \
         VALUES ('scan-1', 'source-1', 'queued', 100)",
    )
    .execute(database.pool())
    .await
    .unwrap();
    assert!(sqlx::query(
        "INSERT INTO scan_runs (id, source_instance_id, status, created_at, started_at) \
         VALUES ('scan-2', 'source-1', 'running', 100, 100)",
    )
    .execute(database.pool())
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO scan_runs (id, source_instance_id, status, created_at) \
         VALUES ('bad-status', 'source-1', 'unknown', 100)",
    )
    .execute(database.pool())
    .await
    .is_err());
    sqlx::query(
        "INSERT INTO scan_runs \
         (id, source_instance_id, status, created_at, started_at, finished_at) \
         VALUES ('scan-3', 'source-1', 'completed', 100, 100, 200)",
    )
    .execute(database.pool())
    .await
    .unwrap();
}

#[tokio::test]
async fn migration_013_preserves_phase_twelve_input_and_is_secret_free() {
    let temp = TempDir::new().unwrap();
    let paths = storage_paths(temp.path());
    let pool = raw_pool(&paths.database).await;
    let all = sqlx::migrate!("./migrations");
    let previous = sqlx::migrate::Migrator::with_migrations(
        all.iter().filter(|m| m.version <= 12).cloned().collect(),
    );
    previous.run(&pool).await.unwrap();
    seed_game(&pool).await;
    sqlx::query("INSERT INTO save_profiles(id,game_id,name,active,auto_backup,created_at) VALUES('profile','game-1','Preserved',1,1,100)").execute(&pool).await.unwrap();
    let checksums: Vec<(i64, Vec<u8>)> =
        sqlx::query_as("SELECT version,checksum FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await
            .unwrap();
    pool.close().await;
    let upgraded = Database::initialize(&paths).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT name FROM save_profiles WHERE id='profile'")
            .fetch_one(upgraded.pool())
            .await
            .unwrap(),
        "Preserved"
    );
    assert_eq!(
        checksums,
        sqlx::query_as::<_, (i64, Vec<u8>)>(
            "SELECT version,checksum FROM _sqlx_migrations WHERE version<=12 ORDER BY version"
        )
        .fetch_all(upgraded.pool())
        .await
        .unwrap()
    );
    assert_eq!(backup_files(&paths.backups).len(), 1);
    assert!(sqlx::query("INSERT INTO cloud_bindings(profile_id,remote_profile_id,root_map_json,state) VALUES('profile','remote','{}','invented')").execute(upgraded.pool()).await.is_err());
    let schema: Vec<String> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_schema WHERE type='table' AND name LIKE 'cloud_%'",
    )
    .fetch_all(upgraded.pool())
    .await
    .unwrap();
    for sql in schema {
        for forbidden in ["auth_token", "recovery_key", "password", "plaintext_key"] {
            assert!(!sql.contains(forbidden));
        }
    }
}

#[tokio::test(flavor = "current_thread")]
async fn migration_002_upgrades_001_and_preserves_existing_scan_runs() {
    let temporary = TempDir::new().unwrap();
    let database_path = temporary.path().join("migration-upgrade.sqlite3");
    let pool = raw_pool(&database_path).await;

    sqlx::query(
        "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, success BOOLEAN NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    raw_sql(include_str!("../migrations/0001_foundation.sql"))
        .execute(&pool)
        .await
        .unwrap();
    seed_source(&pool).await;
    sqlx::query(
        "INSERT INTO scan_runs \
         (id, source_instance_id, status, created_at, started_at, finished_at, error_message) \
         VALUES ('existing-run', 'source-1', 'succeeded', 100, 110, 120, 'preserved')",
    )
    .execute(&pool)
    .await
    .unwrap();

    raw_sql(include_str!("../migrations/0002_scan_run_lifecycle.sql"))
        .execute(&pool)
        .await
        .unwrap();

    let row = sqlx::query_as::<
        _,
        (
            String,
            String,
            String,
            i64,
            i64,
            bool,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT source_instance_id, status, completeness, committed_observations, \
         committed_batches, cancellation_requested, error_code, error_message \
         FROM scan_runs WHERE id = 'existing-run'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        row,
        (
            "source-1".to_owned(),
            "completed".to_owned(),
            "complete".to_owned(),
            0,
            0,
            false,
            Some("LEGACY_SCAN_ERROR".to_owned()),
            Some("preserved".to_owned()),
        )
    );

    let columns =
        sqlx::query_scalar::<_, String>("SELECT name FROM pragma_table_info('scan_runs')")
            .fetch_all(&pool)
            .await
            .unwrap();
    for expected in [
        "scope",
        "completeness",
        "committed_observations",
        "committed_batches",
        "cancellation_requested",
        "error_code",
    ] {
        assert!(
            columns.iter().any(|actual| actual == expected),
            "{expected}"
        );
    }
}

#[tokio::test(flavor = "current_thread")]
async fn migration_002_enforces_lifecycle_states_and_recreates_scan_indexes() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    let pool = database.pool();

    for (index, status) in [
        "queued",
        "running",
        "completed",
        "partial",
        "cancelled",
        "failed",
        "interrupted",
    ]
    .into_iter()
    .enumerate()
    {
        let source_id = format!("lifecycle-source-{index}");
        let run_id = format!("lifecycle-run-{index}");
        sqlx::query(
            "INSERT INTO source_instances \
             (id, source_type_id, display_name, enabled, created_at, updated_at) \
             VALUES (?, 'fake', ?, 1, 100, 100)",
        )
        .bind(&source_id)
        .bind(&source_id)
        .execute(pool)
        .await
        .unwrap();

        let (started_at, finished_at) = match status {
            "queued" => (None, None),
            "running" => (Some(110_i64), None),
            "cancelled" | "interrupted" => (None, Some(120_i64)),
            _ => (Some(110_i64), Some(120_i64)),
        };
        sqlx::query(
            "INSERT INTO scan_runs \
             (id, source_instance_id, status, created_at, started_at, finished_at) \
             VALUES (?, ?, ?, 100, ?, ?)",
        )
        .bind(run_id)
        .bind(source_id)
        .bind(status)
        .bind(started_at)
        .bind(finished_at)
        .execute(pool)
        .await
        .unwrap();
    }

    assert!(sqlx::query(
        "INSERT INTO scan_runs (id, source_instance_id, status, created_at) \
         VALUES ('invalid-state', 'lifecycle-source-0', 'succeeded', 100)",
    )
    .execute(pool)
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO scan_runs (id, source_instance_id, status, created_at) \
         VALUES ('duplicate-active', 'lifecycle-source-0', 'queued', 100)",
    )
    .execute(pool)
    .await
    .is_err());

    let indexes = sqlx::query_as::<_, (String, String)>(
        "SELECT name, sql FROM sqlite_schema \
         WHERE type = 'index' AND tbl_name = 'scan_runs' \
         AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(
        indexes
            .iter()
            .map(|(name, _)| name.as_str())
            .collect::<Vec<_>>(),
        vec!["ix_scan_runs_source_started", "ux_scan_runs_active_source"]
    );
    let active_index_sql = indexes
        .iter()
        .find(|(name, _)| name == "ux_scan_runs_active_source")
        .map(|(_, sql)| sql)
        .unwrap();
    assert!(active_index_sql.contains("WHERE status IN ('queued', 'running')"));
}

#[tokio::test(flavor = "current_thread")]
async fn newer_schema_version_is_rejected_without_data_loss() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    seed_game(database.pool()).await;
    database
        .pool()
        .execute(
            "INSERT INTO _sqlx_migrations \
             (version, description, installed_on, success, checksum, execution_time) \
             VALUES (999, 'future', datetime('now'), TRUE, x'00', 0)",
        )
        .await
        .unwrap();
    close(database).await;

    let error = Database::initialize(&paths).await.err().unwrap();
    assert!(matches!(
        error,
        DatabaseError::UnsupportedSchema {
            found: 999,
            supported
        } if supported == latest_schema_version()
    ));
    let pool = raw_pool(&paths.database).await;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games WHERE id = 'game-1'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "Game One"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn migration_checksum_mismatch_is_not_ignored() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    seed_game(database.pool()).await;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = x'00' WHERE version = 2")
        .execute(database.pool())
        .await
        .unwrap();
    close(database).await;

    let error = Database::initialize(&paths).await.err().unwrap();
    assert!(matches!(error, DatabaseError::Migration(_)));
    let pool = raw_pool(&paths.database).await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games WHERE id = 'game-1'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        1
    );
}

#[tokio::test(flavor = "current_thread")]
async fn existing_user_database_is_backed_up_before_migration_and_old_backups_are_pruned() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let raw = raw_pool(&paths.database).await;
    raw.execute("CREATE TABLE legacy_data (value TEXT NOT NULL)")
        .await
        .unwrap();
    raw.execute("INSERT INTO legacy_data VALUES ('preserve me')")
        .await
        .unwrap();
    raw.close().await;

    for sequence in 0..3 {
        let path = paths.backups.join(format!(
            "migration-backup-v0-to-v1-{sequence}-{}.sqlite3",
            Uuid::new_v4()
        ));
        fs::write(path, "old").unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    let unrelated = paths.backups.join("do-not-prune.txt");
    let recovery = paths.backups.join("manual-recovery.sqlite3");
    fs::write(&unrelated, "keep").unwrap();
    fs::write(&recovery, "keep").unwrap();

    let database = Database::initialize(&paths).await.unwrap();
    assert_eq!(backup_files(&paths.backups).len(), 3);
    assert!(unrelated.exists());
    assert!(recovery.exists());

    let backup = backup_files(&paths.backups)
        .into_iter()
        .find(|path| fs::metadata(path).unwrap().len() > 3)
        .expect("new database backup should be retained");
    let snapshot = raw_pool(&backup).await;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM legacy_data")
            .fetch_one(&snapshot)
            .await
            .unwrap(),
        "preserve me"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM legacy_data")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        "preserve me"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn backup_failure_aborts_before_migration_and_preserves_original() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let raw = raw_pool(&paths.database).await;
    raw.execute("CREATE TABLE legacy_data (value TEXT NOT NULL)")
        .await
        .unwrap();
    raw.execute("INSERT INTO legacy_data VALUES ('still here')")
        .await
        .unwrap();
    raw.close().await;
    fs::remove_dir(&paths.backups).unwrap();
    fs::write(&paths.backups, "blocks backup directory").unwrap();

    let error = Database::initialize(&paths).await.err().unwrap();
    assert!(matches!(error, DatabaseError::Backup(_)));

    let preserved = raw_pool(&paths.database).await;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM legacy_data")
            .fetch_one(&preserved)
            .await
            .unwrap(),
        "still here"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'games'",
        )
        .fetch_one(&preserved)
        .await
        .unwrap(),
        0
    );
}

#[tokio::test(flavor = "current_thread")]
async fn migration_failure_keeps_original_data_and_pre_migration_backup() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let raw = raw_pool(&paths.database).await;
    raw.execute("CREATE TABLE games (legacy_value TEXT NOT NULL)")
        .await
        .unwrap();
    raw.execute("INSERT INTO games VALUES ('legacy survives')")
        .await
        .unwrap();
    raw.close().await;

    let error = Database::initialize(&paths).await.err().unwrap();
    assert!(matches!(error, DatabaseError::Migration(_)));
    assert_eq!(backup_files(&paths.backups).len(), 1);

    let preserved = raw_pool(&paths.database).await;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT legacy_value FROM games")
            .fetch_one(&preserved)
            .await
            .unwrap(),
        "legacy survives"
    );
}
