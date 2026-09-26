//! End-to-end local adapter → coordinator → SQLite acceptance; no network or launches.
use std::{path::Path, sync::Arc, time::Duration};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::{LibraryService, ScanCoordinator, ScanCoordinatorConfig},
    domain::*,
    infrastructure::storage::StoragePaths,
    persistence::{identity::IdentityStore, Database, LibraryPageRequest, LibraryStore},
    plugins::{LibrarySource, LibrarySourceRegistry, ScanSink},
    sources::{
        battle_net::BattleNetSource,
        ea::EaSource,
        epic::EpicSource,
        gog::GogSource,
        local_support::{NativeRegistry, RegistryEntry, RegistryReader},
        ubisoft::UbisoftSource,
    },
};
use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};

struct EmptyRegistry;
impl RegistryReader for EmptyRegistry {
    fn children(&self, _: &str, _: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        Ok(vec![])
    }
}

fn paths(root: &Path) -> StoragePaths {
    std::fs::create_dir_all(root.join("backups")).unwrap();
    StoragePaths {
        root: root.into(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    }
}

async fn fixtures(root: &Path) -> Arc<LibrarySourceRegistry> {
    let install = root.join("Games Ω/Acceptance Game");
    let manifests = root.join("manifests");
    std::fs::create_dir_all(&install).unwrap();
    std::fs::create_dir_all(&manifests).unwrap();
    let galaxy = root.join("galaxy.db");
    let mut db = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&galaxy)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    sqlx::raw_sql("CREATE TABLE Products(productId INTEGER,title TEXT); CREATE VIEW [Product Details View] AS SELECT * FROM Products; CREATE TABLE InstalledBaseProducts(productId INTEGER,installationPath TEXT); INSERT INTO Products VALUES(123,'Acceptance Game');").execute(&mut db).await.unwrap();
    sqlx::query("INSERT INTO InstalledBaseProducts VALUES(123,?)")
        .bind(install.to_str().unwrap())
        .execute(&mut db)
        .await
        .unwrap();
    db.close().await.unwrap();
    std::fs::write(manifests.join("game.item"), serde_json::json!({"AppName":"acceptance","DisplayName":"Acceptance Game","InstallLocation":install}).to_string()).unwrap();
    let broken = root.join("Battle.net.config");
    std::fs::write(&broken, "invalid JSON fixture").unwrap();
    let sources: Vec<Arc<dyn LibrarySource>> = vec![
        Arc::new(GogSource::new(galaxy, Arc::new(EmptyRegistry))),
        Arc::new(EpicSource::new(manifests)),
        Arc::new(BattleNetSource::new(
            broken,
            root.join("absent.db"),
            Arc::new(EmptyRegistry),
        )),
    ];
    Arc::new(LibrarySourceRegistry::new(sources).unwrap())
}

