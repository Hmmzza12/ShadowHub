use std::{
    collections::VecDeque,
    io::Cursor,
    sync::{Arc, Mutex},
};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::achievement_service::AchievementService,
    domain::{
        AchievementFetchResult, AchievementProviderKind, AchievementRefreshContext,
        AchievementRefreshResult, AchievementSnapshot, AchievementUnlockState, Availability,
        GameIdentity, ProviderError, ProviderId,
    },
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{
        achievements::AchievementStore, identity::IdentityStore, Database, LibraryPageRequest,
        LibraryStore, SnapshotStore,
    },
    plugins::{AchievementProvider, AchievementProviderRegistry},
};

struct FakeProvider {
    id: ProviderId,
    kind: AchievementProviderKind,
    results: Mutex<VecDeque<Result<AchievementRefreshResult, ProviderError>>>,
    delay_ms: u64,
}

#[async_trait]
impl AchievementProvider for FakeProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        "Fixture achievements"
    }
    fn kind(&self) -> AchievementProviderKind {
        self.kind
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Availability::Available)
    }
    fn supports(&self, _: &GameIdentity) -> bool {
        true
    }
    async fn fetch(&self, _: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        Ok(AchievementFetchResult::Unsupported)
    }
    async fn refresh(
        &self,
        _: &GameIdentity,
        _: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        if self.delay_ms > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(self.delay_ms)).await;
        }
        self.results
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Ok(AchievementRefreshResult::Unsupported))
    }
}

