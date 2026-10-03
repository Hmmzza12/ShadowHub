#![cfg(windows)]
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
    db: Database,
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
        db,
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

#[tokio::test]
#[ignore = "requires loopback local Worker/D1/R2 at SHADOW_CLOUD_TEST_ENDPOINT; synthetic data only"]
async fn two_portable_pcs_encrypt_restore_diverge_and_preserve_free_local_backups() {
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
    dev(&a,"/dev/entitlement",json!({"version":1,"state":"active","periodEnd":shadow_hub_lib::extensions::service::now()+86_400_000,"quota":64*1024*1024})).await;
    let recovery = a.cloud.setup_recovery().await.unwrap();
    assert_eq!(a.cloud.setup_recovery().await.unwrap(), recovery);
    a.cloud.confirm_recovery(true).await.unwrap();
    a.cloud
        .bind_profile(&a.profile, None, BTreeMap::new(), true, true)
        .await
        .unwrap();
    a.saves.backup(a.profile.clone(), "manual").await.unwrap();
    run(&a, "sync").await;
    good(&a).await;
    let first = a.cloud.history(&a.profile).await.unwrap();
    assert_eq!(first.snapshots.len(), 1);
    let usage = a.cloud.status().await.unwrap().used_bytes;
    assert!(usage > 0);
    run(&a, "sync").await;
    good(&a).await;
    assert_eq!(a.cloud.status().await.unwrap().used_bytes, usage);
    b.cloud
        .sign_in_fixture(&endpoint, &identity, "PC B", true)
        .await
        .unwrap();
    assert!(b.cloud.recover_key("wrong").await.is_err());
    b.cloud.recover_key(&recovery).await.unwrap();
    let av = a.cloud.view().await.unwrap();
    let mapping: BTreeMap<String, String> =
        serde_json::from_str(&av.bindings[0].root_map_json).unwrap();
    let remote_root = mapping.keys().next().unwrap().clone();
    b.cloud
        .bind_profile(
            &b.profile,
            Some(&av.bindings[0].remote_profile_id),
            BTreeMap::from([(
                remote_root,
                b.saves.store.roots(&b.profile).await.unwrap()[0].id.clone(),
            )]),
            true,
            true,
        )
        .await
        .unwrap();
    std::fs::write(
        b.root.join("slot.sav"),
        b"B untouched until explicit restore",
    )
    .unwrap();
    run(&b, "sync").await;
    good(&b).await;
    assert_eq!(
        std::fs::read(b.root.join("slot.sav")).unwrap(),
        b"B untouched until explicit restore"
    );
    assert_eq!(
        b.cloud.view().await.unwrap().bindings[0].state,
        "download_available"
    );
    run(&b, "use_cloud").await;
    good(&b).await;
    assert_eq!(
        std::fs::read(b.root.join("slot.sav")).unwrap(),
        b"original synthetic save"
    );
    // Independent changes produce a conflict, regardless of wall-clock order.
    modify(&a, b"A branch one").await;
    modify(&b, b"B branch one").await;
    run(&a, "sync").await;
    good(&a).await;
    run(&b, "sync").await;
    assert_eq!(b.cloud.view().await.unwrap().bindings[0].state, "conflict");
    b.cloud.discard_job(&b.profile, true).await.unwrap();
    run(&b, "keep_both").await;
    good(&b).await;
    assert!(b
        .cloud
        .history(&b.profile)
        .await
        .unwrap()
        .snapshots
        .iter()
        .any(|s| s.preserved == 1));
    assert_eq!(
        std::fs::read(b.root.join("slot.sav")).unwrap(),
        b"B branch one"
    );
    // Keep this PC advances by CAS and retains the opposing branch.
    modify(&a, b"A branch two").await;
    modify(&b, b"B branch two").await;
    run(&a, "sync").await;
    good(&a).await;
    run(&b, "sync").await;
    assert_eq!(b.cloud.view().await.unwrap().bindings[0].state, "conflict");
    b.cloud.discard_job(&b.profile, true).await.unwrap();
    run(&b, "keep_local").await;
    good(&b).await;
    // Use Cloud routes through pre-restore safety publication and byte verification.
    modify(&a, b"A branch three").await;
    run(&a, "sync").await;
    assert_eq!(a.cloud.view().await.unwrap().bindings[0].state, "conflict");
    a.cloud.discard_job(&a.profile, true).await.unwrap();
    run(&a, "use_cloud").await;
    good(&a).await;
    assert_eq!(
        std::fs::read(a.root.join("slot.sav")).unwrap(),
        b"B branch two"
    );
    // Offline queue and free local saves are independent.
    sqlx::query("UPDATE cloud_account SET endpoint='http://127.0.0.1:1'")
        .execute(a.db.pool())
        .await
        .unwrap();
    modify(&a, b"offline local save").await;
    run(&a, "sync").await;
    assert_eq!(a.cloud.view().await.unwrap().bindings[0].state, "offline");
    sqlx::query("UPDATE cloud_account SET endpoint=?")
        .bind(&endpoint)
        .execute(a.db.pool())
        .await
        .unwrap();
    run(&a, "sync").await;
    good(&a).await;
    // Cancellation does not damage local history; restart retains bounded jobs.
    a.cloud
        .enqueue(&a.profile, "sync", false, None, None)
        .await
        .unwrap();
    a.cloud.cancel();
    assert!(!a.cloud.run_one().await.unwrap());
    a.cloud
        .enqueue(&a.profile, "sync", false, None, None)
        .await
        .unwrap();
    assert!(a.cloud.run_one().await.unwrap());
    good(&a).await;
    // Historical import is separate from applying a version or advancing sync heads.
    let before = a.cloud.view().await.unwrap().local_heads;
    a.cloud
        .import_history(a.profile.clone(), first.head.clone().unwrap(), true)
        .await
        .unwrap();
    assert_eq!(
        std::fs::read(a.root.join("slot.sav")).unwrap(),
        b"offline local save"
    );
    assert_eq!(a.cloud.view().await.unwrap().local_heads, before);
    a.cloud
        .import_history(a.profile.clone(), first.head.clone().unwrap(), true)
        .await
        .unwrap();
    // Local retention does not prevent re-import of a retained remote version.
    let imported: String = sqlx::query_scalar(
        "SELECT local_snapshot_id FROM cloud_imports WHERE remote_snapshot_id=?",
    )
    .bind(first.head.as_ref().unwrap())
    .fetch_one(a.db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE save_snapshots SET state='pruned' WHERE id=?")
        .bind(&imported)
        .execute(a.db.pool())
        .await
        .unwrap();
    a.cloud
        .import_history(a.profile.clone(), first.head.clone().unwrap(), true)
        .await
        .unwrap();
    let imported_again: String = sqlx::query_scalar(
        "SELECT local_snapshot_id FROM cloud_imports WHERE remote_snapshot_id=?",
    )
    .bind(first.head.as_ref().unwrap())
    .fetch_one(a.db.pool())
    .await
    .unwrap();
    assert_ne!(imported, imported_again);
    a.saves.verify(imported_again).await.unwrap();
    assert_eq!(a.cloud.view().await.unwrap().local_heads, before);
    // Empty snapshots still advertise their encrypted root mapping for a new PC.
    std::fs::remove_file(a.root.join("slot.sav")).unwrap();
    a.saves.backup(a.profile.clone(), "manual").await.unwrap();
    run(&a, "sync").await;
    good(&a).await;
    let inspection = a
        .cloud
        .inspect_remote_profile(&av.bindings[0].remote_profile_id)
        .await
        .unwrap();
    assert!(inspection.manifest.files.is_empty());
    assert_eq!(inspection.roots.len(), 1);
    run(&b, "sync").await;
    good(&b).await;
    run(&b, "use_cloud").await;
    good(&b).await;
    assert!(!b.root.join("slot.sav").exists());
    // Recover the persisted worker lifecycle without relying on the old task.
    a.cloud
        .enqueue(&a.profile, "sync", false, None, None)
        .await
        .unwrap();
    sqlx::query("UPDATE cloud_jobs SET state='running'")
        .execute(a.db.pool())
        .await
        .unwrap();
    let reopened = CloudService::new(
        a.db.pool().clone(),
        a.saves.clone(),
        &temp.path().join("PC A Ω/data"),
        a.keys.clone(),
    );
    reopened.recover_jobs().await.unwrap();
    assert!(reopened.run_one().await.unwrap());
    dev(&a,"/dev/entitlement",json!({"version":2,"state":"cancelled","periodEnd":shadow_hub_lib::extensions::service::now()-1000,"quota":64*1024*1024})).await;
    modify(&a, b"local remains free in grace").await;
    run(&a, "sync").await;
    assert_eq!(
        a.cloud.view().await.unwrap().bindings[0].state,
        "entitlement_inactive"
    );
    assert!(!b
        .cloud
        .history(&b.profile)
        .await
        .unwrap()
        .snapshots
        .is_empty());
    dev(&a,"/dev/entitlement",json!({"version":3,"state":"cancelled","periodEnd":shadow_hub_lib::extensions::service::now()-31*86_400_000_i64,"quota":64*1024*1024})).await;
    dev(&a, "/dev/maintain", json!({})).await;
    assert!(a.cloud.status().await.is_err());
    modify(&a, b"still free after cloud deletion").await;
    assert!(a.saves.store.headers(&a.profile).await.unwrap().len() > 4);
    a.cloud.shutdown().await;
    b.cloud.shutdown().await;
}
