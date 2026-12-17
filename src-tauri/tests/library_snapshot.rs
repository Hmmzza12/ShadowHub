use serde_json::{json, Value};
use shadow_hub_lib::{
    application::{LibrarySnapshotService, SnapshotError},
    infrastructure::storage::StoragePaths,
    persistence::{latest_schema_version, Database},
};
use tempfile::TempDir;

struct Fixture {
    _temporary: TempDir,
    database: Database,
    snapshots: LibrarySnapshotService,
}

impl Fixture {
    async fn new() -> Self {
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
        std::fs::create_dir_all(&paths.backups).unwrap();
        let database = Database::initialize(&paths).await.unwrap();
        let snapshots = LibrarySnapshotService::new(&database);
        Self {
            _temporary: temporary,
            database,
            snapshots,
        }
    }

    async fn seed(&self) {
        let mut transaction = self.database.pool().begin().await.unwrap();
        sqlx::query(
            "INSERT INTO source_instances \
             (id, source_type_id, display_name, enabled, created_at, updated_at) \
             VALUES ('steam-main', 'steam', 'Steam', 1, 10, 10)",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
             VALUES ('game-1', 'Portal 2', 'portal 2', 20, 20)",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO game_sources \
             (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
             VALUES ('association-1', 'game-1', 'steam-main', '620', 'owned', 20, 20)",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO installations \
             (id, game_source_id, location_key, state, install_path, discovered_at, updated_at) \
             VALUES ('install-1', 'association-1', 'steam-default', 'installed', \
                     'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Portal 2', 20, 20)",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO field_provenance \
             (game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at) \
             VALUES ('game-1', 'title', 'source', 'association-1', NULL, 20)",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO play_sessions (id, game_id, started_at, ended_at, created_at) \
             VALUES ('session-1', 'game-1', 30, 40, 30)",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query("UPDATE library_meta SET library_revision = 1")
            .execute(&mut *transaction)
            .await
            .unwrap();
        transaction.commit().await.unwrap();
    }
}

#[tokio::test(flavor = "current_thread")]
async fn export_and_preview_round_trip_includes_supported_library_data() {
    let fixture = Fixture::new().await;
    fixture.seed().await;

    let json = fixture.snapshots.export_json().await.unwrap();
    let preview = fixture.snapshots.preview_json(&json).unwrap();

    assert_eq!(preview.format_version, 11);
    assert_eq!(preview.schema_version, latest_schema_version());
    assert_eq!(preview.library_revision, 1);
    assert_eq!(preview.sources, 1);
    assert_eq!(preview.games, 1);
    assert_eq!(preview.game_sources, 1);
    assert_eq!(preview.installations, 1);
    assert_eq!(preview.field_provenance, 1);
    assert_eq!(preview.play_sessions, 1);
    // Games added by the user travel with the library; a duplicate program is refused.
    sqlx::query("INSERT INTO manual_games(program,title,created_at) VALUES('c:/games/mine/mine.exe','Mine',5)")
        .execute(fixture.database.pool())
        .await
        .unwrap();
    let json = fixture.snapshots.export_json().await.unwrap();
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(value["manualGames"][0]["title"], "Mine");
    let mut doubled = value.clone();
    let entry = doubled["manualGames"][0].clone();
    doubled["manualGames"].as_array_mut().unwrap().push(entry);
    assert!(fixture
        .snapshots
        .preview_json(&doubled.to_string())
        .is_err());
}

#[tokio::test]
async fn phase_two_snapshot_roundtrip_preserves_decisions_and_preferences() {
    use shadow_hub_lib::persistence::{LibrarySnapshot, SnapshotStore};
    let fixture = Fixture::new().await;
    fixture.seed().await;
    sqlx::raw_sql("INSERT INTO game_sources VALUES('association-2','game-1','steam-main','621','owned',20,20,'Other title','other title'); INSERT INTO source_identifiers VALUES('association-1','steam','620'); INSERT INTO association_decisions VALUES('association-1','association-2','merge','user','Confirmed by user',20); INSERT INTO preferred_game_sources VALUES('game-1','association-2'); INSERT INTO merge_preserved_fields VALUES('preserved','former-game','game-1','title','User title','user',NULL,NULL,20);").execute(fixture.database.pool()).await.unwrap();
    let json = fixture.snapshots.export_json().await.unwrap();
    fixture.snapshots.preview_json(&json).unwrap();
    let snapshot: LibrarySnapshot = serde_json::from_str(&json).unwrap();
    let target = Fixture::new().await;
    SnapshotStore::new(&target.database)
        .replace_with(&snapshot)
        .await
        .unwrap();
    let actual = SnapshotStore::new(&target.database).export().await.unwrap();
    assert_eq!(snapshot.game_sources, actual.game_sources);
    assert_eq!(snapshot.identifiers, actual.identifiers);
    assert_eq!(snapshot.decisions, actual.decisions);
    assert_eq!(snapshot.preserved_fields, actual.preserved_fields);
    assert_eq!(snapshot.preferred_sources, actual.preferred_sources);
    let mut legacy: Value =
        serde_json::from_str(&fixture.snapshots.export_json().await.unwrap()).unwrap();
    legacy["formatVersion"] = json!(1);
    for field in [
        "identifiers",
        "decisions",
        "preservedFields",
        "scanPaths",
        "preferredSources",
    ] {
        legacy.as_object_mut().unwrap().remove(field);
    }
    for association in legacy["gameSources"].as_array_mut().unwrap() {
        association.as_object_mut().unwrap().remove("reportedTitle");
        association.as_object_mut().unwrap().remove("matchingKey");
    }
    fixture.snapshots.preview_json(&legacy.to_string()).unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn malformed_and_future_snapshots_are_rejected() {
    let fixture = Fixture::new().await;
    assert!(matches!(
        fixture.snapshots.preview_json("{not-json"),
        Err(SnapshotError::Json(_))
    ));
    let unsupported = json!({
        "format": "shadow-hub-library",
        "formatVersion": 99
    })
    .to_string();
    assert!(matches!(
        fixture.snapshots.preview_json(&unsupported),
        Err(SnapshotError::UnsupportedVersion(99))
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn the_schema_cap_follows_the_newest_migration() {
    let fixture = Fixture::new().await;
    fixture.seed().await;
    let json = fixture.snapshots.export_json().await.unwrap();
    let latest = latest_schema_version();
    assert!(latest >= 50);
    // A snapshot from this build's newest schema is accepted…
    let mut current: Value = serde_json::from_str(&json).unwrap();
    current["dataset"]["schemaVersion"] = json!(latest);
    fixture
        .snapshots
        .preview_json(&current.to_string())
        .unwrap();
    // …one from a newer build than this one is not.
    let mut newer = current;
    newer["dataset"]["schemaVersion"] = json!(latest + 1);
    assert!(matches!(
        fixture.snapshots.preview_json(&newer.to_string()),
        Err(SnapshotError::Invalid("dataset metadata"))
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn duplicate_ids_and_broken_references_are_rejected() {
    let fixture = Fixture::new().await;
    fixture.seed().await;
    let json = fixture.snapshots.export_json().await.unwrap();
    let mut duplicate: Value = serde_json::from_str(&json).unwrap();
    let game = duplicate["games"][0].clone();
    duplicate["games"].as_array_mut().unwrap().push(game);
    assert!(matches!(
        fixture.snapshots.preview_json(&duplicate.to_string()),
        Err(SnapshotError::Invalid(_))
    ));

    let mut broken: Value = serde_json::from_str(&json).unwrap();
    broken["gameSources"][0]["gameId"] = Value::String("missing-game".into());
    assert!(matches!(
        fixture.snapshots.preview_json(&broken.to_string()),
        Err(SnapshotError::Invalid(_))
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn export_excludes_credentials_logs_scan_runs_and_migration_internals() {
    let fixture = Fixture::new().await;
    fixture.seed().await;
    sqlx::query(
        "INSERT INTO scan_runs \
         (id, source_instance_id, status, scope, completeness, committed_observations, \
          committed_batches, cancellation_requested, created_at, started_at, finished_at, \
          error_code, error_message) \
         VALUES ('scan-1', 'steam-main', 'failed', 'library', 'unavailable', 0, 0, 0, \
                 50, 50, 51, 'TEST', 'never-export-this-secret')",
    )
    .execute(fixture.database.pool())
    .await
    .unwrap();

    let json = fixture.snapshots.export_json().await.unwrap();
    assert!(!json.contains("never-export-this-secret"));
    assert!(!json.contains("scanRuns"));
    assert!(!json.contains("_sqlx_migrations"));
    assert!(!json.to_ascii_lowercase().contains("api_key"));
}

#[tokio::test(flavor = "current_thread")]
async fn preview_never_modifies_the_active_database() {
    let fixture = Fixture::new().await;
    fixture.seed().await;
    let json = fixture.snapshots.export_json().await.unwrap();
    let before = sqlx::query_as::<_, (i64, i64, i64)>(
        "SELECT \
            (SELECT library_revision FROM library_meta WHERE singleton = 1), \
            (SELECT COUNT(*) FROM games), \
            (SELECT COUNT(*) FROM play_sessions)",
    )
    .fetch_one(fixture.database.pool())
    .await
    .unwrap();

    fixture.snapshots.preview_json(&json).unwrap();

    let after = sqlx::query_as::<_, (i64, i64, i64)>(
        "SELECT \
            (SELECT library_revision FROM library_meta WHERE singleton = 1), \
            (SELECT COUNT(*) FROM games), \
            (SELECT COUNT(*) FROM play_sessions)",
    )
    .fetch_one(fixture.database.pool())
    .await
    .unwrap();
    assert_eq!(after, before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_export_is_consistent_while_committed_batches_arrive() {
    let fixture = Fixture::new().await;
    sqlx::query(
        "INSERT INTO source_instances \
         (id, source_type_id, display_name, enabled, created_at, updated_at) \
         VALUES ('steam-main', 'steam', 'Steam', 1, 10, 10)",
    )
    .execute(fixture.database.pool())
    .await
    .unwrap();
    let pool = fixture.database.pool().clone();
    let writer = tokio::spawn(async move {
        for index in 0..40 {
            let mut transaction = pool.begin().await.unwrap();
            let game_id = format!("game-{index}");
            let association_id = format!("association-{index}");
            let external_id = index.to_string();
            sqlx::query(
                "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
                 VALUES (?, ?, ?, 20, 20)",
            )
            .bind(&game_id)
            .bind(format!("Game {index}"))
            .bind(format!("game {index:03}"))
            .execute(&mut *transaction)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO game_sources \
                 (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
                 VALUES (?, ?, 'steam-main', ?, 'owned', 20, 20)",
            )
            .bind(&association_id)
            .bind(&game_id)
            .bind(external_id)
            .execute(&mut *transaction)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO field_provenance \
                 (game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at) \
                 VALUES (?, 'title', 'source', ?, NULL, 20)",
            )
            .bind(&game_id)
            .bind(&association_id)
            .execute(&mut *transaction)
            .await
            .unwrap();
            sqlx::query("UPDATE library_meta SET library_revision = library_revision + 1")
                .execute(&mut *transaction)
                .await
                .unwrap();
            transaction.commit().await.unwrap();
            tokio::task::yield_now().await;
        }
    });

    for _ in 0..20 {
        let json = fixture.snapshots.export_json().await.unwrap();
        let preview = fixture.snapshots.preview_json(&json).unwrap();
        assert_eq!(preview.games, preview.game_sources);
        assert_eq!(preview.games, preview.field_provenance);
        assert_eq!(preview.games as i64, preview.library_revision);
        tokio::task::yield_now().await;
    }
    writer.await.unwrap();
}
