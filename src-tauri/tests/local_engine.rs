use shadow_hub_lib::{
    application::LibrarySnapshotService,
    infrastructure::storage::StoragePaths,
    local_achievements::{rules::Pack, service::LocalEngine},
    persistence::{Database, SnapshotStore},
};
use std::collections::BTreeMap;
const PACKAGE: &[u8] = include_bytes!("fixtures/local-achievements/example.shadowpack");
async fn fixture(root: &std::path::Path) -> Database {
    let paths = fixture_paths(root);
    std::fs::create_dir_all(&paths.backups).unwrap();
    let db = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES('game','Synthetic','synthetic',1,1); INSERT INTO source_instances VALUES('fixture-source','fixture','Fixture',1,1,1); INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('association','game','fixture-source','fixture-game','owned',1,1);").execute(db.pool()).await.unwrap();
    db
}
fn fixture_paths(root: &std::path::Path) -> StoragePaths {
    StoragePaths {
        root: root.into(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    }
}
async fn pause() {
    tokio::time::sleep(std::time::Duration::from_millis(1120)).await;
}
#[tokio::test]
async fn exact_consent_stability_progress_unlock_audit_and_revoke() {
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let engine = LocalEngine::new(db.pool().clone());
    engine.install(PACKAGE, false).await.unwrap();
    assert!(engine.install(PACKAGE, false).await.is_err());
    let id = engine
        .bind("local-pack-example", "game", "alpha", false)
        .await
        .unwrap();
    let file = temp.path().join("profile α.json");
    std::fs::write(&file, br#"{"profile":"alpha","collectibles":7}"#).unwrap();
    let paths = BTreeMap::from([("stats".into(), file.clone())]);
    assert!(engine
        .configure(&id, paths.clone(), true, false)
        .await
        .is_err());
    assert!(engine.evaluate(&id).await.is_err());
    engine.configure(&id, paths, true, true).await.unwrap();
    engine.evaluate(&id).await.unwrap();
    pause().await;
    engine.evaluate(&id).await.unwrap();
    let store = shadow_hub_lib::persistence::achievements::AchievementStore::new(db.pool().clone());
    let items = store.items("game", &id).await.unwrap();
    assert_eq!(items[0].progress_current, Some(7.0));
    assert_ne!(items[0].state, "unlocked");
    std::fs::write(&file, br#"{"profile":"alpha","collectibles":10}"#).unwrap();
    pause().await;
    engine.evaluate(&id).await.unwrap();
    assert!(engine.view(Some("game")).await.unwrap().audit.is_empty());
    pause().await;
    engine.evaluate(&id).await.unwrap();
    let audit = engine.view(Some("game")).await.unwrap().audit;
    assert_eq!(audit.len(), 1);
    assert_eq!(
        engine
            .explanation(&id, &audit[0].achievement_id)
            .await
            .unwrap(),
        Some(audit[0].clone())
    );
    assert!(engine
        .explanation(&id, "not-an-achievement")
        .await
        .unwrap()
        .is_none());
    assert_eq!(store.items("game", &id).await.unwrap()[0].state, "unlocked");
    pause().await;
    engine.evaluate(&id).await.unwrap();
    assert_eq!(engine.view(None).await.unwrap().audit.len(), 1);
    engine
        .configure(&id, BTreeMap::new(), false, false)
        .await
        .unwrap();
    assert!(engine.evaluate(&id).await.is_err());
    assert_eq!(store.items("game", &id).await.unwrap()[0].state, "unlocked");
    let reopened = LocalEngine::new(db.pool().clone());
    assert_eq!(reopened.view(None).await.unwrap().audit.len(), 1);
    engine
        .configure(&id, BTreeMap::from([("stats".into(), file)]), true, true)
        .await
        .unwrap();
    let json = LibrarySnapshotService::new(&db)
        .export_json()
        .await
        .unwrap();
    assert!(json.contains("localAchievements"));
    let snapshot = SnapshotStore::new(&db).export().await.unwrap();
    assert!(snapshot.local_achievements.bindings[0].enabled);
    SnapshotStore::new(&db)
        .replace_with(&snapshot)
        .await
        .unwrap();
    let view = reopened.view(None).await.unwrap();
    assert!(!view.bindings[0].enabled);
    assert_eq!(view.bindings[0].grants_json, "{}");
    assert_eq!(view.audit.len(), 1);
}

struct SyntheticAdapter(shadow_hub_lib::extensions::observations::Pack);
impl shadow_hub_lib::extensions::observations::LocalAchievementAdapter for SyntheticAdapter {
    fn manifest(&self) -> Pack {
        self.0.clone()
    }
}

#[tokio::test]
async fn synthetic_adapters_log_and_structured_save_use_the_same_grants() {
    use shadow_hub_lib::extensions::observations::*;
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let e = LocalEngine::new(db.pool().clone());
    for (id, format, profile_selector, selector, value, content) in [
        (
            "log",
            Format::Log,
            "profile=",
            "",
            "\nWON\n",
            "profile=alpha\nWON\nWON\n",
        ),
        (
            "save",
            Format::Ini,
            "save.profile",
            "save.chapter",
            "final",
            "[save]\nprofile=alpha\nchapter=final\n",
        ),
        (
            "text",
            Format::Text,
            "profile=",
            "",
            "\nCOMPLETE\n",
            "profile=alpha\nCOMPLETE\n",
        ),
    ] {
        let mut pack = Pack::parse(PACKAGE).unwrap();
        pack.id = format!("local-pack-{id}");
        pack.observations[0].format = format.clone();
        pack.observations[0].profile_selector = profile_selector.into();
        pack.rules[0].condition = Condition::Compare {
            field: Field {
                observation: "stats".into(),
                selector: selector.into(),
            },
            operator: if format == Format::Ini {
                Comparison::Equal
            } else {
                Comparison::Contains
            },
            value: value.into(),
        };
        pack.rules[0].progress = None;
        install_adapter(&e, &SyntheticAdapter(pack.clone()), false)
            .await
            .unwrap();
        let binding = e.bind(&pack.id, "game", "alpha", false).await.unwrap();
        assert!(e.evaluate(&binding).await.is_err());
        let path = temp.path().join(format!("{id}.fixture"));
        std::fs::write(&path, content).unwrap();
        e.configure(
            &binding,
            BTreeMap::from([("stats".into(), path)]),
            true,
            true,
        )
        .await
        .unwrap();
    }
    e.refresh_game("unrelated").await;
    assert!(e.view(None).await.unwrap().audit.is_empty());
    e.refresh_game("game").await;
    assert_eq!(e.view(None).await.unwrap().audit.len(), 3);
    pause().await;
    e.refresh_game("game").await;
    assert_eq!(e.view(None).await.unwrap().audit.len(), 3);
}

#[tokio::test]
async fn updated_removed_rules_retain_versioned_evidence_and_corrupt_pack_revokes() {
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let e = LocalEngine::new(db.pool().clone());
    e.install(PACKAGE, false).await.unwrap();
    let id = e
        .bind("local-pack-example", "game", "alpha", false)
        .await
        .unwrap();
    let path = temp.path().join("stats.json");
    std::fs::write(&path, br#"{"profile":"alpha","collectibles":10}"#).unwrap();
    e.configure(
        &id,
        BTreeMap::from([("stats".into(), path.clone())]),
        true,
        true,
    )
    .await
    .unwrap();
    e.refresh_game("game").await;
    let old = e.view(None).await.unwrap().audit;
    let mut p = Pack::parse(PACKAGE).unwrap();
    p.version = 2;
    p.rules[0].id = "new-identity".into();
    p.rules[0].version = 2;
    p.observations
        .push(shadow_hub_lib::local_achievements::rules::Observation {
            id: "extra".into(),
            ..p.observations[0].clone()
        });
    e.install(&serde_json::to_vec(&p).unwrap(), true)
        .await
        .unwrap();
    assert_eq!(e.view(None).await.unwrap().audit, old);
    assert!(e.evaluate(&id).await.is_err());
    assert!(e
        .configure(&id, BTreeMap::from([("stats".into(), path)]), true, true)
        .await
        .is_err());
    let snapshot = SnapshotStore::new(&db).export().await.unwrap();
    LibrarySnapshotService::new(&db)
        .preview_json(&serde_json::to_string(&snapshot).unwrap())
        .unwrap();
    sqlx::query("UPDATE local_pack_versions SET content_json='{}' WHERE pack_id=? AND version=2")
        .bind(&p.id)
        .execute(db.pool())
        .await
        .unwrap();
    assert!(e.view(None).await.unwrap().packs.is_empty());
    e.configure(&id, BTreeMap::new(), false, false)
        .await
        .unwrap();
    assert!(e.evaluate(&id).await.is_err());
    assert_eq!(e.view(None).await.unwrap().audit, old);
}

#[tokio::test]
async fn two_thousand_rules_are_bounded_and_repeated_progress_is_not_rewritten() {
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let e = LocalEngine::new(db.pool().clone());
    let path = temp.path().join("stats.json");
    std::fs::write(&path, br#"{"profile":"alpha","collectibles":7}"#).unwrap();
    for n in 0..2 {
        let mut p = Pack::parse(PACKAGE).unwrap();
        p.id = format!("local-pack-stress-{n}");
        let rule = p.rules[0].clone();
        p.rules = (0..1000)
            .map(|i| {
                let mut r = rule.clone();
                r.id = format!("rule-{i}");
                r
            })
            .collect();
        e.install(&serde_json::to_vec(&p).unwrap(), false)
            .await
            .unwrap();
        let id = e.bind(&p.id, "game", "alpha", false).await.unwrap();
        e.configure(
            &id,
            BTreeMap::from([("stats".into(), path.clone())]),
            true,
            true,
        )
        .await
        .unwrap();
    }
    let start = std::time::Instant::now();
    e.refresh_game("game").await;
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM achievement_observations WHERE progress_current=7",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(count, 2000);
    let before:Vec<(String,String,i64)>=sqlx::query_as("SELECT provider_id,achievement_id,observed_at FROM achievement_observations ORDER BY provider_id,achievement_id").fetch_all(db.pool()).await.unwrap();
    pause().await;
    e.refresh_game("game").await;
    let after:Vec<(String,String,i64)>=sqlx::query_as("SELECT provider_id,achievement_id,observed_at FROM achievement_observations ORDER BY provider_id,achievement_id").fetch_all(db.pool()).await.unwrap();
    assert_eq!(before, after);
    eprintln!(
        "2000-rule bounded stress including debounce waits: {:?}",
        start.elapsed()
    );
}

#[tokio::test]
async fn cancelled_pending_read_and_clock_reversal_cannot_commit() {
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let e = LocalEngine::new(db.pool().clone());
    e.install(PACKAGE, false).await.unwrap();
    let id = e
        .bind("local-pack-example", "game", "alpha", false)
        .await
        .unwrap();
    let path = temp.path().join("stats.json");
    std::fs::write(&path, br#"{"profile":"alpha","collectibles":10}"#).unwrap();
    e.configure(&id, BTreeMap::from([("stats".into(), path)]), true, true)
        .await
        .unwrap();
    let mut connections = Vec::new();
    for _ in 0..Database::max_connections() {
        connections.push(db.pool().acquire().await.unwrap());
    }
    let worker = {
        let e = e.clone();
        let id = id.clone();
        tokio::spawn(async move { e.evaluate(&id).await })
    };
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    worker.abort();
    assert!(worker.await.unwrap_err().is_cancelled());
    drop(connections);
    e.configure(&id, BTreeMap::new(), false, false)
        .await
        .unwrap();
    assert!(e.view(None).await.unwrap().audit.is_empty());
    sqlx::query("UPDATE local_bindings SET enabled=1,last_evaluated_at=? WHERE id=?")
        .bind(shadow_hub_lib::extensions::service::now() + 60000)
        .bind(&id)
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(
        e.evaluate(&id).await.err().as_deref(),
        Some("evaluation_debounced_or_clock_reversed")
    );
    assert!(e.view(None).await.unwrap().audit.is_empty());
}

#[tokio::test]
async fn custom_identity_survives_merge_split_without_copying_consent() {
    use shadow_hub_lib::persistence::identity::IdentityStore;
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    sqlx::raw_sql("INSERT INTO games VALUES('game-2','Other','other',1,1); INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('association-2','game-2','fixture-source','other','owned',1,1)").execute(db.pool()).await.unwrap();
    let e = LocalEngine::new(db.pool().clone());
    let id = e
        .create_custom(
            "game-2",
            "Challenge".into(),
            "Synthetic".into(),
            "star".into(),
            None,
        )
        .await
        .unwrap();
    e.manual_unlock(&id, "custom-achievement", true)
        .await
        .unwrap();
    e.configure(&id, BTreeMap::new(), true, true).await.unwrap();
    IdentityStore::new(db.pool().clone())
        .merge(vec!["game".into(), "game-2".into()], 0)
        .await
        .unwrap();
    let b = &e.view(Some("game")).await.unwrap().bindings[0];
    assert!(!b.enabled);
    assert_eq!(b.grants_json, "{}");
    e.configure(&id, BTreeMap::new(), true, true).await.unwrap();
    let split = IdentityStore::new(db.pool().clone())
        .split("game", vec!["association-2".into()], 1)
        .await
        .unwrap();
    assert!(e.view(Some(&split)).await.unwrap().bindings.is_empty());
    assert_eq!(e.view(Some("game")).await.unwrap().audit.len(), 1);
}

#[tokio::test]
#[ignore = "creates an isolated retained portable dataset using the already built Windows release"]
async fn isolated_portable_local_engine_acceptance() {
    use shadow_hub_lib::persistence::achievements::AchievementStore;
    let crate_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = crate_root
        .join("target")
        .join(format!("phase-ten-smoke-Ω {}", uuid::Uuid::new_v4()));
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(
        crate_root.join("target/release/shadow-hub.exe"),
        root.join("shadow-hub.exe"),
    )
    .unwrap();
    std::fs::write(
        root.join("portable.txt"),
        "Synthetic Phase 10 acceptance only",
    )
    .unwrap();
    let db = fixture(&data).await;
    let e = LocalEngine::new(db.pool().clone());
    e.install(PACKAGE, false).await.unwrap();
    let id = e
        .bind("local-pack-example", "game", "alpha", false)
        .await
        .unwrap();
    let path = root.join("synthetic stats Ω.json");
    std::fs::write(&path, br#"{"profile":"alpha","collectibles":7}"#).unwrap();
    e.configure(
        &id,
        BTreeMap::from([("stats".into(), path.clone())]),
        true,
        true,
    )
    .await
    .unwrap();
    e.refresh_game("game").await;
    let store = AchievementStore::new(db.pool().clone());
    assert_eq!(store.items("game", &id).await.unwrap()[0].state, "locked");
    assert_eq!(
        store.items("game", &id).await.unwrap()[0].progress_current,
        Some(7.0)
    );
    std::fs::write(&path, br#"{"profile":"alpha","collectibles":10}"#).unwrap();
    pause().await;
    e.refresh_game("game").await;
    assert_eq!(store.items("game", &id).await.unwrap()[0].state, "unlocked");
    e.shutdown().await;
    db.pool().close().await;
    let db = Database::initialize(&fixture_paths(&data)).await.unwrap();
    let e = LocalEngine::new(db.pool().clone());
    assert_eq!(e.view(Some("game")).await.unwrap().audit.len(), 1);
    e.configure(&id, BTreeMap::new(), false, false)
        .await
        .unwrap();
    std::fs::write(&path, b"private synthetic text: must not be evaluated").unwrap();
    assert_eq!(
        e.evaluate(&id).await.err().as_deref(),
        Some("local_permission_required")
    );
    let custom = e
        .create_custom(
            "game",
            "Synthetic custom challenge".into(),
            "Manual confirmation fixture".into(),
            "star".into(),
            None,
        )
        .await
        .unwrap();
    e.manual_unlock(&custom, "custom-achievement", true)
        .await
        .unwrap();
    sqlx::query("INSERT INTO achievement_providers VALUES('synthetic-official','Official fixture','official',1)").execute(db.pool()).await.unwrap();
    let mut corrupt = Pack::parse(PACKAGE).unwrap();
    corrupt.id = "local-pack-corrupt-fixture".into();
    e.install(&serde_json::to_vec(&corrupt).unwrap(), false)
        .await
        .unwrap();
    let corrupt_id = e.bind(&corrupt.id, "game", "alpha", false).await.unwrap();
    sqlx::query("UPDATE local_pack_versions SET content_json='{}' WHERE pack_id=?")
        .bind(&corrupt.id)
        .execute(db.pool())
        .await
        .unwrap();
    assert!(e.evaluate(&corrupt_id).await.is_err());
    assert_eq!(e.view(Some("game")).await.unwrap().audit.len(), 2);
    e.shutdown().await;
    db.pool().close().await;
    eprintln!("PHASE_TEN_PORTABLE_ROOT={}", root.display());
}
#[tokio::test]
async fn profiles_updates_removal_and_custom_do_not_impersonate_official() {
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let e = LocalEngine::new(db.pool().clone());
    e.install(PACKAGE, false).await.unwrap();
    let a = e
        .bind("local-pack-example", "game", "alpha", false)
        .await
        .unwrap();
    let b = e
        .bind("local-pack-example", "game", "beta", false)
        .await
        .unwrap();
    assert_ne!(a, b);
    let file = temp.path().join("stats.json");
    std::fs::write(&file, br#"{"profile":"alpha","collectibles":99}"#).unwrap();
    e.configure(&b, BTreeMap::from([("stats".into(), file)]), true, true)
        .await
        .unwrap();
    assert!(e.evaluate(&b).await.is_err());
    let mut pack = Pack::parse(PACKAGE).unwrap();
    pack.version = 2;
    pack.rules[0].version = 2;
    e.install(&serde_json::to_vec(&pack).unwrap(), true)
        .await
        .unwrap();
    assert!(e
        .view(None)
        .await
        .unwrap()
        .bindings
        .iter()
        .all(|b| !b.enabled && b.grants_json == "{}"));
    e.remove(&pack.id).await.unwrap();
    assert!(e.evaluate(&a).await.is_err());
    assert_eq!(e.view(None).await.unwrap().packs.len(), 1);
    let custom = e
        .create_custom(
            "game",
            "My challenge".into(),
            "Finish my challenge".into(),
            "star".into(),
            None,
        )
        .await
        .unwrap();
    assert!(e
        .manual_unlock(&custom, "custom-achievement", false)
        .await
        .is_err());
    e.manual_unlock(&custom, "custom-achievement", true)
        .await
        .unwrap();
    e.manual_unlock(&custom, "custom-achievement", true)
        .await
        .unwrap();
    let view = e.view(None).await.unwrap();
    assert_eq!(view.audit.len(), 1);
    assert!(view.bindings.iter().any(|b| b.custom));
    let kind: String =
        sqlx::query_scalar("SELECT provider_kind FROM achievement_providers WHERE id=?")
            .bind(custom)
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(kind, "local");
}
#[tokio::test]
async fn incomplete_write_and_post_session_refresh_are_conservative() {
    let temp = tempfile::tempdir().unwrap();
    let db = fixture(temp.path()).await;
    let e = LocalEngine::new(db.pool().clone());
    e.install(PACKAGE, false).await.unwrap();
    let id = e
        .bind("local-pack-example", "game", "alpha", false)
        .await
        .unwrap();
    let file = temp.path().join("stats.json");
    std::fs::write(&file, br#"{"profile":"alpha","collectibles":10}"#).unwrap();
    e.configure(
        &id,
        BTreeMap::from([("stats".into(), file.clone())]),
        true,
        true,
    )
    .await
    .unwrap();
    e.evaluate(&id).await.unwrap();
    std::fs::write(&file, b"{").unwrap();
    pause().await;
    assert!(e.evaluate(&id).await.is_err());
    std::fs::write(&file, br#"{"profile":"alpha","collectibles":10}"#).unwrap();
    pause().await;
    e.refresh_game("game").await;
    assert_eq!(e.view(None).await.unwrap().audit.len(), 1);
    e.shutdown().await;
    assert!(e.evaluate(&id).await.is_err());
}
