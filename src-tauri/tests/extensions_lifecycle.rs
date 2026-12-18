use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::json;
use shadow_hub_lib::{
    application::{LibraryService, LibrarySnapshotService},
    domain::*,
    extensions::{
        adapters::Adapter,
        api::{Output, Request, Response},
        manifest::{Manifest, Permission},
        service::ExtensionService,
    },
    infrastructure::storage::StoragePaths,
    persistence::{Database, SnapshotStore},
    plugins::{AchievementProvider, LibrarySource, MetadataProvider, ScanSink},
};
use std::collections::BTreeMap;
#[path = "../examples/support/extension_fixtures.rs"]
mod examples;

struct Fixture {
    root: tempfile::TempDir,
    db: Database,
    service: ExtensionService,
}
impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let paths = StoragePaths {
            root: root.path().into(),
            database: root.path().join("library.db"),
            logs: root.path().join("logs"),
            backups: root.path().join("backups"),
            temp: root.path().join("temp"),
            webview: root.path().join("webview"),
        };
        std::fs::create_dir_all(&paths.backups).unwrap();
        let db = Database::initialize(&paths).await.unwrap();
        let service = ExtensionService::new(
            db.pool().clone(),
            root.path(),
            env!("CARGO_BIN_EXE_shadow-hub").into(),
        );
        Self { root, db, service }
    }
    fn package(
        &self,
        id: &str,
        capability: &str,
        permissions: &[&str],
        output: serde_json::Value,
        trap: bool,
    ) -> std::path::PathBuf {
        let bytes = serde_json::to_vec(&output).unwrap();
        let data: String = bytes.iter().map(|b| format!("\\{b:02x}")).collect();
        let instruction = if trap {
            "unreachable".to_owned()
        } else {
            format!("i64.const {}", (65536_u64 << 32) | bytes.len() as u64)
        };
        let wasm=wat::parse_str(format!(r#"(module (memory (export "memory") 2 128) (data (i32.const 65536) "{data}") (func (export "shadow_handle") (param i32) (result i64) {instruction}))"#)).unwrap();
        let package = json!({"formatVersion":1,"manifest":{"id":id,"name":"Synthetic fixture","version":"1.0.0","author":"SHADOW HUB","description":"No real game data","apiVersion":1,"runtime":"wasm32-v1","entrypoint":"extension.wasm","capabilities":[capability],"permissions":permissions,"compatibleGames":[{"sourceInstanceId":"ext-fixture-source","externalId":"demo"}],"configuration":{"label":"Non-secret label"}},"wasmBase64":STANDARD.encode(wasm)});
        let path = self.root.path().join(format!("{id}.shadowext"));
        std::fs::write(&path, serde_json::to_vec(&package).unwrap()).unwrap();
        path
    }
    async fn install(
        &self,
        id: &str,
        capability: &str,
        permissions: &[&str],
        output: serde_json::Value,
        trap: bool,
    ) -> Adapter {
        let path = self.package(id, capability, permissions, output, trap);
        let record = self.service.install(path, None).await.unwrap();
        let manifest = record.manifest().unwrap();
        self.service
            .configure(id, manifest.permissions, BTreeMap::new(), true, true)
            .await
            .unwrap();
        Adapter::new(self.service.clone(), &record).unwrap()
    }
}
fn page() -> serde_json::Value {
    json!({"result":{"kind":"source_page","items":[{"id":"demo","title":"Synthetic extension game"}],"nextCursor":null}})
}
#[tokio::test]
async fn install_grants_duplicate_update_remove_and_restart_are_safe() {
    let f = Fixture::new().await;
    let path = f.package(
        "ext-fixture",
        "library_source",
        &["source_observations"],
        page(),
        false,
    );
    let r = f.service.install(path.clone(), None).await.unwrap();
    assert!(!r.enabled);
    assert_eq!(r.grants_json, "[]");
    assert!(f.service.availability(&r.id).await.is_err());
    assert!(f
        .service
        .install(path.clone(), None)
        .await
        .unwrap_err()
        .contains("duplicate"));
    let grants = [Permission::SourceObservations].into();
    assert!(f
        .service
        .configure(&r.id, grants, BTreeMap::new(), true, false)
        .await
        .is_err());
    f.service
        .configure(
            &r.id,
            [Permission::SourceObservations].into(),
            BTreeMap::new(),
            true,
            true,
        )
        .await
        .unwrap();
    assert!(matches!(
        f.service
            .execute(&r.id, &r.package_hash, Request::SourcePage { cursor: None })
            .await
            .unwrap(),
        Output::SourcePage { .. }
    ));
    let reopened = ExtensionService::new(
        f.db.pool().clone(),
        f.root.path(),
        env!("CARGO_BIN_EXE_shadow-hub").into(),
    );
    assert!(reopened.availability(&r.id).await.is_ok());
    f.service
        .configure(&r.id, Default::default(), BTreeMap::new(), false, false)
        .await
        .unwrap();
    assert!(f
        .service
        .execute(&r.id, &r.package_hash, Request::SourcePage { cursor: None })
        .await
        .is_err());
    let updated = f.service.install(path, Some(r.id.clone())).await.unwrap();
    assert!(!updated.enabled);
    assert_eq!(updated.grants_json, "[]");
    assert!(updated.generation > r.generation);
    f.service.remove(&r.id).await.unwrap();
    assert!(f.service.list().await.unwrap().is_empty());
    f.service.shutdown().await;
}
#[tokio::test]
async fn invalid_outputs_and_traps_quarantine_without_affecting_other_extensions() {
    let f = Fixture::new().await;
    for (id, trap) in [("ext-invalid", false), ("ext-trap", true)] {
        let a = f
            .install(
                id,
                "library_source",
                &["source_observations"],
                json!({"sql":"DELETE FROM games"}),
                trap,
            )
            .await;
        for _ in 0..3 {
            assert!(f
                .service
                .execute(id, &a.hash, Request::SourcePage { cursor: None })
                .await
                .is_err());
        }
        let record = f
            .service
            .list()
            .await
            .unwrap()
            .into_iter()
            .find(|r| r.id == id)
            .unwrap();
        assert_eq!(record.failures, 3);
        assert_eq!(record.status, "quarantined");
        assert!(!record.enabled);
    }
    let good = f
        .install(
            "ext-good",
            "library_source",
            &["source_observations"],
            page(),
            false,
        )
        .await;
    assert!(f
        .service
        .execute(
            &good.manifest.id,
            &good.hash,
            Request::SourcePage { cursor: None }
        )
        .await
        .is_ok());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(f.db.pool())
            .await
            .unwrap(),
        0
    );
}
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
async fn source_trait_ingests_and_restore_retains_data_but_revokes_execution() {
    let f = Fixture::new().await;
    let a = f
        .install(
            "ext-fixture",
            "library_source",
            &["source_observations"],
            page(),
            false,
        )
        .await;
    let library = LibraryService::new(&f.db);
    library.register_source(&a).await.unwrap();
    let summary = LibrarySource::scan(&a, &ScanContext::default(), &mut Sink(library))
        .await
        .unwrap();
    assert_eq!(summary.observations, 1);
    assert!(matches!(
        a.launch_target(&SourceGameRef {
            source_instance_id: SourceInstanceId::new("ext-fixture-source"),
            source_game_id: "demo".into()
        }),
        Err(SourceError::UnsupportedOperation { .. })
    ));
    let snapshots = LibrarySnapshotService::new(&f.db);
    let json = snapshots.export_json().await.unwrap();
    assert!(snapshots.preview_json(&json).is_ok());
    let snapshot = serde_json::from_str(&json).unwrap();
    SnapshotStore::new(&f.db)
        .replace_with(&snapshot)
        .await
        .unwrap();
    let restored = &f.service.list().await.unwrap()[0];
    assert!(!restored.enabled);
    assert_eq!(restored.grants_json, "[]");
    assert_eq!(restored.status, "restored");
    f.service.remove(&a.manifest.id).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(f.db.pool())
            .await
            .unwrap(),
        1
    );
    let mut legacy: serde_json::Value = serde_json::from_str(&json).unwrap();
    legacy.as_object_mut().unwrap().remove("extensions");
    legacy["formatVersion"] = 8.into();
    legacy["dataset"]["schemaVersion"] = 9.into();
    assert!(snapshots.preview_json(&legacy.to_string()).is_ok());
}
#[tokio::test]
async fn metadata_and_achievement_contracts_keep_provenance_and_identity_boundaries() {
    let f = Fixture::new().await;
    let m=f.install("ext-metadata","metadata_provider",&["metadata_patches","selected_game"],json!({"result":{"kind":"metadata_patch","fields":{"title":"Fixture title","summary":null,"genres":["Synthetic"]}}}),false).await;
    let patch = MetadataProvider::fetch(&m, "fixture").await.unwrap();
    assert!(matches!(patch.title, FieldUpdate::Set(_)));
    assert_eq!(patch.fields["summary"], FieldUpdate::Clear);
    assert!(!patch.fields.contains_key("developers"));
    assert!(patch.identifiers.is_empty());
    let store = shadow_hub_lib::persistence::metadata::MetadataStore(f.db.pool().clone());
    let game_id = store.add_manual("User collection title").await.unwrap();
    let selected = store
        .choose_match(&game_id, "ext-metadata", Some("fixture"), true, None)
        .await
        .unwrap();
    let revision = store.details(&game_id).await.unwrap().revision;
    store
        .correct(
            &game_id,
            "summary",
            Some(r#""User-owned summary""#),
            revision,
        )
        .await
        .unwrap();
    store.apply(&selected, patch).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM metadata_values WHERE game_id=? AND field_name='summary'"
        )
        .bind(&game_id)
        .fetch_one(f.db.pool())
        .await
        .unwrap(),
        r#""User-owned summary""#
    );
    let a=f.install("ext-achievements","achievement_provider",&["achievement_evidence","selected_game"],json!({"result":{"kind":"achievements","complete":true,"items":[{"id":"sample","name":"Synthetic success","unlocked":true}]}}),false).await;
    let game = GameIdentity {
        canonical_id: CanonicalGameId::new("canonical"),
        sources: vec![SourceGameRef {
            source_instance_id: SourceInstanceId::new("ext-fixture-source"),
            source_game_id: "demo".into(),
        }],
        steam_app: None,
        identifiers: vec![],
    };
    assert!(a.supports(&game));
    assert_eq!(a.kind(), AchievementProviderKind::Local);
    assert!(matches!(
        AchievementProvider::fetch(&a, &game).await.unwrap(),
        AchievementFetchResult::Complete(_)
    ));
    let unrelated = GameIdentity {
        canonical_id: CanonicalGameId::new("other"),
        sources: vec![],
        steam_app: None,
        identifiers: vec![],
    };
    assert!(!a.supports(&unrelated));
    assert!(matches!(
        AchievementProvider::fetch(&a, &unrelated).await.unwrap(),
        AchievementFetchResult::Unsupported
    ));
}
#[tokio::test]
async fn corrupted_packages_fail_closed_and_storage_remains_scoped() {
    let f = Fixture::new().await;
    let a=f.install("ext-storage","library_source",&["source_observations","storage"],json!({"result":{"kind":"source_page","items":[],"nextCursor":null},"settings":{"label":"Synthetic"}}),false).await;
    f.service
        .execute(
            &a.manifest.id,
            &a.hash,
            Request::SourcePage { cursor: None },
        )
        .await
        .unwrap();
    assert_eq!(
        f.service.list().await.unwrap()[0].settings_json,
        r#"{"label":"Synthetic"}"#
    );
    std::fs::write(
        f.root
            .path()
            .join("extensions")
            .join(&a.hash)
            .join("package.shadowext"),
        b"corrupt",
    )
    .unwrap();
    assert!(f.service.availability(&a.manifest.id).await.is_err());
    assert!(Adapter::new(f.service.clone(), &f.service.list().await.unwrap()[0]).is_ok());
    // composition never executes or reads guest code
}
#[test]
fn output_boundary_rejects_identity_paths_network_and_undeclared_storage() {
    let manifest:Manifest=serde_json::from_value(json!({"id":"ext-fixture","name":"Fixture","version":"1.0.0","author":"Test","description":"Test","apiVersion":1,"runtime":"wasm32-v1","entrypoint":"extension.wasm","capabilities":["library_source"],"permissions":["source_observations"]})).unwrap();
    for output in [
        json!({"result":{"kind":"source_page","items":[{"id":"demo","title":"Game","installPath":"C:/secret"}]}}),
        json!({"result":{"kind":"metadata_patch","fields":{"identifiers":["steam:620"]}}}),
        json!({"result":{"kind":"source_page","items":[],"nextCursor":null},"settings":{"label":"x"}}),
        json!({"result":{"kind":"source_page","items":[{"id":"x","title":"A"},{"id":"x","title":"B"}]}}),
    ] {
        let result = serde_json::from_value::<Response>(output)
            .map_err(|e| e.to_string())
            .and_then(|r| r.validate(&Request::SourcePage { cursor: None }, &manifest));
        assert!(result.is_err());
    }
}

