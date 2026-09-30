//! Opt-in release-worker acceptance. Only synthetic data under a fresh target leaf.
#[path = "../examples/support/extension_fixtures.rs"]
mod examples;
use shadow_hub_lib::{
    application::LibraryService,
    domain::*,
    extensions::{
        adapters::Adapter,
        api::{Output, Request},
        manifest::Capability,
        service::ExtensionService,
    },
    infrastructure::storage::StoragePaths,
    persistence::{achievements::AchievementStore, metadata::MetadataStore, Database},
    plugins::{AchievementProvider, LibrarySource, MetadataProvider, ScanSink},
};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{atomic::AtomicBool, Arc},
};
struct Sink(LibraryService);
#[async_trait::async_trait]
impl ScanSink for Sink {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        self.0
            .ingest_batch(batch)
            .await
            .map(|_| ())
            .map_err(|_| ScanSinkError::Closed)
    }
}
#[tokio::test]
#[ignore = "uses built release executable and retains an isolated synthetic portable dataset for Windows acceptance"]
async fn release_extensions_execute_persist_and_reopen() {
    let crate_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = crate_root
        .join("target")
        .join(format!("phase-nine-smoke-Ω {}", uuid::Uuid::new_v4()));
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let executable = root.join("shadow-hub.exe");
    std::fs::copy(
        crate_root.join("target/release/shadow-hub.exe"),
        &executable,
    )
    .unwrap();
    std::fs::write(
        root.join("portable.txt"),
        "Isolated Phase 9 synthetic extensions only",
    )
    .unwrap();
    let paths = StoragePaths {
        root: data.clone(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let db = Database::initialize(&paths).await.unwrap();
    let service = ExtensionService::new(db.pool().clone(), &data, executable.clone());
    let mut adapters = Vec::new();
    for (name, bytes) in examples::packages() {
        let package = root.join(name);
        std::fs::write(&package, bytes).unwrap();
        let record = service.install(package, None).await.unwrap();
        assert!(service.availability(&record.id).await.is_err());
        service
            .configure(
                &record.id,
                record.manifest().unwrap().permissions,
                BTreeMap::new(),
                true,
                true,
            )
            .await
            .unwrap();
        adapters.push(Adapter::new(service.clone(), &record).unwrap());
    }
    let source = adapters
        .iter()
        .find(|a| a.manifest.capabilities.contains(&Capability::LibrarySource))
        .unwrap();
    let library = LibraryService::new(&db);
    library.register_source(source).await.unwrap();
    assert_eq!(
        LibrarySource::scan(source, &ScanContext::default(), &mut Sink(library))
            .await
            .unwrap()
            .observations,
        1
    );
    let game = sqlx::query_scalar::<_, String>("SELECT id FROM games")
        .fetch_one(db.pool())
        .await
        .unwrap();
    let metadata = adapters
        .iter()
        .find(|a| {
            a.manifest
                .capabilities
                .contains(&Capability::MetadataProvider)
        })
        .unwrap();
    assert_eq!(
        MetadataProvider::search(metadata, "Synthetic")
            .await
            .unwrap()
            .len(),
        1
    );
    let store = MetadataStore(db.pool().clone());
    let selected = store
        .choose_match(&game, &metadata.manifest.id, Some("demo"), true, None)
        .await
        .unwrap();
    store
        .apply(
            &selected,
            MetadataProvider::fetch(metadata, "demo").await.unwrap(),
        )
        .await
        .unwrap();
    let achievement = adapters
        .iter()
        .find(|a| {
            a.manifest
                .capabilities
                .contains(&Capability::AchievementProvider)
        })
        .unwrap();
    let achievements = AchievementStore::new(db.pool().clone());
    achievements
        .register_provider(
            &achievement.manifest.id,
            &achievement.manifest.name,
            AchievementProviderKind::Local,
            1,
        )
        .await
        .unwrap();
    let identity = achievements.game_identity(&game).await.unwrap();
    let result = achievement
        .refresh(
            &identity,
            &AchievementRefreshContext::new(Arc::new(AtomicBool::new(false))),
        )
        .await
        .unwrap();
    let AchievementRefreshResult::Complete(snapshot) = result else {
        panic!("expected complete synthetic evidence")
    };
    achievements
        .apply(
            &game,
            &achievement.manifest.id,
            AchievementProviderKind::Local,
            &snapshot,
            true,
            None,
        )
        .await
        .unwrap();
    achievements
        .set_preference(&game, Some(&achievement.manifest.id), 2)
        .await
        .unwrap();
    assert!(matches!(
        service
            .execute(
                &achievement.manifest.id,
                &achievement.hash,
                Request::ContextAction {
                    action_id: "inspect-fixture".into(),
                    game: achievement.selected(&identity).unwrap()
                }
            )
            .await
            .unwrap(),
        Output::ActionResult { .. }
    ));
    service.shutdown().await;
    db.pool().close().await;
    let reopened = Database::initialize(&paths).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM achievement_observations WHERE unlock_state='unlocked'"
        )
        .fetch_one(reopened.pool())
        .await
        .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM extension_settings WHERE enabled=1")
            .fetch_one(reopened.pool())
            .await
            .unwrap(),
        3
    );
    let service = ExtensionService::new(reopened.pool().clone(), &data, executable);
    assert!(service.availability("ext-example-source").await.is_ok());
    reopened.pool().close().await;
    println!("PORTABLE_SMOKE_ROOT={}", root.display());
}

#[test]
#[ignore = "runs only the repository-built eight-second harmless probe as a deliberately nonresponsive worker"]
fn supervised_deadline_and_cancellation_reap_a_nonresponsive_process() {
    use shadow_hub_lib::extensions::runtime::{supervised, WorkerRequest};
    let executable = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target/debug/examples/shadow_hub_probe.exe");
    let request = || WorkerRequest {
        wasm: String::new(),
        input: "{}".into(),
        validate_only: false,
    };
    let start = std::time::Instant::now();
    assert_eq!(
        supervised(&executable, request(), Arc::new(AtomicBool::new(false))).unwrap_err(),
        "execution_timeout"
    );
    assert!(start.elapsed() < std::time::Duration::from_secs(5));
    let cancel = Arc::new(AtomicBool::new(false));
    let signal = cancel.clone();
    let trigger = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(80));
        signal.store(true, std::sync::atomic::Ordering::Release);
    });
    assert_eq!(
        supervised(&executable, request(), cancel).unwrap_err(),
        "cancelled"
    );
    trigger.join().unwrap();
}

#[tokio::test]
#[ignore = "requires an explicitly prepared Windows junction fixture in SHADOW_EXTENSION_REPARSE_TEST"]
async fn junction_package_path_is_denied() {
    let path = PathBuf::from(
        std::env::var_os("SHADOW_EXTENSION_REPARSE_TEST").expect("explicit junction fixture"),
    );
    assert!(path.exists());
    assert_eq!(
        shadow_hub_lib::extensions::service::reject_links(&path).unwrap_err(),
        "linked_path_denied"
    );
}
