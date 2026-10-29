#![cfg(windows)]
//! Library and settings sync between two portable PCs over the local Worker,
//! D1 and R2 (loopback fixture identity, synthetic data only).
use reqwest::Method;
use serde_json::{json, Value};
use shadow_hub_lib::{
    cloud::{
        library::job::{Confirm, Outcome, SettingsChoice},
        model::Credentials,
        service::CloudService,
        transport::Remote,
    },
    infrastructure::{
        credentials::{CredentialStore, CredentialStoreError, StoredCredential},
        storage::StoragePaths,
    },
    persistence::Database,
    saves::{model::id, service::SaveEngine},
};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{atomic::AtomicBool, Arc, Mutex},
};

#[derive(Default)]
struct MemoryKeys(Mutex<BTreeMap<String, (String, String)>>);
impl CredentialStore for MemoryKeys {
    fn load(&self, target: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(target)
            .map(|(u, s)| StoredCredential::new(u, s)))
    }
    fn save(&self, target: &str, c: &StoredCredential) -> Result<(), CredentialStoreError> {
        self.0
            .lock()
            .unwrap()
            .insert(target.into(), (c.username().into(), c.secret().into()));
        Ok(())
    }
    fn remove(&self, target: &str) -> Result<(), CredentialStoreError> {
        self.0.lock().unwrap().remove(target);
        Ok(())
    }
}
struct Pc {
    db: Database,
    cloud: CloudService,
    keys: Arc<MemoryKeys>,
}
async fn pc(base: &Path) -> Pc {
    std::fs::create_dir_all(base.join("data/backups")).unwrap();
    let data = base.join("data");
    let paths = StoragePaths {
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
        root: data.clone(),
    };
    let db = Database::initialize(&paths).await.unwrap();
    let saves = SaveEngine::new(db.pool().clone(), &data);
    let keys = Arc::new(MemoryKeys::default());
    let cloud = CloudService::new(db.pool().clone(), saves, &data, keys.clone());
    Pc { db, cloud, keys }
}
/// A synthetic Steam game on this PC.
async fn game(pc: &Pc, title: &str, appid: &str) -> String {
    let game = id();
    sqlx::query("INSERT INTO games VALUES(?,?,?,1,1)")
        .bind(&game)
        .bind(title)
        .bind(title.to_lowercase())
        .execute(pc.db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO source_instances VALUES('steam-1','steam','Steam',1,1,1) ON CONFLICT DO NOTHING")
        .execute(pc.db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES(?,?,'steam-1',?,1,1)")
        .bind(id())
        .bind(&game)
        .bind(appid)
        .execute(pc.db.pool())
        .await
        .unwrap();
    game
}
async fn set(pc: &Pc, game: &str, favorite: bool, status: Option<&str>) {
    sqlx::query("INSERT INTO collection_entries VALUES(?,?,?,0,?) ON CONFLICT(game_id) DO UPDATE SET favorite=excluded.favorite,status=excluded.status,updated_at=excluded.updated_at")
        .bind(game)
        .bind(favorite)
        .bind(status)
        .bind(shadow_hub_lib::extensions::service::now())
        .execute(pc.db.pool())
        .await
        .unwrap();
}
async fn collection(pc: &Pc, game: &str) -> (bool, Option<String>) {
    sqlx::query_as("SELECT favorite,status FROM collection_entries WHERE game_id=?")
        .bind(game)
        .fetch_optional(pc.db.pool())
        .await
        .unwrap()
        .unwrap_or((false, None))
}
async fn dev(pc: &Pc, path: &str, body: Value) {
    let account = pc.cloud.account().await.unwrap().unwrap();
    let credentials: Credentials = serde_json::from_str(
        pc.keys
            .load(&account.credential_ref)
            .unwrap()
            .unwrap()
            .secret(),
    )
    .unwrap();
    let remote = Remote::new(&account.endpoint, Arc::new(AtomicBool::new(false))).unwrap();
    let _: Value = remote
        .json(Method::POST, path, Some(&credentials.token), Some(&body))
        .await
        .unwrap();
}
fn synced(outcome: Outcome) -> (bool, bool) {
    match outcome {
        Outcome::Synced {
            uploaded,
            download_only,
            ..
        } => (uploaded, download_only),
        other => panic!("expected a sync, got {other:?}"),
    }
}

#[tokio::test]
#[ignore = "requires loopback local Worker/D1/R2 at SHADOW_CLOUD_TEST_ENDPOINT; synthetic data only"]
async fn two_pcs_share_library_decisions_with_a_reviewed_first_sync() {
    let endpoint =
        std::env::var("SHADOW_CLOUD_TEST_ENDPOINT").expect("local Worker endpoint required");
    assert!(endpoint.starts_with("http://127.0.0.1:"));
    let temp = tempfile::tempdir().unwrap();
    let a = pc(&temp.path().join("PC A")).await;
    let b = pc(&temp.path().join("PC B")).await;
    let identity = format!("fixture-{}", id());
    a.cloud
        .sign_in_fixture(&endpoint, &identity, "PC A", true)
        .await
        .unwrap();
    dev(&a, "/dev/entitlement", json!({"version":1,"state":"active","periodEnd":shadow_hub_lib::extensions::service::now()+86_400_000,"quota":64*1024*1024})).await;
    a.cloud.setup_recovery().await.unwrap();
    let recovery = a.cloud.setup_recovery().await.unwrap();
    a.cloud.confirm_recovery(true).await.unwrap();

    // PC A: Hades favorite, Celeste playing; it is the first PC, so no review.
    let hades_a = game(&a, "Hades", "1145360").await;
    let celeste_a = game(&a, "Celeste", "504230").await;
    set(&a, &hades_a, true, None).await;
    set(&a, &celeste_a, false, Some("playing")).await;
    sqlx::query("UPDATE presentation_settings SET theme_id='console-blue',updated_at=?")
        .bind(shadow_hub_lib::extensions::service::now())
        .execute(a.db.pool())
        .await
        .unwrap();
    a.cloud.library_enable(true).await.unwrap();
    assert_eq!(
        synced(a.cloud.library_sync(None).await.unwrap()),
        (true, false)
    );
    // Nothing new: nothing uploaded.
    assert_eq!(
        synced(a.cloud.library_sync(None).await.unwrap()),
        (false, false)
    );

    // PC B: its own favorite and theme. The first sync is previewed first.
    b.cloud
        .sign_in_fixture(&endpoint, &identity, "PC B", true)
        .await
        .unwrap();
    b.cloud.recover_key(&recovery).await.unwrap();
    let hades_b = game(&b, "Hades", "1145360").await;
    let outer_b = game(&b, "Outer Wilds", "753640").await;
    set(&b, &outer_b, true, None).await;
    sqlx::query("UPDATE presentation_settings SET theme_id='console-green',updated_at=?")
        .bind(shadow_hub_lib::extensions::service::now())
        .execute(b.db.pool())
        .await
        .unwrap();
    b.cloud.library_enable(true).await.unwrap();
    match b.cloud.library_sync(None).await.unwrap() {
        Outcome::Review {
            summary,
            first_sync,
            settings_differ,
        } => {
            assert!(first_sync && settings_differ);
            assert_eq!(summary.favorites, 1);
            assert_eq!(summary.not_on_this_pc, 1, "Celeste is not on PC B");
        }
        other => panic!("expected a review, got {other:?}"),
    }
    assert_eq!(
        collection(&b, &hades_b).await,
        (false, None),
        "nothing applied before confirming"
    );
    assert!(b.cloud.library_status().await.unwrap().pending_review);
    let confirm = Confirm {
        settings: Some(SettingsChoice::KeepLocal),
        accept: true,
    };
    assert_eq!(
        synced(b.cloud.library_sync(Some(confirm)).await.unwrap()),
        (true, false)
    );
    assert_eq!(collection(&b, &hades_b).await, (true, None));
    let theme: String = sqlx::query_scalar("SELECT theme_id FROM presentation_settings")
        .fetch_one(b.db.pool())
        .await
        .unwrap();
    assert_eq!(theme, "console-green", "PC B kept its settings");
    assert!(b.cloud.library_status().await.unwrap().undo_until.is_some());
    assert_eq!(
        b.cloud.library_remote_games().await.unwrap()[0]
            .name
            .as_deref(),
        Some("Celeste")
    );

    // PC A receives PC B's favorite (a game PC A does not have stays listed)
    // and PC B's theme, which won as the newer choice.
    synced(a.cloud.library_sync(None).await.unwrap());
    assert_eq!(a.cloud.library_remote_games().await.unwrap().len(), 1);
    let theme: String = sqlx::query_scalar("SELECT theme_id FROM presentation_settings")
        .fetch_one(a.db.pool())
        .await
        .unwrap();
    assert_eq!(theme, "console-green");

    // Both PCs edit the same game offline: different fields both survive.
    set(&a, &hades_a, true, Some("completed")).await;
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    set(&b, &hades_b, false, None).await;
    synced(a.cloud.library_sync(None).await.unwrap());
    synced(b.cloud.library_sync(None).await.unwrap());
    synced(a.cloud.library_sync(None).await.unwrap());
    assert_eq!(
        collection(&a, &hades_a).await,
        collection(&b, &hades_b).await,
        "both PCs converge"
    );

    // Grace is download-only: PC B still receives, its edits stay local.
    dev(&a, "/dev/entitlement", json!({"version":2,"state":"active","periodEnd":shadow_hub_lib::extensions::service::now()-1000,"quota":64*1024*1024})).await;
    set(&b, &outer_b, false, Some("backlog")).await;
    assert_eq!(
        synced(b.cloud.library_sync(None).await.unwrap()),
        (false, true)
    );
}