fn paths(root: &std::path::Path) -> StoragePaths {
    StoragePaths {
        root: root.into(),
        database: root.join("library.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    }
}

async fn open_database(root: &std::path::Path) -> Database {
    std::fs::create_dir_all(root.join("backups")).unwrap();
    let database = Database::initialize(&paths(root)).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO source_instances VALUES('source','fixture','Fixture',1,1,1); \
         INSERT INTO games VALUES('game','Game','game',1,1); \
         INSERT INTO field_provenance VALUES('game','title','system',NULL,NULL,1); \
         INSERT INTO game_sources VALUES('association','game','source','external','owned',1,1,'Game','game');",
    )
    .execute(database.pool())
    .await
    .unwrap();
    database
}

fn snapshot(state: AchievementUnlockState) -> AchievementSnapshot {
    AchievementSnapshot {
        definitions: vec![shadow_hub_lib::domain::AchievementDefinition {
            id: "FIRST".into(),
            display_name: "First".into(),
            description: Some("Fixture".into()),
            hidden: false,
            icon_url: None,
            icon_locked_url: None,
            global_percent: Some(4.25),
        }],
        observations: vec![shadow_hub_lib::domain::AchievementObservation {
            id: "FIRST".into(),
            state,
            unlocked_at: (state == AchievementUnlockState::Unlocked).then_some(2_000),
            progress: None,
        }],
        observed_at: 2_000,
    }
}

#[tokio::test]
async fn unsupported_game_details_return_a_serializable_empty_summary() {
    let temp = tempfile::tempdir().unwrap();
    let database = open_database(temp.path()).await;
    let service = AchievementService::new(
        AchievementStore::new(database.pool().clone()),
        ArtworkCache::new(temp.path()).unwrap(),
        Arc::new(AchievementProviderRegistry::new(Vec::new()).unwrap()),
    )
    .await
    .unwrap();
    let details = tokio::time::timeout(std::time::Duration::from_secs(1), service.details("game"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(details.total, 0);
    assert!(details.provider_id.is_none());
    assert!(details.completion_percent.is_none());
    let json = serde_json::to_value(details).unwrap();
    assert_eq!(json["items"], serde_json::json!([]));
}

#[tokio::test]
async fn provider_failure_is_isolated_and_explicit_local_selection_uses_offline_cache() {
    let temp = tempfile::tempdir().unwrap();
    let database = open_database(temp.path()).await;
    let official: Arc<dyn AchievementProvider> = Arc::new(FakeProvider {
        id: "official-fixture".into(),
        kind: AchievementProviderKind::Official,
        results: Mutex::new(VecDeque::from([Err(ProviderError::Safe {
            code: "network_unavailable",
        })])),
        delay_ms: 0,
    });
    let local: Arc<dyn AchievementProvider> = Arc::new(FakeProvider {
        id: "local-fixture".into(),
        kind: AchievementProviderKind::Local,
        results: Mutex::new(VecDeque::from([Ok(AchievementRefreshResult::Complete(
            snapshot(AchievementUnlockState::Unlocked),
        ))])),
        delay_ms: 0,
    });
    let service = AchievementService::new(
        AchievementStore::new(database.pool().clone()),
        ArtworkCache::new(temp.path()).unwrap(),
        Arc::new(AchievementProviderRegistry::new([local, official]).unwrap()),
    )
    .await
    .unwrap();

    assert!(service.refresh("game", None).await.is_err());
    assert_eq!(
        service.details("game").await.unwrap().sync.unwrap().state,
        "failed"
    );
    service
        .set_preference("game", Some("local-fixture"))
        .await
        .unwrap();
    let details = service
        .refresh("game", Some("local-fixture"))
        .await
        .unwrap();
    assert_eq!(details.provider_id.as_deref(), Some("local-fixture"));
    assert_eq!(details.unlocked, 1);
    assert_eq!(details.completion_percent, Some(100.0));
    assert_eq!(details.items[0].evidence_kind, "local");
    assert_eq!(details.providers.len(), 2);
    let page = LibraryStore::new(database.pool().clone())
        .page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(page.items[0].achievement_total, 1);
    assert_eq!(page.items[0].achievement_unlocked, 1);

    let reopened = service.details("game").await.unwrap();
    assert_eq!(reopened.items[0].state, "unlocked");
    assert!(reopened.message.to_lowercase().contains("cached"));
}

#[tokio::test]
async fn cancellation_drops_an_in_flight_provider_future_promptly() {
    let temp = tempfile::tempdir().unwrap();
    let database = open_database(temp.path()).await;
    let slow: Arc<dyn AchievementProvider> = Arc::new(FakeProvider {
        id: "slow-fixture".into(),
        kind: AchievementProviderKind::Local,
        results: Mutex::new(VecDeque::from([Ok(AchievementRefreshResult::Complete(
            snapshot(AchievementUnlockState::Unlocked),
        ))])),
        delay_ms: 30_000,
    });
    let service = AchievementService::new(
        AchievementStore::new(database.pool().clone()),
        ArtworkCache::new(temp.path()).unwrap(),
        Arc::new(AchievementProviderRegistry::new([slow]).unwrap()),
    )
    .await
    .unwrap();
    let running = service.clone();
    let task = tokio::spawn(async move { running.refresh("game", None).await });
    let mut cancelled = false;
    for _ in 0..100 {
        if service.cancel("game", "slow-fixture").await.is_ok() {
            cancelled = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(cancelled);
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    assert_eq!(
        AchievementStore::new(database.pool().clone())
            .sync_view("game", "slow-fixture")
            .await
            .unwrap()
            .unwrap()
            .state,
        "cancelled"
    );
}

#[tokio::test]
async fn incomplete_and_repeated_sync_never_regress_confirmed_unlocks_or_duplicate_rows() {
    let temp = tempfile::tempdir().unwrap();
    let database = open_database(temp.path()).await;
    let store = AchievementStore::new(database.pool().clone());
    store
        .register_provider("official", "Official", AchievementProviderKind::Official, 1)
        .await
        .unwrap();
    let cache = ArtworkCache::new(temp.path()).unwrap();
    let mut encoded = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(8, 8)
        .write_to(&mut encoded, image::ImageFormat::Png)
        .unwrap();
    let icon = cache.store_bytes(encoded.get_ref()).unwrap();
    assert!(!cache.read(&icon).unwrap().is_empty());
    store
        .apply(
            "game",
            "official",
            AchievementProviderKind::Official,
            &snapshot(AchievementUnlockState::Unlocked),
            true,
            None,
        )
        .await
        .unwrap();
    store
        .set_icon_path("game", "official", "FIRST", false, &icon)
        .await
        .unwrap();
    let mut later = snapshot(AchievementUnlockState::Locked);
    later.observed_at = 3_000;
    store
        .apply(
            "game",
            "official",
            AchievementProviderKind::Official,
            &later,
            false,
            Some("partial fixture"),
        )
        .await
        .unwrap();
    store
        .apply(
            "game",
            "official",
            AchievementProviderKind::Official,
            &later,
            false,
            Some("repeat"),
        )
        .await
        .unwrap();
    let items = store.items("game", "official").await.unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].state, "unlocked");
    assert_eq!(items[0].unlocked_at, Some(2_000));
    assert_eq!(items[0].icon_path.as_deref(), Some(icon.as_str()));
    assert_eq!(
        store
            .sync_view("game", "official")
            .await
            .unwrap()
            .unwrap()
            .state,
        "incomplete"
    );
    assert!(store
        .correct("game", "official", "FIRST", false, "not allowed", 4_000)
        .await
        .is_err());
}

#[tokio::test]
async fn local_corrections_and_identity_changes_remain_provider_scoped_and_snapshot_safe() {
    let temp = tempfile::tempdir().unwrap();
    let database = open_database(temp.path()).await;
    sqlx::raw_sql(
        "INSERT INTO source_instances VALUES('source-2','fixture-2','Fixture 2',1,1,1); \
         INSERT INTO games VALUES('game-2','Game 2','game 2',1,1); \
         INSERT INTO field_provenance VALUES('game-2','title','system',NULL,NULL,1); \
         INSERT INTO game_sources VALUES('association-2','game-2','source-2','external-2','owned',1,1,'Game 2','game 2');",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let store = AchievementStore::new(database.pool().clone());
    store
        .register_provider("local", "Local", AchievementProviderKind::Local, 1)
        .await
        .unwrap();
    store
        .apply(
            "game-2",
            "local",
            AchievementProviderKind::Local,
            &snapshot(AchievementUnlockState::Locked),
            true,
            None,
        )
        .await
        .unwrap();
    store
        .correct("game-2", "local", "FIRST", true, "Verified in save", 3_000)
        .await
        .unwrap();
    assert_eq!(
        store.items("game-2", "local").await.unwrap()[0].evidence_kind,
        "user"
    );

    let identity = IdentityStore::new(database.pool().clone());
    assert_eq!(
        identity
            .merge(vec!["game".into(), "game-2".into()], 0)
            .await
            .unwrap(),
        "game"
    );
    assert_eq!(
        store.items("game", "local").await.unwrap()[0].state,
        "unlocked"
    );
    identity
        .split("game", vec!["association-2".into()], 1)
        .await
        .unwrap();
    assert_eq!(store.items("game", "local").await.unwrap().len(), 1);

    let exported = SnapshotStore::new(&database).export().await.unwrap();
    assert_eq!(exported.achievements.corrections.len(), 1);
    let target = tempfile::tempdir().unwrap();
    let target_database = open_database(target.path()).await;
    sqlx::raw_sql("DELETE FROM game_sources; DELETE FROM field_provenance; DELETE FROM games; DELETE FROM source_instances;")
        .execute(target_database.pool()).await.unwrap();
    SnapshotStore::new(&target_database)
        .replace_with(&exported)
        .await
        .unwrap();
    assert_eq!(
        SnapshotStore::new(&target_database)
            .export()
            .await
            .unwrap()
            .achievements,
        exported.achievements
    );
}
