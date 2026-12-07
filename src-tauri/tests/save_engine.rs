#![cfg(windows)]
use shadow_hub_lib::{
    application::LibrarySnapshotService,
    infrastructure::storage::StoragePaths,
    persistence::{Database, SnapshotStore},
    saves::{
        batch::Change,
        discovery::{Definition, KnownRoots, SaveDiscovery},
        model::*,
        service::{RootInput, SaveEngine},
    },
};
use std::{collections::BTreeMap, path::Path};
async fn fixture(root: &Path) -> Database {
    std::fs::create_dir_all(root.join("backups")).unwrap();
    let p = StoragePaths {
        root: root.into(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    let db = Database::initialize(&p).await.unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES('game','Synthetic Save Game','synthetic',1,1);INSERT INTO source_instances VALUES('source','fixture','Fixture',1,1,1);INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('association','game','source','fixture','owned',1,1)").execute(db.pool()).await.unwrap();
    db
}
async fn profile(engine: &SaveEngine, path: &Path) -> String {
    engine
        .create_profile(
            "game".into(),
            Some("association".into()),
            "Character Ω".into(),
            vec![RootInput {
                path: path.into(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
        .unwrap()
}
#[tokio::test]
async fn verified_import_remaps_roots_preserves_live_saves_and_restores_through_existing_engine() {
    let temp = tempfile::tempdir().unwrap();
    let mut fixtures = vec![];
    for pc in ["A", "B"] {
        let data = temp.path().join(pc).join("data");
        let root = temp.path().join(pc).join("Synthetic saves Ω");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("slot.sav"), pc.as_bytes()).unwrap();
        let db = fixture(&data).await;
        let engine = SaveEngine::new(db.pool().clone(), &data);
        let profile = profile(&engine, &root).await;
        fixtures.push((db, engine, profile, root));
    }
    let (_, a, pa, _) = &fixtures[0];
    let (db, b, pb, root) = &fixtures[1];
    let snapshot = a
        .backup(pa.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    let manifest = a.manifest(&snapshot).await.unwrap();
    let roots = b.store.roots(pb).await.unwrap();
    let mapping = BTreeMap::from([(manifest.files[0].root_id.clone(), roots[0].id.clone())]);
    let mut bytes = BTreeMap::new();
    bytes.insert(
        manifest.files[0].hash.clone(),
        a.verified_content(&snapshot, &manifest.files[0].hash)
            .await
            .unwrap(),
    );
    let imported_id = id();
    let imported = b
        .import_verified(
            pb.clone(),
            imported_id.clone(),
            manifest.clone(),
            mapping.clone(),
            bytes,
        )
        .await
        .unwrap();
    assert_eq!(std::fs::read(root.join("slot.sav")).unwrap(), b"B");
    assert_eq!(b.manifest(&imported).await.unwrap().profile_id, *pb);
    assert_eq!(
        b.import_verified(
            pb.clone(),
            imported_id.clone(),
            manifest.clone(),
            mapping.clone(),
            BTreeMap::new()
        )
        .await
        .unwrap(),
        imported_id
    );
    assert!(b
        .import_verified(
            pb.clone(),
            id(),
            manifest.clone(),
            mapping.clone(),
            BTreeMap::new()
        )
        .await
        .is_err());
    let mut invalid = manifest;
    invalid.files[0].path = "../escape".into();
    assert!(b
        .import_verified(pb.clone(), id(), invalid, mapping, BTreeMap::new())
        .await
        .is_err());
    assert!(b.restore(imported.clone(), false).await.is_err());
    b.restore(imported, true).await.unwrap();
    assert_eq!(std::fs::read(root.join("slot.sav")).unwrap(), b"A");
    // Cloud identity and queue are never exported or cloned by library replacement.
    sqlx::query("INSERT INTO cloud_account VALUES(1,'http://127.0.0.1:8787','opaque-account','unique-device','keychain-reference',1,1)").execute(db.pool()).await.unwrap();
    sqlx::query(
        "INSERT INTO cloud_bindings(profile_id,remote_profile_id,root_map_json) VALUES(?,?,'{}')",
    )
    .bind(pb)
    .bind(id())
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO cloud_jobs(profile_id,id,action,created_at,updated_at) VALUES(?,?,'sync',1,1)",
    )
    .bind(pb)
    .bind(id())
    .execute(db.pool())
    .await
    .unwrap();
    let exported = LibrarySnapshotService::new(db).export_json().await.unwrap();
    assert!(
        !exported.contains("unique-device")
            && !exported.contains("keychain-reference")
            && !exported.contains("opaque-account")
    );
    LibrarySnapshotService::new(db)
        .preview_json(&exported)
        .unwrap();
    let portable = SnapshotStore::new(db).export().await.unwrap();
    SnapshotStore::new(db)
        .replace_with(&portable)
        .await
        .unwrap();
    for statement in [
        "SELECT count(*) FROM cloud_account",
        "SELECT count(*) FROM cloud_bindings",
        "SELECT count(*) FROM cloud_jobs",
    ] {
        let count: i64 = sqlx::query_scalar(statement)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
    }
}
#[tokio::test]
async fn snapshot_history_restore_safety_restart_and_json_without_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("Synthetic saves");
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"first private save bytes").unwrap();
    let db = fixture(&data).await;
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let profile = profile(&engine, &saves).await;
    let first = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    assert!(engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .is_none());
    std::fs::write(&file, b"second").unwrap();
    std::fs::write(saves.join("added.sav"), b"added").unwrap();
    let second = engine
        .backup(profile.clone(), "post_session")
        .await
        .unwrap();
    assert_eq!(second.changed_files, 2);
    let job = engine.restore(first.clone(), true).await.unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"first private save bytes");
    assert!(!saves.join("added.sav").exists());
    let view = engine.view(Some("game")).await.unwrap();
    assert_eq!(view.profiles[0].history.len(), 3);
    assert_eq!(view.jobs[0].state, "completed");
    assert_eq!(view.jobs[0].id, job);
    let reopened = SaveEngine::new(db.pool().clone(), &data);
    let m = reopened.manifest(&first).await.unwrap();
    let mut content = reopened
        .verified_content(&first, &m.files[0].hash)
        .await
        .unwrap();
    let mut read = Vec::new();
    std::io::Read::read_to_end(&mut content, &mut read).unwrap();
    assert_eq!(read, b"first private save bytes");
    drop(content);
    assert!(reopened
        .verified_content(&first, "../../outside")
        .await
        .is_err());
    assert!(reopened.view(None).await.unwrap().stored_bytes.unwrap() > 0);
    reopened.verify(first).await.unwrap();
    assert_eq!(
        reopened.view(None).await.unwrap().profiles[0].history.len(),
        3
    );
    let json = LibrarySnapshotService::new(&db)
        .export_json()
        .await
        .unwrap();
    assert!(!json.contains("first private save bytes"));
    LibrarySnapshotService::new(&db)
        .preview_json(&json)
        .unwrap();
    let snapshot = SnapshotStore::new(&db).export().await.unwrap();
    SnapshotStore::new(&db)
        .replace_with(&snapshot)
        .await
        .unwrap();
    assert!(!engine.view(None).await.unwrap().profiles[0].profile.active);
    assert!(engine.backup(profile, "manual").await.is_err());
}
#[tokio::test]
async fn retention_preserves_pins_manual_safety_and_last_valid_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"a").unwrap();
    let db = fixture(&data).await;
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let profile = profile(&engine, &saves).await;
    engine
        .configure(Settings {
            keep_latest: 2,
            daily_days: 0,
            ..Default::default()
        })
        .await
        .unwrap();
    let manual = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    let mut pin = String::new();
    for i in 0..6 {
        std::fs::write(&file, format!("version {i}")).unwrap();
        let id = engine
            .backup(profile.clone(), "post_session")
            .await
            .unwrap()
            .snapshot_id
            .unwrap();
        if i == 0 {
            engine.pin(&id, true).await.unwrap();
            pin = id;
        }
    }
    let history = engine.store.history(&profile).await.unwrap();
    assert!(history.iter().any(|s| s.state == "pruned"));
    assert_eq!(
        engine.store.snapshot(&manual).await.unwrap().state,
        "available"
    );
    assert_eq!(
        engine.store.snapshot(&pin).await.unwrap().state,
        "available"
    );
    engine.verify(pin).await.unwrap();
}
#[tokio::test]
async fn named_multiple_roots_quota_and_corruption_are_isolated() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"a").unwrap();
    let other = saves.join("other.sav");
    std::fs::write(&other, b"b").unwrap();
    let db = fixture(&data).await;
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let p = engine
        .create_profile(
            "game".into(),
            None,
            "Multiple".into(),
            vec![
                RootInput {
                    path: file.clone(),
                    filters: Filters::default(),
                },
                RootInput {
                    path: other,
                    filters: Filters::default(),
                },
            ],
            true,
        )
        .await
        .unwrap();
    let id = engine
        .backup(p.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    let m = engine.manifest(&id).await.unwrap();
    assert_eq!(m.files.len(), 2);
    std::fs::write(
        data.join("saves/snapshots")
            .join(&id)
            .join(&m.files[0].hash),
        b"corrupt",
    )
    .unwrap();
    assert!(engine.verify(id.clone()).await.is_err());
    assert!(engine.restore(id, true).await.is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"a");
    engine
        .configure(Settings {
            cap_bytes: Some(1048576),
            ..Default::default()
        })
        .await
        .unwrap();
    std::fs::write(&file, vec![1; 1048576]).unwrap();
    assert!(engine
        .backup(p, "manual")
        .await
        .unwrap_err()
        .contains("cap_reached"));
}
#[test]
fn declarative_discovery_is_scoped_bounded_and_requires_exact_identity() {
    let temp = tempfile::tempdir().unwrap();
    let base = temp.path().join("Documents");
    let data = temp.path().join("data");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir_all(base.join("Synthetic/alpha")).unwrap();
    std::fs::create_dir_all(base.join("Synthetic/beta")).unwrap();
    let d=Definition::parse(r#"{"version":1,"id":"synthetic","gameId":"game","source":null,"roots":[{"base":"documents","relative":"Synthetic/*","profile":"default","filters":{"extensions":[".sav"],"include":[],"exclude":[]}}]}"#).unwrap();
    let provider = KnownRoots(BTreeMap::from([("documents".into(), vec![base])]));
    let found = provider.discover(&d, &data).unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].profile, "alpha");
    assert!(found.iter().all(|c| c.available));
    let mut bad = d;
    bad.roots[0].relative = "../escape".into();
    assert!(bad.validate().is_err());
    bad.roots[0].relative = "*".into();
    assert!(bad.validate().is_err());
}