async fn scan(coordinator: &ScanCoordinator, id: &str) -> ScanRunState {
    let run = coordinator
        .start_scan(&SourceInstanceId::new(id))
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let status = coordinator.status(&run.run_id).await.unwrap();
            if !matches!(status.state, ScanRunState::Queued | ScanRunState::Running) {
                return status.state;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap()
}

async fn exercise(root: &Path) {
    let registry = fixtures(root).await;
    let storage = paths(&root.join("data"));
    let mut database = Database::initialize(&storage).await.unwrap();
    let coordinator = ScanCoordinator::initialize(
        &database,
        registry.clone(),
        LibraryService::new(&database),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    // A broken adapter is registered normally and cannot poison independent scans.
    let (gog, epic, broken) = tokio::join!(
        scan(&coordinator, "gog-local"),
        scan(&coordinator, "epic-local"),
        scan(&coordinator, "battle-net-local")
    );
    assert_eq!(gog, ScanRunState::Completed);
    assert_eq!(epic, ScanRunState::Completed);
    assert_eq!(broken, ScanRunState::Failed);
    drop(coordinator);
    let page = LibraryStore::new(database.pool().clone())
        .page(LibraryPageRequest::new(0, 20).unwrap())
        .await
        .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].sources.len(), 2);
    let original = page.items[0].id.as_str().to_owned();
    let association: String =
        sqlx::query_scalar("SELECT id FROM game_sources WHERE source_instance_id='epic-local'")
            .fetch_one(database.pool())
            .await
            .unwrap();
    let split = IdentityStore::new(database.pool().clone())
        .split(&original, vec![association.clone()], page.revision)
        .await
        .unwrap();
    database.pool().close().await;
    database = Database::initialize(&storage).await.unwrap();
    let coordinator = ScanCoordinator::initialize(
        &database,
        registry,
        LibraryService::new(&database),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    assert_eq!(
        scan(&coordinator, "gog-local").await,
        ScanRunState::Completed
    );
    assert_eq!(
        scan(&coordinator, "epic-local").await,
        ScanRunState::Completed
    );
    drop(coordinator);
    let library = LibraryStore::new(database.pool().clone());
    let page = library
        .page(LibraryPageRequest::new(0, 20).unwrap())
        .await
        .unwrap();
    assert_eq!(
        page.total, 2,
        "restart and refreshed evidence must respect the split"
    );
    let identity = IdentityStore::new(database.pool().clone());
    identity
        .merge(vec![original.clone(), split], page.revision)
        .await
        .unwrap();
    identity
        .preferred(
            &original,
            Some(&association),
            library.revision().await.unwrap(),
        )
        .await
        .unwrap();
    database.pool().close().await;
    database = Database::initialize(&storage).await.unwrap();
    let page = LibraryStore::new(database.pool().clone())
        .page(LibraryPageRequest::new(0, 20).unwrap())
        .await
        .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].sources.len(), 2);
    assert_eq!(
        page.items[0].preferred_source_id.as_deref(),
        Some(association.as_str())
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM installations")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        2
    );
    database.pool().close().await;
}

#[tokio::test]
async fn adapter_scans_deduplicate_split_reopen_rescan_merge_and_isolate_failure() {
    let temp = tempfile::tempdir().unwrap();
    exercise(temp.path()).await;
}

#[tokio::test]
#[ignore = "creates a retained isolated portable dataset for the native Windows smoke test"]
async fn prepare_portable_smoke_dataset() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("phase-two-smoke-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    exercise(&root).await;
    std::fs::write(
        root.join("portable.txt"),
        "Isolated synthetic Phase 2 acceptance dataset",
    )
    .unwrap();
    println!("PORTABLE_SMOKE_ROOT={}", root.display());
}

#[derive(Default)]
struct CountingSink(u64);
#[async_trait]
impl ScanSink for CountingSink {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        self.0 += batch.into_observations().len() as u64;
        Ok(())
    }
}

#[tokio::test]
#[ignore = "read-only probes of installed local launchers; never contacts accounts or executes games"]
async fn real_machine_local_sources_readonly() {
    let sources: Vec<Arc<dyn LibrarySource>> = vec![
        Arc::new(GogSource::native()),
        Arc::new(EpicSource::native()),
        Arc::new(EaSource::native()),
        Arc::new(UbisoftSource::new(Arc::new(NativeRegistry))),
        Arc::new(BattleNetSource::native()),
    ];
    for source in sources {
        let availability = source.availability().await;
        println!("{} availability={availability:?}", source.instance_id());
        if matches!(
            availability,
            Ok(Availability::Available | Availability::Degraded { .. })
        ) {
            let mut sink = CountingSink::default();
            let result = tokio::time::timeout(
                Duration::from_secs(30),
                source.scan(&ScanContext::default(), &mut sink),
            )
            .await
            .unwrap();
            println!(
                "{} observations={} summary={result:?}",
                source.instance_id(),
                sink.0
            );
            assert!(result.is_ok(), "available source could not be scanned");
        }
    }
}
