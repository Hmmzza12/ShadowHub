#![cfg(windows)]
//! Restore points and "whole PC at a date" between two portable PCs over the
//! local Worker, D1 and R2 (loopback fixture identity, synthetic saves only).
use reqwest::Method;
use serde_json::{json, Value};
use shadow_hub_lib::{
    cloud::{model::Credentials, service::CloudService, transport::Remote},
    infrastructure::{
        credentials::{CredentialStore, CredentialStoreError, StoredCredential},
        storage::StoragePaths,
    },
    persistence::Database,
    saves::{
        batch::Change,
        model::{id, Filters},
        service::{RootInput, SaveEngine},
    },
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
    _db: Database,
    saves: SaveEngine,
    cloud: CloudService,
    profile: String,
    keys: Arc<MemoryKeys>,
    root: std::path::PathBuf,
}
async fn pc(base: &Path) -> Pc {
    std::fs::create_dir_all(base.join("data/backups")).unwrap();
    std::fs::write(base.join("portable.txt"), b"").unwrap();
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
    sqlx::query("INSERT INTO games VALUES('game','Synthetic Cloud Game','synthetic',1,1)")
        .execute(db.pool())
        .await
        .unwrap();
    let saves = SaveEngine::new(db.pool().clone(), &data);
    let root = base.join("Synthetic saves Ω");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("slot.sav"), b"original synthetic save").unwrap();
    let profile = saves
        .create_profile(
            "game".into(),
            None,
            "Synthetic profile".into(),
            vec![RootInput {
                path: root.clone(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
        .unwrap();
    let keys = Arc::new(MemoryKeys::default());
    let cloud = CloudService::new(db.pool().clone(), saves.clone(), &data, keys.clone());
    Pc {
        _db: db,
        saves,
        cloud,
        profile,
        keys,
        root,
    }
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
async fn run(pc: &Pc, action: &str) {
    let view = pc.cloud.view().await.unwrap();
    let binding = &view.bindings[0];
    pc.cloud
        .enqueue(
            &pc.profile,
            action,
            action != "sync",
            if action == "sync" {
                None
            } else {
                view.local_heads[&pc.profile].clone()
            },
            if action == "sync" {
                None
            } else {
                binding.remote_head.clone()
            },
        )
        .await
        .unwrap();
    assert!(pc.cloud.run_one().await.unwrap());
}
async fn good(pc: &Pc) {
    let view = pc.cloud.view().await.unwrap();
    assert!(
        view.bindings[0].error_code.is_none(),
        "{:?}",
        view.bindings[0].error_code
    );
}
async fn modify(pc: &Pc, bytes: &[u8]) {
    std::fs::write(pc.root.join("slot.sav"), bytes).unwrap();
    pc.saves.backup(pc.profile.clone(), "manual").await.unwrap();
}
fn now() -> i64 {
    shadow_hub_lib::extensions::service::now()
}
async fn content(pc: &Pc) -> String {
    String::from_utf8(std::fs::read(pc.root.join("slot.sav")).unwrap()).unwrap()
}
fn plus(version: i64, tier: &str, history_days: i64) -> Value {
    json!({"version":version,"state":"active","periodEnd":now()+86_400_000,"quota":64*1024*1024,"tier":tier,"historyDays":history_days})
}

#[tokio::test]
#[ignore = "requires loopback local Worker/D1/R2 at SHADOW_CLOUD_TEST_ENDPOINT; synthetic data only"]
async fn plus_pins_and_whole_pc_restore_work_across_two_pcs_and_stay_after_a_downgrade() {
    let endpoint =
        std::env::var("SHADOW_CLOUD_TEST_ENDPOINT").expect("local Worker endpoint required");
    assert!(endpoint.starts_with("http://127.0.0.1:"));
    let temp = tempfile::tempdir().unwrap();
    let a = pc(&temp.path().join("PC A Ω")).await;
    let b = pc(&temp.path().join("PC B Ω")).await;
    let identity = format!("fixture-{}", id());
    a.cloud
        .sign_in_fixture(&endpoint, &identity, "PC A", true)
        .await
        .unwrap();
    dev(&a, "/dev/entitlement", plus(1, "plus", 365)).await;
    let recovery = a.cloud.setup_recovery().await.unwrap();
    a.cloud.confirm_recovery(true).await.unwrap();
    a.cloud
        .bind_profile(&a.profile, None, BTreeMap::new(), true, true)
        .await
        .unwrap();

    // "Create restore point": a fresh snapshot is uploaded, then pinned.
    std::fs::write(a.root.join("slot.sav"), b"v1 before the boss").unwrap();
    let worker = a.cloud.clone();
    let runner = tokio::spawn(async move {
        for _ in 0..200 {
            let _ = worker.run_one().await;
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    });
    let pinned = a
        .cloud
        .pin_create(&a.profile, None, "Before final boss")
        .await
        .unwrap();
    runner.abort();
    let pins = a.cloud.pins().await.unwrap();
    assert!(!pins.read_only);
    assert_eq!(pins.pins.len(), 1);
    assert_eq!(pins.pins[0].snapshot_id, pinned);
    assert_eq!(pins.pins[0].label.as_deref(), Some("Before final boss"));
    assert_eq!(
        pins.pins[0].game_title.as_deref(),
        Some("Synthetic Cloud Game")
    );
    assert!(pins.pins[0].this_pc);
    a.cloud
        .pin_rename(&pinned, "Boss: first try")
        .await
        .unwrap();
    assert_eq!(
        a.cloud.pins().await.unwrap().pins[0].label.as_deref(),
        Some("Boss: first try")
    );

    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    let at = now();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    modify(&a, b"v2 after the boss").await;
    run(&a, "sync").await;
    good(&a).await;

    // PC B sees the pin with its label, and restores the whole PC to the date
    // from the Cloud history: it gets PC A's version from before the date.
    b.cloud
        .sign_in_fixture(&endpoint, &identity, "PC B", true)
        .await
        .unwrap();
    b.cloud.recover_key(&recovery).await.unwrap();
    let av = a.cloud.view().await.unwrap();
    let mapping: BTreeMap<String, String> =
        serde_json::from_str(&av.bindings[0].root_map_json).unwrap();
    b.cloud
        .bind_profile(
            &b.profile,
            Some(&av.bindings[0].remote_profile_id),
            BTreeMap::from([(
                mapping.keys().next().unwrap().clone(),
                b.saves.store.roots(&b.profile).await.unwrap()[0].id.clone(),
            )]),
            true,
            true,
        )
        .await
        .unwrap();
    std::fs::write(b.root.join("slot.sav"), b"B before restore").unwrap();
    let pins = b.cloud.pins().await.unwrap();
    assert_eq!(pins.pins[0].label.as_deref(), Some("Boss: first try"));
    assert!(!pins.pins[0].this_pc);
    assert_eq!(pins.pins[0].profile_id.as_deref(), Some(b.profile.as_str()));
    let preview = b.cloud.restore_at_preview(at, false).await.unwrap();
    assert_eq!(preview.not_on_this_pc, 0);
    assert_eq!(preview.items.len(), 1);
    assert_eq!(preview.items[0].change, Change::Change);
    assert_eq!(
        content(&b).await,
        "B before restore",
        "the preview changes nothing"
    );
    // From local history alone (free), PC B has nothing before the date.
    assert_eq!(
        b.saves.restore_at_preview(at).await.unwrap()[0].change,
        Change::NoVersion
    );
    let batch = b.cloud.restore_at(at, false, true).await.unwrap();
    assert_eq!(batch.state, "completed");
    assert_eq!(content(&b).await, "v1 before the boss");
    let undo = b.saves.undo_restore_batch(&batch.id, true).await.unwrap();
    assert_eq!(undo.state, "completed");
    assert_eq!(content(&b).await, "B before restore");

    // Restoring a pin directly.
    b.cloud.pin_restore(&pinned, true).await.unwrap();
    assert_eq!(content(&b).await, "v1 before the boss");

    // Downgrade to Cloud: pins stay, read-only; restore and delete still work.
    dev(&a, "/dev/entitlement", plus(2, "cloud", 30)).await;
    let pins = b.cloud.pins().await.unwrap();
    assert!(pins.read_only);
    assert_eq!(pins.pins.len(), 1);
    assert_eq!(
        b.cloud
            .pin_create(&b.profile, None, "Not allowed")
            .await
            .unwrap_err(),
        "cloud_pin_plus_only"
    );
    assert_eq!(
        b.cloud.restore_at_preview(at, false).await.unwrap_err(),
        "cloud_restore_plus_only"
    );
    // The newest Cloud version of every save stays part of Cloud (no date).
    let newest = b.cloud.restore_at_preview(0, true).await.unwrap();
    assert_eq!(newest.items.len(), 1);
    std::fs::write(b.root.join("slot.sav"), b"B after downgrade").unwrap();
    b.cloud.pin_restore(&pinned, true).await.unwrap();
    assert_eq!(content(&b).await, "v1 before the boss");
    b.cloud.pin_delete(&pinned, true).await.unwrap();
    assert!(b.cloud.pins().await.unwrap().pins.is_empty());
}