#[tokio::test]
async fn deletion_rename_profiles_and_identity_changes_preserve_history() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"one").unwrap();
    let db = fixture(&data).await;
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let p = profile(&engine, &saves).await;
    let first = engine
        .backup(p.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    std::fs::rename(&file, saves.join("renamed.sav")).unwrap();
    assert_eq!(
        engine
            .backup(p.clone(), "manual")
            .await
            .unwrap()
            .changed_files,
        2
    );
    std::fs::remove_file(saves.join("renamed.sav")).unwrap();
    assert_eq!(
        engine
            .backup(p.clone(), "manual")
            .await
            .unwrap()
            .changed_files,
        1
    );
    engine.restore(first.clone(), true).await.unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"one");
    sqlx::raw_sql("INSERT INTO games VALUES('other','Other','other',1,1);INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('other-association','other','source','other','owned',1,1)").execute(db.pool()).await.unwrap();
    let identities = shadow_hub_lib::persistence::identity::IdentityStore::new(db.pool().clone());
    let merged = identities
        .merge(vec!["other".into(), "game".into()], 0)
        .await
        .unwrap();
    assert_eq!(engine.store.profile(&p).await.unwrap().game_id, merged);
    assert_eq!(engine.manifest(&first).await.unwrap().game_id, "game");
    let split = identities
        .split(&merged, vec!["association".into()], 1)
        .await
        .unwrap();
    assert_eq!(engine.store.profile(&p).await.unwrap().game_id, split);
    assert!(!engine.store.profile(&p).await.unwrap().active);
    assert!(engine.manifest(&first).await.is_ok());
}

