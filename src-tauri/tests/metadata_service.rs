use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        metadata_service::MetadataService, LibraryService, ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::*,
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{metadata::MetadataStore, Database},
    plugins::{LibrarySourceRegistry, MetadataProvider, MetadataProviderRegistry},
};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

struct Fake {
    id: ProviderId,
    fail: bool,
    wait: bool,
    calls: Arc<AtomicUsize>,
}
#[async_trait]
impl MetadataProvider for Fake {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        "Fixture provider"
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Availability::Available)
    }
    async fn search(&self, _: &str) -> Result<Vec<MetadataMatch>, ProviderError> {
        Ok(vec![])
    }
    async fn fetch(&self, _: &str) -> Result<MetadataPatch, ProviderError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if self.wait {
            std::future::pending::<()>().await;
        }
        if self.fail {
            return Err(ProviderError::Safe {
                code: "credentials_rejected",
            });
        }
        let mut patch = MetadataPatch::default();
        patch.fields.insert(
            "summary".into(),
            FieldUpdate::Set("\"Fixture metadata\"".into()),
        );
        Ok(patch)
    }
}
async fn fixture(
    providers: Vec<Arc<dyn MetadataProvider>>,
) -> (tempfile::TempDir, Database, MetadataService) {
    let temp = tempfile::tempdir().unwrap();
    let r = temp.path();
    let paths = StoragePaths {
        root: r.into(),
        database: r.join("library.db"),
        logs: r.join("logs"),
        backups: r.join("backups"),
        temp: r.join("temp"),
        webview: r.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    let scans = ScanCoordinator::initialize(
        &db,
        Arc::new(LibrarySourceRegistry::new(vec![]).unwrap()),
        LibraryService::new(&db),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    let service = MetadataService::new(
        MetadataStore(db.pool().clone()),
        ArtworkCache::new(r).unwrap(),
        Arc::new(MetadataProviderRegistry::new(providers).unwrap()),
        scans,
    )
    .await
    .unwrap();
    (temp, db, service)
}
async fn finished(s: &MetadataService) {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while s.status().await.running {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn credential_failure_isolated_and_not_retried_for_each_game() {
    let failed = Arc::new(AtomicUsize::new(0));
    let ok = Arc::new(AtomicUsize::new(0));
    let (_t, _db, s) = fixture(vec![
        Arc::new(Fake {
            id: "a-failing".into(),
            fail: true,
            wait: false,
            calls: failed.clone(),
        }),
        Arc::new(Fake {
            id: "b-working".into(),
            fail: false,
            wait: false,
            calls: ok.clone(),
        }),
    ])
    .await;
    for title in ["One", "Two"] {
        let g = s.store.add_manual(title).await.unwrap();
        for p in ["a-failing", "b-working"] {
            s.store
                .choose_match(&g, p, Some("1"), true, None)
                .await
                .unwrap();
        }
    }
    s.start(vec![]).await.unwrap();
    finished(&s).await;
    assert_eq!(failed.load(Ordering::SeqCst), 1);
    assert_eq!(ok.load(Ordering::SeqCst), 2);
    let p = s.status().await;
    assert_eq!((p.total, p.completed, p.failed), (4, 4, 2));
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM metadata_values WHERE field_name='summary'")
            .fetch_one(&s.store.0)
            .await
            .unwrap();
    assert_eq!(count, 2);
}
#[tokio::test]
async fn cancellation_and_duplicate_job_admission_are_bounded_and_durable() {
    let calls = Arc::new(AtomicUsize::new(0));
    let (_t, _db, s) = fixture(vec![Arc::new(Fake {
        id: "wait".into(),
        fail: false,
        wait: true,
        calls: calls.clone(),
    })])
    .await;
    let g = s.store.add_manual("Waiting").await.unwrap();
    s.store
        .choose_match(&g, "wait", Some("1"), true, None)
        .await
        .unwrap();
    s.start(vec![g.clone()]).await.unwrap();
    assert!(s.start(vec![g.clone()]).await.is_err());
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while calls.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(1), s.cancel())
        .await
        .unwrap()
        .unwrap();
    assert!(s.status().await.cancelled);
    assert!(!s.status().await.running);
    assert_eq!(
        s.store.details(&g).await.unwrap().refresh[0].state,
        "cancelled"
    );
}
#[tokio::test]
async fn manual_cached_artwork_is_selectable_without_network() {
    let (_t, _db, s) = fixture(vec![]).await;
    let g = s.store.add_manual("Offline").await.unwrap();
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(2, 2)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let relative = s.cache.store_bytes(png.get_ref()).unwrap();
    sqlx::query("INSERT INTO artwork_assets VALUES('a',?,'igdb','cover','https://images.igdb.com/never-request.png',?,'Synthetic fixture',0,0,1)").bind(&g).bind(&relative).execute(&s.store.0).await.unwrap();
    s.select_artwork("a").await.unwrap();
    let d = s.store.details(&g).await.unwrap();
    assert!(d.artwork[0].manual && d.artwork[0].selected);
    assert!(!s.artwork_bytes("a").await.unwrap().is_empty());
}
