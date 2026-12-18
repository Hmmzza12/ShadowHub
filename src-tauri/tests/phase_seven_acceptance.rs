//! Explicit opt-in offline fixture. It never reads the user's dataset or credentials.
use shadow_hub_lib::{
    domain::{
        AchievementDefinition, AchievementObservation, AchievementProviderKind,
        AchievementRefreshContext, AchievementRefreshResult, AchievementSnapshot,
        AchievementUnlockState, GameIdentity,
    },
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{achievements::AchievementStore, Database},
    plugins::AchievementProvider,
    providers::local_achievements::LocalAchievementProvider,
};
use std::{io::Cursor, path::PathBuf, sync::Arc};

#[tokio::test]
#[ignore = "creates an isolated portable achievement fixture for native Windows acceptance"]
async fn prepare_portable_achievement_library() {
    let crate_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = crate_root
        .join("target")
        .join(format!("phase-seven-smoke-{}", uuid::Uuid::new_v4()));
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let paths = StoragePaths {
        root: data.clone(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    };
    let database = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO source_instances VALUES('steam-default','steam','Steam',1,1,1); \
         INSERT INTO games VALUES('steam-fixture','Aurora Station Achievement Fixture','aurora station achievement fixture',1,1); \
         INSERT INTO field_provenance VALUES('steam-fixture','title','system',NULL,NULL,1); \
         INSERT INTO game_sources VALUES('steam-fixture-source','steam-fixture','steam-default','5000000','owned',1,1,'Aurora Station Achievement Fixture','aurora station achievement fixture'); \
         INSERT INTO games VALUES('local-fixture','Local Save Achievement Fixture','local save achievement fixture',1,1); \
         INSERT INTO field_provenance VALUES('local-fixture','title','user',NULL,NULL,1);",
    )
    .execute(database.pool())
    .await
    .unwrap();

    let store = AchievementStore::new(database.pool().clone());
    store
        .register_provider(
            "steam-achievements",
            "Steam Achievements",
            AchievementProviderKind::Official,
            1_700_000_000_000,
        )
        .await
        .unwrap();
    store
        .register_provider(
            "local-achievements",
            "SHADOW HUB local",
            AchievementProviderKind::Local,
            1_700_000_000_000,
        )
        .await
        .unwrap();
    store
        .apply(
            "steam-fixture",
            "steam-achievements",
            AchievementProviderKind::Official,
            &steam_snapshot(),
            true,
            None,
        )
        .await
        .unwrap();
    store
        .set_preference(
            "steam-fixture",
            Some("steam-achievements"),
            1_700_000_000_000,
        )
        .await
        .unwrap();

    let cache = ArtworkCache::new(&data).unwrap();
    let mut encoded = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(64, 64)
        .write_to(&mut encoded, image::ImageFormat::Png)
        .unwrap();
    let icon = cache.store_bytes(encoded.get_ref()).unwrap();
    for id in ["ARRIVE", "ARCHIVIST", "SECRET_SIGNAL", "UNTOLD"] {
        store
            .set_icon_path("steam-fixture", "steam-achievements", id, false, &icon)
            .await
            .unwrap();
    }

    let evidence = root.join("Approved synthetic save Ω.json");
    std::fs::write(&evidence, br#"{"chapters":3}"#).unwrap();
    store
        .apply(
            "local-fixture",
            "local-achievements",
            AchievementProviderKind::Local,
            &AchievementSnapshot {
                definitions: vec![AchievementDefinition {
                    id: "THREE_CHAPTERS".into(),
                    display_name: "Three Chapters".into(),
                    description: Some("Reach chapter three in the approved fixture save.".into()),
                    hidden: false,
                    icon_url: None,
                    icon_locked_url: None,
                    global_percent: None,
                }],
                observations: vec![AchievementObservation {
                    id: "THREE_CHAPTERS".into(),
                    state: AchievementUnlockState::Unknown,
                    unlocked_at: None,
                    progress: None,
                }],
                observed_at: 1_700_000_000_000,
            },
            true,
            None,
        )
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO local_achievement_rules VALUES('fixture-rule','local-fixture','local-achievements','THREE_CHAPTERS','json_scalar',?,'{\"key\":\"chapters\",\"operator\":\"gte\",\"value\":3}',1,1700000000000,1700000000000,1700000000000)",
    )
    .bind(evidence.to_string_lossy().into_owned())
    .execute(database.pool())
    .await
    .unwrap();
    let local = LocalAchievementProvider::load(database.pool().clone())
        .await
        .unwrap();
    let result = local
        .refresh(
            &GameIdentity {
                canonical_id: "local-fixture".into(),
                sources: vec![],
                steam_app: None,
                identifiers: vec![],
            },
            &AchievementRefreshContext::new(Arc::default()),
        )
        .await
        .unwrap();
    let AchievementRefreshResult::Complete(snapshot) = result else {
        panic!("synthetic local rule did not complete")
    };
    assert_eq!(
        snapshot.observations[0].state,
        AchievementUnlockState::Unlocked
    );
    store
        .apply(
            "local-fixture",
            "local-achievements",
            AchievementProviderKind::Local,
            &snapshot,
            true,
            None,
        )
        .await
        .unwrap();
    store
        .set_preference(
            "local-fixture",
            Some("local-achievements"),
            1_700_000_000_000,
        )
        .await
        .unwrap();

    database.pool().close().await;
    let reopened = Database::initialize(&paths).await.unwrap();
    let reopened_store = AchievementStore::new(reopened.pool().clone());
    let official = reopened_store
        .items("steam-fixture", "steam-achievements")
        .await
        .unwrap();
    assert_eq!(official.len(), 4);
    assert_eq!(
        official
            .iter()
            .filter(|item| item.state == "unlocked")
            .count(),
        1
    );
    assert!(official.iter().all(|item| item.icon_path.is_some()));
    assert_eq!(
        reopened_store
            .items("local-fixture", "local-achievements")
            .await
            .unwrap()[0]
            .state,
        "unlocked"
    );
    reopened.pool().close().await;
    std::fs::write(
        root.join("portable.txt"),
        "Isolated Phase 7 achievement acceptance",
    )
    .unwrap();
    println!("PHASE_SEVEN_SMOKE_ROOT={}", root.display());
}

