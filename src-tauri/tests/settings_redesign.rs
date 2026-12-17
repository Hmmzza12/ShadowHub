#![cfg(windows)]
//! Settings redesign (migration 0050): Developer options, key check times, the size limit per game and the
//! restore preview. Synthetic data only.
use shadow_hub_lib::{
    application::{provider_keys, ui_preferences, LibrarySnapshotService},
    infrastructure::storage::StoragePaths,
    persistence::Database,
    saves::{
        model::*,
        service::{RootInput, SaveEngine},
    },
};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::path::Path;

async fn database(root: &Path) -> Database {
    std::fs::create_dir_all(root.join("backups")).unwrap();
    let paths = StoragePaths {
        root: root.into(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES('game','Synthetic Save Game','synthetic',1,1);INSERT INTO source_instances VALUES('source','fixture','Fixture',1,1,1);INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('association','game','source','fixture','owned',1,1)").execute(db.pool()).await.unwrap();
    db
}

fn migrations() -> Vec<(String, String)> {
    let mut files: Vec<_> = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "sql"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|path| {
            (
                path.file_name().unwrap().to_string_lossy().into_owned(),
                std::fs::read_to_string(path).unwrap(),
            )
        })
        .collect()
}

#[tokio::test]
async fn migration_0050_keeps_every_existing_setting_and_adds_only_defaults() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .in_memory(true)
                .foreign_keys(true),
        )
        .await
        .unwrap();
    let all = migrations();
    let (before, after): (Vec<_>, Vec<_>) = all
        .into_iter()
        .partition(|(name, _)| name.as_str() < "0050");
    assert_eq!(after[0].0, "0050_settings_redesign.sql");
    // The schema_version view reads sqlx's own ledger, which the migrator would normally create.
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, description TEXT NOT NULL, \
         installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, success BOOLEAN NOT NULL, \
         checksum BLOB NOT NULL, execution_time BIGINT NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    for (_, sql) in &before {
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql.clone()))
            .execute(&pool)
            .await
            .unwrap();
    }
    // Someone's own choices before the update.
    sqlx::raw_sql(
        "UPDATE save_settings SET auto_backup=0,keep_latest=3,daily_days=45,cap_bytes=5368709120; \
         UPDATE ui_preferences SET performance_mode=1,sound_volume=25;",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(after[0].1.clone()))
        .execute(&pool)
        .await
        .unwrap();
    let saves: (i64, i64, i64, Option<i64>, Option<i64>) = sqlx::query_as(
        "SELECT auto_backup,keep_latest,daily_days,cap_bytes,game_cap_bytes FROM save_settings",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(saves, (0, 3, 45, Some(5_368_709_120), None));
    let ui: (i64, i64, i64) = sqlx::query_as(
        "SELECT performance_mode,sound_volume,developer_options FROM ui_preferences",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ui, (1, 25, 0));
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM provider_key_checks UNION ALL SELECT COUNT(*) FROM save_size_skips"
        )
        .fetch_all(&pool)
        .await
        .unwrap(),
        [0, 0]
    );
    // The new limits refuse values below 1 MB, like the existing total limit.
    assert!(sqlx::query("UPDATE save_settings SET game_cap_bytes=1000")
        .execute(&pool)
        .await
        .is_err());
    assert!(sqlx::query("UPDATE ui_preferences SET developer_options=2")
        .execute(&pool)
        .await
        .is_err());
}

#[tokio::test]
async fn developer_options_are_off_by_default_and_kept() {
    let temp = tempfile::tempdir().unwrap();
    let db = database(temp.path()).await;
    assert!(!ui_preferences::developer_options(db.pool()).await.unwrap());
    let before = ui_preferences::UiPreferences::load(db.pool())
        .await
        .unwrap();
    ui_preferences::set_developer_options(db.pool(), true)
        .await
        .unwrap();
    assert!(ui_preferences::developer_options(db.pool()).await.unwrap());
    // The other preferences don't move.
    let after = ui_preferences::UiPreferences::load(db.pool())
        .await
        .unwrap();
    assert_eq!(before, after);
    ui_preferences::set_developer_options(db.pool(), false)
        .await
        .unwrap();
    assert!(!ui_preferences::developer_options(db.pool()).await.unwrap());
}

#[tokio::test]
async fn key_check_times_record_saved_and_checked_and_are_forgotten_with_the_key() {
    let temp = tempfile::tempdir().unwrap();
    let db = database(temp.path()).await;
    let pool = db.pool();
    assert_eq!(
        provider_keys::times(pool, "igdb").await.unwrap(),
        (None, None)
    );
    provider_keys::record(pool, "steamgriddb", true, 1_000)
        .await
        .unwrap();
    assert_eq!(
        provider_keys::times(pool, "steamgriddb").await.unwrap(),
        (Some(1_000), Some(1_000))
    );
    // Saved again while the service could not be reached: saved, not checked.
    provider_keys::record(pool, "steamgriddb", false, 2_000)
        .await
        .unwrap();
    assert_eq!(
        provider_keys::times(pool, "steamgriddb").await.unwrap(),
        (Some(2_000), None)
    );
    provider_keys::record(pool, "steam", true, 3_000)
        .await
        .unwrap();
    provider_keys::forget(pool, "steamgriddb").await.unwrap();
    assert_eq!(
        provider_keys::times(pool, "steamgriddb").await.unwrap(),
        (None, None)
    );
    assert_eq!(
        provider_keys::times(pool, "steam").await.unwrap(),
        (Some(3_000), Some(3_000))
    );
    assert!(provider_keys::record(pool, "unknown", true, 1)
        .await
        .is_err());
    // Only times are stored: the table has no room for a key.
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('provider_key_checks') ORDER BY cid",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(columns, ["provider_id", "saved_at", "checked_at"]);
}

