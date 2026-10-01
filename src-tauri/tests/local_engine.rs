use shadow_hub_lib::{
    application::LibrarySnapshotService,
    infrastructure::storage::StoragePaths,
    local_achievements::{rules::Pack, service::LocalEngine},
    persistence::{Database, SnapshotStore},
};
use std::collections::BTreeMap;
const PACKAGE: &[u8] = include_bytes!("fixtures/local-achievements/example.shadowpack");
async fn fixture(root: &std::path::Path) -> Database {
    let paths = StoragePaths {
        root: root.into(),
        database: root.join("db.sqlite"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let db = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES('game','Synthetic','synthetic',1,1); INSERT INTO source_instances VALUES('fixture-source','fixture','Fixture',1,1,1); INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('association','game','fixture-source','fixture-game','owned',1,1);").execute(db.pool()).await.unwrap();
    db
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
    let json = LibrarySnapshotService::new(&db)
        .export_json()
        .await
        .unwrap();
    assert!(json.contains("localAchievements"));
    let snapshot = SnapshotStore::new(&db).export().await.unwrap();
    SnapshotStore::new(&db)
        .replace_with(&snapshot)
        .await
        .unwrap();
    let view = reopened.view(None).await.unwrap();
    assert!(!view.bindings[0].enabled);
    assert_eq!(view.bindings[0].grants_json, "{}");
    assert_eq!(view.audit.len(), 1);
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