fn steam_snapshot() -> AchievementSnapshot {
    let rows = [
        (
            "ARRIVE",
            "First Arrival",
            "Dock at Aurora Station.",
            false,
            AchievementUnlockState::Unlocked,
            Some(1_700_000_000_000),
            Some(74.2),
        ),
        (
            "ARCHIVIST",
            "Station Archivist",
            "Recover every public archive.",
            false,
            AchievementUnlockState::Locked,
            None,
            Some(8.4),
        ),
        (
            "SECRET_SIGNAL",
            "Signal in the Dark",
            "Decode the hidden signal.",
            true,
            AchievementUnlockState::Locked,
            None,
            Some(2.1),
        ),
        (
            "UNTOLD",
            "Unmeasured",
            "A fixture without reported rarity.",
            false,
            AchievementUnlockState::Unknown,
            None,
            None,
        ),
    ];
    AchievementSnapshot {
        definitions: rows
            .iter()
            .map(
                |(id, name, description, hidden, _, _, rarity)| AchievementDefinition {
                    id: (*id).into(),
                    display_name: (*name).into(),
                    description: Some((*description).into()),
                    hidden: *hidden,
                    icon_url: None,
                    icon_locked_url: None,
                    global_percent: *rarity,
                },
            )
            .collect(),
        observations: rows
            .iter()
            .map(
                |(id, _, _, _, state, unlocked_at, _)| AchievementObservation {
                    id: (*id).into(),
                    state: *state,
                    unlocked_at: *unlocked_at,
                    progress: None,
                },
            )
            .collect(),
        observed_at: 1_700_000_000_000,
    }
}