#[tokio::test]
async fn single_missing_file_is_a_deletion_not_a_missing_drive_and_can_be_restored() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"one").unwrap();
    let db = fixture(&data).await;
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let p = profile(&engine, &file).await;
    let first = engine
        .backup(p.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    std::fs::remove_file(&file).unwrap();
    assert_eq!(engine.backup(p, "manual").await.unwrap().changed_files, 1);
    engine.restore(first, true).await.unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"one");
}

#[test]
fn steam_convention_inspects_only_exact_app_remote_paths_in_synthetic_userdata() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let root = temp.path().join("userdata");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir_all(root.join("100/42/remote")).unwrap();
    std::fs::create_dir_all(root.join("200/42/remote")).unwrap();
    std::fs::create_dir_all(root.join("100/999/remote")).unwrap();
    let result = shadow_hub_lib::sources::steam::save_locations::discover_userdata(
        &root,
        &["42".into()],
        &data,
    )
    .unwrap();
    assert_eq!(result.len(), 2);
    assert!(result.iter().all(|c| c.path.ends_with("42/remote")));
    assert_ne!(result[0].profile, result[1].profile);
}

#[tokio::test]
#[ignore = "build release and harmless probe first; creates only an isolated synthetic portable dataset"]
async fn portable_real_process_save_acceptance() {
    use shadow_hub_lib::{
        application::{
            launch_service::LaunchService, LibraryService, ScanCoordinator, ScanCoordinatorConfig,
        },
        domain::*,
        infrastructure::launch::{NativeLauncher, NativeProcesses},
        persistence::LibraryStore,
        plugins::LibrarySourceRegistry,
        sources::folder::FolderSource,
    };
    use std::{sync::Arc, time::Duration};
    let crate_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = crate_root
        .join("target")
        .join(format!("phase-eleven-smoke-Ω {}", id()));
    let data = root.join("data");
    let install = root.join("Synthetic helper");
    let saves = root.join("Synthetic saves");
    std::fs::create_dir_all(&install).unwrap();
    std::fs::create_dir(&saves).unwrap();
    std::fs::copy(
        crate_root.join("target/debug/examples/shadow_hub_probe.exe"),
        install.join("Harmless probe.exe"),
    )
    .unwrap();
    std::fs::copy(
        crate_root.join("target/release/shadow-hub.exe"),
        root.join("shadow-hub.exe"),
    )
    .unwrap();
    std::fs::write(
        root.join("portable.txt"),
        "Isolated Phase 11 synthetic acceptance",
    )
    .unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"first").unwrap();
    let db = fixture(&data).await;
    let registry = Arc::new(
        LibrarySourceRegistry::new([Arc::new(FolderSource::with_database(db.pool().clone()))
            as Arc<dyn shadow_hub_lib::plugins::LibrarySource>])
        .unwrap(),
    );
    let scans = ScanCoordinator::initialize(
        &db,
        registry.clone(),
        LibraryService::new(&db),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    LibraryStore::new(db.pool().clone())
        .ingest_batch(
            ScanContext::default()
                .batch(vec![ScanObservation {
                    game: SourceGameRef {
                        source_instance_id: "folder-local".into(),
                        source_game_id: install.to_str().unwrap().into(),
                    },
                    title: Some("Synthetic Save Acceptance".into()),
                    identifiers: vec![],
                    reported_playtime_ms: None,
                    reported_last_played_at: None,
                    ownership: OwnershipState::Owned,
                    installations: vec![InstallationObservation {
                        location_key: "local".into(),
                        state: InstallationState::Installed,
                        install_path: Some(install.clone()),
                    }],
                }])
                .unwrap(),
        )
        .await
        .unwrap();
    let (game, association): (String, String) = sqlx::query_as(
        "SELECT game_id,id FROM game_sources WHERE source_instance_id='folder-local'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO source_scan_paths VALUES('folder-local',?)")
        .bind(install.to_str().unwrap())
        .execute(db.pool())
        .await
        .unwrap();
    let launches = LaunchService::new(
        db.pool().clone(),
        registry,
        Arc::new(NativeLauncher),
        Arc::new(NativeProcesses),
        scans.clone(),
    )
    .await
    .unwrap();
    let mut completion = launches.subscribe_completed_sessions();
    let engine = SaveEngine::new(db.pool().clone(), &data).with_runtime(launches.clone(), scans);
    let p = engine
        .create_profile(
            game.clone(),
            Some(association),
            "Synthetic character".into(),
            vec![RootInput {
                path: saves.clone(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
        .unwrap();
    let one = engine
        .backup(p.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    std::fs::write(&file, b"second").unwrap();
    engine.backup(p.clone(), "manual").await.unwrap();
    engine.restore(one, true).await.unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"first");
    assert!(engine
        .store
        .history(&p)
        .await
        .unwrap()
        .iter()
        .any(|s| s.reason == "pre_restore"));
    std::fs::write(&file, b"post-session version").unwrap();
    let mut count = 0;
    for pass in 0..2 {
        launches.launch(&game, None).await.unwrap();
        assert!(engine.backup(p.clone(), "manual").await.is_err());
        let mut saw_running = false;
        for _ in 0..10 {
            tokio::time::sleep(Duration::from_secs(2)).await;
            launches.poll().await.unwrap();
            let state = launches.statuses().await[0].state.clone();
            saw_running |= state == "running";
            if state == "completed" {
                break;
            }
        }
        assert!(saw_running);
        assert_eq!(launches.statuses().await[0].state, "completed");
        let completed = tokio::time::timeout(Duration::from_secs(1), completion.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(completed, game);
        engine.post_session(&completed).await.unwrap();
        let current = engine.store.history(&p).await.unwrap().len();
        if pass == 0 {
            count = current;
        } else {
            assert_eq!(
                current, count,
                "unchanged session must not duplicate snapshots"
            );
        }
    }
    engine
        .configure(Settings {
            keep_latest: 2,
            daily_days: 0,
            ..Default::default()
        })
        .await
        .unwrap();
    let mut latest = String::new();
    for i in 0..5 {
        std::fs::write(&file, format!("retention version {i}")).unwrap();
        latest = engine
            .backup(p.clone(), "external")
            .await
            .unwrap()
            .snapshot_id
            .unwrap();
        if i == 0 {
            engine.pin(&latest, true).await.unwrap();
        }
    }
    assert!(engine
        .store
        .history(&p)
        .await
        .unwrap()
        .iter()
        .any(|s| s.state == "pruned"));
    let old = engine
        .store
        .history(&p)
        .await
        .unwrap()
        .into_iter()
        .find(|s| s.reason == "manual")
        .unwrap();
    let manifest = engine.manifest(&old.id).await.unwrap();
    std::fs::write(
        data.join("saves/snapshots")
            .join(&old.id)
            .join(&manifest.files[0].hash),
        b"synthetic corruption",
    )
    .unwrap();
    assert!(engine.verify(old.id).await.is_err());
    engine.verify(latest).await.unwrap();
    engine.shutdown().await;
    launches.shutdown().await.unwrap();
    let expected = engine.store.history(&p).await.unwrap().len();
    db.pool().close().await;
    let paths = StoragePaths {
        root: data.clone(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    };
    let reopened = Database::initialize(&paths).await.unwrap();
    let after = SaveEngine::new(reopened.pool().clone(), &data);
    assert_eq!(after.store.history(&p).await.unwrap().len(), expected);
    assert_eq!(std::fs::read(&file).unwrap(), b"retention version 4");
    reopened.pool().close().await;
    println!("PHASE_ELEVEN_PORTABLE_ROOT={} snapshots={} helper_sessions=2 unchanged_suppression=true restore_bytes=true retention=true corruption_isolated=true",root.display(),expected);
}

#[tokio::test]
async fn whole_pc_restore_previews_rolls_back_a_failure_part_way_and_undoes() {
    use std::os::windows::fs::OpenOptionsExt;
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let db = fixture(&data).await;
    sqlx::raw_sql("INSERT INTO games VALUES('game-b','Beta Save Game','beta',1,1);INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('association-b','game-b','source','fixture-b','owned',1,1)").execute(db.pool()).await.unwrap();
    let engine = SaveEngine::new(db.pool().clone(), &data);
    let (root_a, root_b) = (temp.path().join("A saves"), temp.path().join("B saves"));
    for root in [&root_a, &root_b] {
        std::fs::create_dir_all(root).unwrap();
    }
    let write = |a: &str, b: &str| {
        std::fs::write(root_a.join("slot.sav"), a).unwrap();
        std::fs::write(root_b.join("slot.sav"), b).unwrap();
    };
    let read = |root: &Path| std::fs::read_to_string(root.join("slot.sav")).unwrap();
    let pa = profile(&engine, &root_a).await;
    let pb = engine
        .create_profile(
            "game-b".into(),
            Some("association-b".into()),
            "Beta".into(),
            vec![RootInput {
                path: root_b.clone(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
        .unwrap();
    let pause = || tokio::time::sleep(std::time::Duration::from_millis(20));
    let now = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    };
    let before_any = now();
    pause().await;
    write("a1", "b1");
    for p in [&pa, &pb] {
        engine.backup(p.clone(), "manual").await.unwrap();
    }
    pause().await;
    let at = now();
    pause().await;
    write("a2", "b2");
    for p in [&pa, &pb] {
        engine.backup(p.clone(), "manual").await.unwrap();
    }
    write("a3", "b2");

    // Preview: both games would go back to their first version; nothing changes.
    let preview = engine.restore_at_preview(at).await.unwrap();
    assert_eq!(preview.len(), 2);
    assert!(preview.iter().all(|i| i.change == Change::Change));
    // F36: A has unsaved changes since its newest version; B does not.
    let mut changed: Vec<_> = preview
        .iter()
        .map(|i| (i.game_title.as_str(), i.live_changed))
        .collect();
    changed.sort();
    assert_eq!(
        changed,
        [("Beta Save Game", false), ("Synthetic Save Game", true)]
    );
    assert_eq!((read(&root_a), read(&root_b)), ("a3".into(), "b2".into()));
    let early = engine.restore_at_preview(before_any).await.unwrap();
    assert!(early.iter().all(|i| i.change == Change::NoVersion));
    assert_eq!(
        engine.restore_at(before_any, true).await.unwrap_err(),
        "save_restore_nothing_to_change"
    );
    assert_eq!(
        engine.restore_at(at, false).await.unwrap_err(),
        "save_restore_confirmation_required"
    );

    // A failure part-way: the second game's save is held open by another
    // program. The first game, already restored, is put back automatically.
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ: readable, but not replaceable
        .open(root_a.join("slot.sav"))
        .unwrap();
    let failed = engine.restore_at(at, true).await.unwrap();
    drop(lock);
    assert_eq!(failed.state, "rolled_back");
    let states: Vec<_> = failed
        .items
        .iter()
        .map(|i| (i.game_title.as_str(), i.state.as_str()))
        .collect();
    assert_eq!(
        states,
        [
            ("Beta Save Game", "rolled_back"),
            ("Synthetic Save Game", "failed")
        ]
    );
    assert!(failed.items.iter().all(|i| i.safety_id.is_some()));
    assert!(!failed.can_undo);
    assert_eq!((read(&root_a), read(&root_b)), ("a3".into(), "b2".into()));
    for job in engine.store.jobs().await.unwrap() {
        if job.state == "needs_recovery" {
            engine.recover(job.id, true).await.unwrap();
        }
    }

    // Applied for real: both games are back at the date, with safety snapshots.
    let done = engine.restore_at(at, true).await.unwrap();
    assert_eq!(done.state, "completed");
    assert!(done.can_undo);
    assert_eq!((read(&root_a), read(&root_b)), ("a1".into(), "b1".into()));
    for item in &done.items {
        let safety = engine
            .store
            .snapshot(item.safety_id.as_deref().unwrap())
            .await
            .unwrap();
        assert_eq!(safety.reason, "pre_restore");
    }
    assert!(engine
        .restore_at_preview(at)
        .await
        .unwrap()
        .iter()
        .all(|i| i.change == Change::Same));

    // Undo puts every game back as it was before the restore, in one step.
    let undo = engine.undo_restore_batch(&done.id, true).await.unwrap();
    assert_eq!(
        (undo.kind.as_str(), undo.state.as_str()),
        ("undo", "completed")
    );
    assert_eq!((read(&root_a), read(&root_b)), ("a3".into(), "b2".into()));
    let original = engine.restore_batch_view(&done.id).await.unwrap();
    assert_eq!(original.state, "undone");
    assert!(!original.can_undo);
    assert_eq!(
        engine.undo_restore_batch(&done.id, true).await.unwrap_err(),
        "save_restore_undo_unavailable"
    );
    let listed = engine.restore_batches().await.unwrap();
    assert_eq!(listed.len(), 3);
    assert_eq!(listed[0].id, undo.id);
}
