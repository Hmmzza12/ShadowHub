use std::sync::Arc;

use shadow_hub_lib::{
    application::{
        LibraryRestoreService, LibraryService, RestoreError, ScanCoordinator, ScanCoordinatorConfig,
    },
    infrastructure::{recovery, storage::StoragePaths},
    persistence::{Database, SnapshotStore},
    plugins::{LibrarySource, LibrarySourceRegistry},
};
use tempfile::TempDir;

#[cfg(windows)]
#[tokio::test]
async fn library_replacement_verifies_save_history_but_revokes_external_scope() {
    use shadow_hub_lib::saves::{
        model::Filters,
        service::{RootInput, SaveEngine},
    };
    let fixture = Fixture::new().await;
    fixture.seed("Synthetic saved game").await;
    let external = TempDir::new().unwrap();
    let path = external.path().join("slot.sav");
    std::fs::write(&path, b"synthetic only").unwrap();
    let engine = SaveEngine::new(fixture.database.pool().clone(), &fixture.paths.root);
    let profile = engine
        .create_profile(
            "game-1".into(),
            Some("association-1".into()),
            "Fixture".into(),
            vec![RootInput {
                path: path.clone(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
        .unwrap();
    engine.backup(profile.clone(), "manual").await.unwrap();
    let json = fixture.export().await;
    fixture.restore.schedule_restore(&json, true).await.unwrap();
    // The old process must not acknowledge any new save writes after scheduling.
    assert!(engine.backup(profile.clone(), "manual").await.is_err());
    fixture.database.pool().close().await;
    recovery::apply_pending(&fixture.paths).unwrap();
    let database = Database::initialize(&fixture.paths).await.unwrap();
    let engine = SaveEngine::new(database.pool().clone(), &fixture.paths.root);
    let view = engine.view(None).await.unwrap();
    assert!(!view.profiles[0].profile.active);
    assert_eq!(view.profiles[0].history[0].state, "missing");
    assert_eq!(std::fs::read(path).unwrap(), b"synthetic only");
    database.pool().close().await;
}

struct Fixture {
    _temporary: TempDir,
    paths: StoragePaths,
    database: Database,
    restore: LibraryRestoreService,
    scans: ScanCoordinator,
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
        let library = LibraryService::new(&database);
        let sources = Arc::new(
            LibrarySourceRegistry::new(std::iter::empty::<Arc<dyn LibrarySource>>()).unwrap(),
        );
        let scans = ScanCoordinator::initialize(
            &database,
            sources,
            library,
            ScanCoordinatorConfig::default(),
        )
        .await
        .unwrap();
        let restore = LibraryRestoreService::new(&database, paths.clone(), scans.clone());
        Self {
            _temporary: temporary,
            paths,
            database,
            restore,
            scans,
        }
    }

    async fn seed(&self, title: &str) {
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
             VALUES ('game-1', ?, ?, 20, 20)",
        )
        .bind(title)
        .bind(title.to_ascii_lowercase())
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
                     'Z:\\Missing Steam Library\\Portal 2', 20, 20)",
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
        sqlx::query("UPDATE library_meta SET library_revision = 1")
            .execute(&mut *transaction)
            .await
            .unwrap();
        transaction.commit().await.unwrap();
    }

    async fn export(&self) -> String {
        let snapshot = SnapshotStore::new(&self.database).export().await.unwrap();
        serde_json::to_string(&snapshot).unwrap()
    }
}

#[tokio::test(flavor = "current_thread")]
async fn restore_requires_confirmation_and_invalid_input_creates_no_recovery_files() {
    let fixture = Fixture::new().await;
    let json = fixture.export().await;
    assert!(matches!(
        fixture.restore.schedule_restore(&json, false).await,
        Err(RestoreError::ConfirmationRequired)
    ));
    assert!(matches!(
        fixture.restore.schedule_restore("not-json", true).await,
        Err(RestoreError::Snapshot(_))
    ));
    assert!(!fixture.paths.root.join("recovery").exists());
    assert!(!fixture.paths.root.join("pending-restore.json").exists());
}

#[tokio::test(flavor = "current_thread")]
async fn restore_builds_and_verifies_a_replacement_then_applies_on_restart() {
    let source = Fixture::new().await;
    source.seed("Restored Portal 2").await;
    let playtime =
        shadow_hub_lib::persistence::playtime::PlaytimeStore(source.database.pool().clone());
    let session = playtime.start("association-1", 100).await.unwrap();
    playtime.observe(&session, 3100).await.unwrap();
    playtime
        .finish(&session, true, "Recovery fixture")
        .await
        .unwrap();
    playtime
        .correct("game-1", 60000, "Unobserved interval", None, true)
        .await
        .unwrap();
    sqlx::query("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('association-1',120000,100,'platform')")
        .execute(source.database.pool())
        .await
        .unwrap();
    let source_dataset = source.database.dataset_id().await.unwrap();
    let json = source.export().await;

    let target = Fixture::new().await;
    let migration_sentinel = target.paths.backups.join("migration-sentinel.sqlite3");
    std::fs::write(&migration_sentinel, b"not a recovery backup").unwrap();
    let schedule = target.restore.schedule_restore(&json, true).await.unwrap();
    assert!(schedule.restart_required);
    assert!(target.scans.mutation_guard().await.is_err());
    assert!(target.scans.pause_new_scans().await.is_err());
    assert!(schedule.recovery_backup_created);
    assert_eq!(schedule.adjusted_installations, 1);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(target.database.pool())
            .await
            .unwrap(),
        0
    );

    target.database.pool().close().await;
    let applied = recovery::apply_pending(&target.paths).unwrap().unwrap();
    assert_eq!(applied.expected_dataset_id(), source_dataset);
    let restored = Database::initialize(&target.paths).await.unwrap();
    let view = shadow_hub_lib::persistence::playtime::PlaytimeStore(restored.pool().clone())
        .view("game-1")
        .await
        .unwrap();
    assert_eq!(view.local_ms, 63000);
    assert_eq!(view.sessions[0].state, "interrupted");
    assert_eq!(view.corrections.len(), 1);
    assert_eq!(view.reported[0].reported_ms, 120000);
    assert_eq!(restored.dataset_id().await.unwrap(), source_dataset);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games")
            .fetch_one(restored.pool())
            .await
            .unwrap(),
        "Restored Portal 2"
    );
    let installation = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT state, install_path FROM installations",
    )
    .fetch_one(restored.pool())
    .await
    .unwrap();
    assert_eq!(installation, ("unknown".into(), None));
    applied.commit().unwrap();
    assert!(migration_sentinel.exists());
    assert!(!target.paths.root.join("pending-restore.json").exists());
    let recovery_files = std::fs::read_dir(target.paths.root.join("recovery"))
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert!(recovery_files
        .iter()
        .any(|name| name.starts_with("recovery-backup-")));
    assert!(recovery_files
        .iter()
        .any(|name| name.starts_with("superseded-")));
}
