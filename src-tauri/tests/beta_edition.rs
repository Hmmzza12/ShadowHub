//! The friends' beta has no paid Cloud: every Cloud, sign-in and billing path refuses before
//! any connection exists. A listener on 127.0.0.1 counts connection attempts; the beta makes
//! none, and the same calls in the standard edition do reach it (so the counter works).
use shadow_hub_lib::{
    cloud::{
        billing::BillingAction, identity::Action, library::job::run_scheduler,
        service::CloudService,
    },
    edition::{Edition, CLOUD_CLOSED},
    infrastructure::{
        credentials::{CredentialStore, CredentialStoreError, StoredCredential},
        storage::StoragePaths,
    },
    persistence::Database,
    saves::service::SaveEngine,
};
use std::{
    net::TcpListener,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

struct NoKeys;
impl CredentialStore for NoKeys {
    fn load(&self, _: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
        Ok(None)
    }
    fn save(&self, _: &str, _: &StoredCredential) -> Result<(), CredentialStoreError> {
        Ok(())
    }
    fn remove(&self, _: &str) -> Result<(), CredentialStoreError> {
        Ok(())
    }
}

/// Counts connections accepted on a loopback port.
fn counting_listener() -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if stream.is_ok() {
                counter.fetch_add(1, Ordering::SeqCst);
            }
        }
    });
    (endpoint, hits)
}

async fn cloud(base: &std::path::Path, edition: Edition) -> CloudService {
    let data = base.join("data");
    std::fs::create_dir_all(data.join("backups")).unwrap();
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
    CloudService::new(db.pool().clone(), saves, &data, Arc::new(NoKeys)).with_edition(edition)
}

fn sign_in(endpoint: &str) -> Action {
    Action::SignIn {
        endpoint: endpoint.into(),
        email: "someone@example.test".into(),
        password: "synthetic-not-a-password".into(),
        device_name: "Test PC".into(),
    }
}

#[tokio::test]
async fn the_beta_refuses_every_cloud_path_before_any_connection() {
    let temp = tempfile::tempdir().unwrap();
    let (endpoint, hits) = counting_listener();
    let beta = cloud(temp.path(), Edition::Beta).await;

    let closed = |result: Result<_, String>, what: &str| {
        let error = result.err().unwrap_or_else(|| panic!("{what} was allowed"));
        assert_eq!(error, CLOUD_CLOSED, "{what}");
    };
    closed(
        beta.auth_action(sign_in(&endpoint)).await.map(|_| ()),
        "sign in",
    );
    closed(
        beta.auth_action(Action::Google {
            endpoint: endpoint.clone(),
            device_name: "Test PC".into(),
        })
        .await
        .map(|_| ()),
        "Google sign in",
    );
    closed(
        beta.sign_in_fixture(&endpoint, "fixture-alice", "Test PC", true)
            .await,
        "local test service",
    );
    closed(beta.billing_read(true).await.map(|_| ()), "plans");
    closed(beta.billing_read(false).await.map(|_| ()), "billing status");
    closed(
        beta.billing_action(
            BillingAction::Checkout,
            Some("cloud_monthly".into()),
            None,
            true,
        )
        .await
        .map(|_| ()),
        "checkout",
    );
    closed(
        beta.billing_action(BillingAction::Portal, None, None, true)
            .await
            .map(|_| ()),
        "billing portal",
    );
    closed(beta.status().await.map(|_| ()), "Cloud status");
    closed(beta.devices().await.map(|_| ()), "devices");
    closed(beta.setup_recovery().await.map(|_| ()), "recovery key");
    closed(beta.library_sync(None).await.map(|_| ()), "library sync");

    // Background work is a quiet no-op, never an error loop.
    assert!(!beta.run_one().await.unwrap());
    beta.queue_game("any-game").await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), run_scheduler(beta.clone()))
        .await
        .expect("the Cloud scheduler returns at once in the beta");

    // Signed out, always, without reading or refreshing anything.
    assert_eq!(beta.auth_state().await.unwrap().status, "signed_out");
    // Cancelling is harmless and stays allowed.
    beta.auth_action(Action::Cancel).await.unwrap();

    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "the beta opened a connection"
    );
}

#[tokio::test]
async fn the_standard_edition_does_reach_the_network_so_the_counter_is_honest() {
    let temp = tempfile::tempdir().unwrap();
    let (endpoint, hits) = counting_listener();
    let standard = cloud(temp.path(), Edition::Standard).await;
    // The listener answers nothing, so the sign-in fails; it must still have connected.
    let _ = tokio::time::timeout(
        Duration::from_secs(5),
        standard.sign_in_fixture(&endpoint, "fixture-alice", "Test PC", true),
    )
    .await;
    std::thread::sleep(Duration::from_millis(300));
    assert!(hits.load(Ordering::SeqCst) > 0, "no connection was made");
}
