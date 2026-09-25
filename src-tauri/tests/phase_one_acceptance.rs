use std::{sync::Arc, time::Duration};

use shadow_hub_lib::{
    application::{LibraryService, ScanCoordinator, ScanCoordinatorConfig},
    domain::{ScanRunState, SourceInstanceId},
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryPageRequest},
    plugins::{LibrarySource, LibrarySourceRegistry},
    sources::steam::{
        SteamCredentialProvider, SteamCredentialProviderError, SteamSource, SteamSourceCredentials,
    },
};
use tempfile::TempDir;

struct MissingCredentials;

impl SteamCredentialProvider for MissingCredentials {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
        Ok(None)
    }
}

fn paths(temporary: &TempDir) -> StoragePaths {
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
    paths
}

#[tokio::test(flavor = "current_thread")]
async fn synthetic_5000_game_library_keeps_bounded_paging_fast() {
    let temporary = TempDir::new().unwrap();
    let paths = paths(&temporary);
    let database = Database::initialize(&paths).await.unwrap();
    let started = std::time::Instant::now();
    let mut transaction = database.pool().begin().await.unwrap();
    sqlx::query(
        "INSERT INTO source_instances \
         (id, source_type_id, display_name, enabled, created_at, updated_at) \
         VALUES ('synthetic', 'synthetic', 'Synthetic acceptance source', 1, 1, 1)",
    )
    .execute(&mut *transaction)
    .await
    .unwrap();
    for index in 0..5_000 {
        let game_id = format!("game-{index:05}");
        let association_id = format!("association-{index:05}");
        sqlx::query(
            "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
             VALUES (?, ?, ?, 1, 1)",
        )
        .bind(&game_id)
        .bind(format!("Game {index:05}"))
        .bind(format!("game {index:05}"))
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO game_sources \
             (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) \
             VALUES (?, ?, 'synthetic', ?, 'owned', 1, 1)",
        )
        .bind(&association_id)
        .bind(&game_id)
        .bind(index.to_string())
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO field_provenance \
             (game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at) \
             VALUES (?, 'title', 'source', ?, NULL, 1)",
        )
        .bind(&game_id)
        .bind(&association_id)
        .execute(&mut *transaction)
        .await
        .unwrap();
    }
    sqlx::query("UPDATE library_meta SET library_revision = 5000")
        .execute(&mut *transaction)
        .await
        .unwrap();
    transaction.commit().await.unwrap();
    let seed_elapsed = started.elapsed();

    let library = LibraryService::new(&database);
    let page_started = std::time::Instant::now();
    let page = library
        .library_page(LibraryPageRequest::new(4_900, 100).unwrap())
        .await
        .unwrap();
    let page_elapsed = page_started.elapsed();
    assert_eq!(page.total, 5_000);
    assert_eq!(page.items.len(), 100);
    assert_eq!(page.items[0].title, "Game 04900");
    assert_eq!(page.items[99].title, "Game 04999");
    println!(
        "synthetic_5000 seed_ms={} final_page_ms={:.3}",
        seed_elapsed.as_millis(),
        page_elapsed.as_secs_f64() * 1_000.0
    );
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "reads the developer machine's real Steam installation"]
async fn real_local_steam_refresh_persists_across_restart_without_credentials() {
    let temporary = TempDir::new().unwrap();
    let storage = paths(&temporary);
    let database = Database::initialize(&storage).await.unwrap();
    let library = LibraryService::new(&database);
    let source: Arc<dyn LibrarySource> = Arc::new(SteamSource::new(Arc::new(MissingCredentials)));
    let registry = Arc::new(LibrarySourceRegistry::new([source]).unwrap());
    let coordinator = ScanCoordinator::initialize(
        &database,
        registry,
        library.clone(),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    let run = coordinator
        .start_scan(&SourceInstanceId::new("steam-default"))
        .await
        .unwrap();
    let progress = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let progress = coordinator.status(&run.run_id).await.unwrap();
            if matches!(
                progress.state,
                ScanRunState::Completed | ScanRunState::Partial | ScanRunState::Failed
            ) {
                break progress;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    assert!(matches!(
        progress.state,
        ScanRunState::Completed | ScanRunState::Partial
    ));
    assert!(progress.committed_observations > 0);
    let before = library
        .library_page(LibraryPageRequest::new(0, 200).unwrap())
        .await
        .unwrap();
    assert!(before.total > 0);
    database.pool().close().await;

    let reopened = Database::initialize(&storage).await.unwrap();
    let after = LibraryService::new(&reopened)
        .library_page(LibraryPageRequest::new(0, 200).unwrap())
        .await
        .unwrap();
    assert_eq!(after.total, before.total);
    println!(
        "real_steam state={:?} committed={} games={} persisted={}",
        progress.state, progress.committed_observations, before.total, after.total
    );
}