#[tokio::test]
async fn revocation_removal_cancellation_and_shutdown_discard_inflight_results() {
    for action in ["revoke", "remove", "cancel", "shutdown"] {
        let f = Fixture::new().await;
        let a = f
            .install(
                "ext-fixture",
                "library_source",
                &["source_observations"],
                page(),
                false,
            )
            .await;
        let service = f.service.clone();
        let hash = a.hash.clone();
        let task = tokio::spawn(async move {
            service
                .execute("ext-fixture", &hash, Request::SourcePage { cursor: None })
                .await
        });
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while !f.service.is_active("ext-fixture").await {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        // Duplicate dispatch must not grow the worker set.
        assert!(f
            .service
            .execute("ext-fixture", &a.hash, Request::SourcePage { cursor: None })
            .await
            .is_err());
        match action {
            "revoke" => f
                .service
                .configure(
                    "ext-fixture",
                    Default::default(),
                    BTreeMap::new(),
                    false,
                    false,
                )
                .await
                .unwrap(),
            "remove" => f.service.remove("ext-fixture").await.unwrap(),
            "cancel" => f.service.cancel("ext-fixture").await,
            _ => f.service.shutdown().await,
        }
        assert!(
            task.await.unwrap().is_err(),
            "{action} must revoke execution"
        );
        assert!(!f.service.is_active("ext-fixture").await);
    }
}

#[tokio::test]
async fn published_examples_run_through_real_workers_and_bounded_event_queue() {
    use shadow_hub_lib::extensions::{
        events::{Event, ExtensionEvents},
        manifest::Capability,
    };
    use shadow_hub_lib::persistence::achievements::AchievementStore;
    let f = Fixture::new().await;
    let mut adapters = Vec::new();
    for (name, bytes) in examples::packages() {
        let path = f.root.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        let record = f.service.install(path, None).await.unwrap();
        f.service
            .configure(
                &record.id,
                record.manifest().unwrap().permissions,
                BTreeMap::new(),
                true,
                true,
            )
            .await
            .unwrap();
        adapters.push(Adapter::new(f.service.clone(), &record).unwrap());
    }
    let source = adapters
        .iter()
        .find(|a| a.manifest.capabilities.contains(&Capability::LibrarySource))
        .unwrap();
    let library = LibraryService::new(&f.db);
    library.register_source(source).await.unwrap();
    LibrarySource::scan(source, &ScanContext::default(), &mut Sink(library))
        .await
        .unwrap();
    let meta = adapters
        .iter()
        .find(|a| {
            a.manifest
                .capabilities
                .contains(&Capability::MetadataProvider)
        })
        .unwrap();
    assert_eq!(
        MetadataProvider::search(meta, "Synthetic")
            .await
            .unwrap()
            .len(),
        1
    );
    let patch = MetadataProvider::fetch(meta, "demo").await.unwrap();
    assert!(patch.fields.contains_key("summary"));
    let game_id = sqlx::query_scalar::<_, String>("SELECT id FROM games LIMIT 1")
        .fetch_one(f.db.pool())
        .await
        .unwrap();
    let identity = AchievementStore::new(f.db.pool().clone())
        .game_identity(&game_id)
        .await
        .unwrap();
    let local = adapters
        .iter()
        .find(|a| {
            a.manifest
                .capabilities
                .contains(&Capability::ContextActions)
        })
        .unwrap();
    let result = f
        .service
        .execute(
            &local.manifest.id,
            &local.hash,
            Request::ContextAction {
                action_id: "inspect-fixture".into(),
                game: local.selected(&identity).unwrap(),
            },
        )
        .await
        .unwrap();
    assert!(matches!(result, Output::ActionResult { .. }));
    let events = ExtensionEvents::start(
        f.service.clone(),
        AchievementStore::new(f.db.pool().clone()),
        adapters,
    );
    assert!(events.publish(Event::ApplicationStarted));
    tokio::time::timeout(std::time::Duration::from_secs(4), async {
        loop {
            if f.service
                .list()
                .await
                .unwrap()
                .iter()
                .any(|r| r.settings_json.contains("Synthetic event received"))
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let rejected = (0..1000)
        .filter(|_| !events.publish(Event::ApplicationStarted))
        .count();
    assert!(rejected > 900);
    events.shutdown().await;
    f.service.shutdown().await;
}

#[tokio::test]
async fn extension_scan_has_a_real_five_thousand_observation_bound() {
    let f = Fixture::new().await;
    let mut routes: Vec<(String, serde_json::Value)> = Vec::new();
    for page_index in 1..50 {
        routes.push((format!("p{page_index:02}"),json!({"result":{"kind":"source_page","items":(page_index*100..page_index*100+100).map(|n|json!({"id":format!("g{n}"),"title":format!("Fixture {n}")})).collect::<Vec<_>>(),"nextCursor":format!("p{:02}",page_index+1)}})));
    }
    routes.push(("source_page".into(),json!({"result":{"kind":"source_page","items":(0..100).map(|n|json!({"id":format!("g{n}"),"title":format!("Fixture {n}")})).collect::<Vec<_>>(),"nextCursor":"p01"}})));
    let refs: Vec<_> = routes
        .iter()
        .map(|(key, value)| (key.as_str(), value.clone()))
        .collect();
    let path = f.package(
        "ext-large",
        "library_source",
        &["source_observations"],
        page(),
        false,
    );
    let mut package: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    package["wasmBase64"] = STANDARD.encode(examples::module(&refs)).into();
    std::fs::write(&path, serde_json::to_vec(&package).unwrap()).unwrap();
    let record = f.service.install(path, None).await.unwrap();
    f.service
        .configure(
            &record.id,
            record.manifest().unwrap().permissions,
            BTreeMap::new(),
            true,
            true,
        )
        .await
        .unwrap();
    let adapter = Adapter::new(f.service.clone(), &record).unwrap();
    let library = LibraryService::new(&f.db);
    library.register_source(&adapter).await.unwrap();
    let start = std::time::Instant::now();
    let result = LibrarySource::scan(&adapter, &ScanContext::default(), &mut Sink(library))
        .await
        .unwrap();
    assert_eq!(result.observations, 5000);
    assert_eq!(result.batches, 50);
    assert!(matches!(result.completion, ScanCompletion::Partial { .. }));
    println!(
        "5000 extension observations / 50 real workers: {:?}",
        start.elapsed()
    );
}

#[tokio::test]
async fn manual_merge_split_remain_stable_after_extension_rescan() {
    use shadow_hub_lib::persistence::identity::IdentityStore;
    let f = Fixture::new().await;
    let library = LibraryService::new(&f.db);
    let a = f
        .install(
            "ext-first",
            "library_source",
            &["source_observations"],
            page(),
            false,
        )
        .await;
    let b = f
        .install(
            "ext-second",
            "library_source",
            &["source_observations"],
            page(),
            false,
        )
        .await;
    for source in [&a, &b] {
        library.register_source(source).await.unwrap();
        LibrarySource::scan(source, &ScanContext::default(), &mut Sink(library.clone()))
            .await
            .unwrap();
    }
    let games = sqlx::query_scalar::<_, String>("SELECT id FROM games ORDER BY id")
        .fetch_all(f.db.pool())
        .await
        .unwrap();
    assert_eq!(games.len(), 2);
    let identity = IdentityStore::new(f.db.pool().clone());
    let merged = identity
        .merge(games, library.revision().await.unwrap())
        .await
        .unwrap();
    let association = sqlx::query_scalar::<_, String>(
        "SELECT id FROM game_sources WHERE source_instance_id='ext-first-source'",
    )
    .fetch_one(f.db.pool())
    .await
    .unwrap();
    identity
        .split(
            &merged,
            vec![association],
            library.revision().await.unwrap(),
        )
        .await
        .unwrap();
    for source in [&a, &b] {
        LibrarySource::scan(source, &ScanContext::default(), &mut Sink(library.clone()))
            .await
            .unwrap();
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(f.db.pool())
            .await
            .unwrap(),
        2
    );
}