#[tokio::test]
async fn check_now_moves_only_the_checked_time_and_a_refusal_clears_it() {
    use provider_keys::KeyCheck;
    let root = tempfile::TempDir::new().unwrap();
    let database = database(root.path()).await;
    let pool = database.pool();
    provider_keys::record(pool, "igdb", false, 1_000)
        .await
        .unwrap();
    // Accepted: checked now, saved time kept.
    provider_keys::mark_checked(pool, "igdb", KeyCheck::Accepted, 5_000)
        .await
        .unwrap();
    assert_eq!(
        provider_keys::times(pool, "igdb").await.unwrap(),
        (Some(1_000), Some(5_000))
    );
    // Unreachable: nothing changes.
    provider_keys::mark_checked(pool, "igdb", KeyCheck::Unreachable, 6_000)
        .await
        .unwrap();
    assert_eq!(
        provider_keys::times(pool, "igdb").await.unwrap(),
        (Some(1_000), Some(5_000))
    );
    // Refused: no longer counted as checked; the saved time stays.
    provider_keys::mark_checked(pool, "igdb", KeyCheck::Refused, 7_000)
        .await
        .unwrap();
    assert_eq!(
        provider_keys::times(pool, "igdb").await.unwrap(),
        (Some(1_000), None)
    );
    assert!(
        provider_keys::mark_checked(pool, "unknown", KeyCheck::Accepted, 1)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_save_over_the_limit_per_game_is_skipped_and_noted_then_backed_up_when_allowed() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let root = temp.path().join("Synthetic saves Ω");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("slot.sav"), vec![7_u8; 2 * 1024 * 1024]).unwrap();
    let db = database(&data).await;
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let profile = engine
        .create_profile(
            "game".into(),
            Some("association".into()),
            "Synthetic".into(),
            vec![RootInput {
                path: root.clone(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
        .unwrap();
    let defaults = engine.view(None).await.unwrap().settings;
    assert_eq!(defaults.game_cap_bytes, None);
    engine
        .configure(Settings {
            game_cap_bytes: Some(1024 * 1024),
            ..defaults.clone()
        })
        .await
        .unwrap();
    let error = engine
        .backup(profile.clone(), "post_session")
        .await
        .unwrap_err();
    assert_eq!(error, "save_game_cap_reached");
    let view = engine.view(Some("game")).await.unwrap();
    assert_eq!(view.size_skips.len(), 1);
    assert_eq!(view.size_skips[0].profile_id, profile);
    assert_eq!(view.size_skips[0].size_bytes, 2 * 1024 * 1024);
    assert_eq!(view.size_skips[0].limit_bytes, 1024 * 1024);
    assert!(view.profiles[0].history.is_empty(), "nothing was backed up");
    // The other settings are untouched by the limit.
    assert_eq!(view.settings.keep_latest, defaults.keep_latest);
    assert_eq!(view.settings.cap_bytes, defaults.cap_bytes);

    engine
        .configure(Settings {
            game_cap_bytes: Some(4 * 1024 * 1024),
            ..defaults.clone()
        })
        .await
        .unwrap();
    let made = engine.backup(profile.clone(), "manual").await.unwrap();
    assert!(made.snapshot_id.is_some());
    let view = engine.view(Some("game")).await.unwrap();
    assert!(
        view.size_skips.is_empty(),
        "the note goes with the next backup"
    );
    assert_eq!(view.profiles[0].history.len(), 1);
    assert!(engine
        .configure(Settings {
            game_cap_bytes: Some(1000),
            ..defaults
        })
        .await
        .is_err());
}

#[tokio::test]
async fn the_restore_preview_counts_changes_and_writes_nothing() {
    let temp = tempfile::tempdir().unwrap();
    let db = database(&temp.path().join("data")).await;
    let snapshots = LibrarySnapshotService::new(&db);
    let json = snapshots.export_json().await.unwrap();
    // After the snapshot: one more game here, and the snapshot's game gets a session here.
    sqlx::raw_sql("INSERT INTO games VALUES('later','Added Later','added later',2,2)")
        .execute(db.pool())
        .await
        .unwrap();
    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
        .fetch_one(db.pool())
        .await
        .unwrap();
    let changes = snapshots.compare_json(&json).await.unwrap();
    assert_eq!(changes.games_added, 0);
    assert_eq!(changes.games_restored, 1);
    assert_eq!(changes.games_leaving, 1);
    assert_eq!(changes.sessions_added, 0);
    assert_eq!(changes.snapshot.games, 1);
    let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(before, after);
    assert!(snapshots.compare_json("{}").await.is_err());
}
