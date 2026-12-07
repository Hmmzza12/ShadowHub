use shadow_hub_lib::{
    domain::*,
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryStore},
};
use std::path::PathBuf;
struct Fixture {
    _temp: tempfile::TempDir,
    pub database: Database,
    pub store: LibraryStore,
    pub paths: StoragePaths,
}
impl Fixture {
    async fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let paths = StoragePaths {
            root: root.into(),
            database: root.join("library.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
        };
        let database = Database::initialize(&paths).await.unwrap();
        let store = LibraryStore::new(database.pool().clone());
        for id in ["steam", "gog", "epic"] {
            store
                .register_source(&id.into(), &id.into(), id)
                .await
                .unwrap();
        }
        Self {
            _temp: temp,
            database,
            store,
            paths,
        }
    }
    async fn ingest(&self, games: Vec<ScanObservation>) {
        self.store
            .ingest_batch(ScanContext::default().batch(games).unwrap())
            .await
            .unwrap();
    }
    async fn count(&self) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM games")
            .fetch_one(self.database.pool())
            .await
            .unwrap()
    }
    async fn game(&self, source: &str, id: &str) -> String {
        sqlx::query_scalar(
            "SELECT game_id FROM game_sources WHERE source_instance_id=? AND external_id=?",
        )
        .bind(source)
        .bind(id)
        .fetch_one(self.database.pool())
        .await
        .unwrap()
    }
}
fn observation(source: &str, id: &str, title: &str, path: Option<&str>) -> ScanObservation {
    ScanObservation {
        reported_playtime_ms: None,
        reported_last_played_at: None,
        game: SourceGameRef {
            source_instance_id: source.into(),
            source_game_id: id.into(),
        },
        title: Some(title.into()),
        identifiers: vec![],
        ownership: OwnershipState::Owned,
        installations: path
            .into_iter()
            .map(|p| InstallationObservation {
                location_key: p.into(),
                state: InstallationState::Installed,
                install_path: Some(PathBuf::from(p)),
            })
            .collect(),
    }
}

#[tokio::test]
async fn title_alone_and_separate_installations_never_merge() {
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "Game", None),
        observation("gog", "2", "Game", None),
    ])
    .await;
    assert_eq!(f.count().await, 2);
    f.ingest(vec![
        observation("steam", "1", "Game", Some(r"C:\Steam\Game")),
        observation("gog", "2", "Game", Some(r"C:\GOG\Game")),
    ])
    .await;
    assert_eq!(f.count().await, 2);
}
#[tokio::test]
async fn unicode_title_and_shared_install_path_merge_three_sources_idempotently() {
    let f = Fixture::new().await;
    let games = vec![
        observation("steam", "1", "Café™: Two", Some(r"C:\Games\Café")),
        observation("gog", "2", "Cafe\u{301} - Two", Some(r"c:\games\café")),
        observation("epic", "3", "CAFÉ TWO", Some(r"C:/Games/Café")),
    ];
    f.ingest(games.clone()).await;
    assert_eq!(f.count().await, 1);
    let revision = f.store.revision().await.unwrap();
    f.ingest(games).await;
    assert_eq!(f.store.revision().await.unwrap(), revision);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM game_sources")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        3
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM installations")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        3
    );
    f.database.pool().close().await;
    let db = Database::initialize(&f.paths).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        1
    );
}
#[tokio::test]
async fn editions_remakes_demos_dlc_and_sequels_remain_distinct() {
    for suffix in [
        "Remastered",
        "Remake",
        "Definitive Edition",
        "GOTY",
        "Deluxe",
        "Complete",
        "Director's Cut",
        "Demo",
        "Beta",
        "DLC",
        "Episode 2",
        "Chapter 2",
        "2",
    ] {
        let f = Fixture::new().await;
        f.ingest(vec![
            observation("steam", "1", "Game", Some(r"C:\Games\Game")),
            observation(
                "gog",
                "2",
                &format!("Game {suffix}"),
                Some(r"C:\Games\Game"),
            ),
        ])
        .await;
        assert_eq!(f.count().await, 2, "{suffix}");
    }
}
#[tokio::test]
async fn equivalent_edition_spelling_can_merge_with_installation_evidence() {
    let f = Fixture::new().await;
    f.ingest(vec![
        observation(
            "steam",
            "1",
            "Game: Game of the Year Edition",
            Some(r"C:\Games\Game"),
        ),
        observation("gog", "2", "Game GOTY Edition", Some(r"C:\Games\Game")),
    ])
    .await;
    assert_eq!(f.count().await, 1);
}
#[tokio::test]
async fn explicit_shared_ids_merge_but_conflicting_ids_veto() {
    let f = Fixture::new().await;
    let mut a = observation("steam", "1", "Name", None);
    let mut b = observation("gog", "2", "Localized name", None);
    a.identifiers = vec![ExternalIdentifier {
        namespace: "trusted:fixture".into(),
        value: "shared".into(),
    }];
    b.identifiers = a.identifiers.clone();
    f.ingest(vec![a, b]).await;
    assert_eq!(f.count().await, 1);
    let f = Fixture::new().await;
    let mut a = observation("steam", "1", "Game", Some(r"C:\Games\Game"));
    let mut b = observation("gog", "2", "Game", Some(r"C:\Games\Game"));
    a.identifiers = vec![ExternalIdentifier {
        namespace: "fixture".into(),
        value: "1".into(),
    }];
    b.identifiers = vec![ExternalIdentifier {
        namespace: "fixture".into(),
        value: "2".into(),
    }];
    f.ingest(vec![a, b]).await;
    assert_eq!(f.count().await, 2);
}
#[tokio::test]
async fn ambiguous_same_source_candidates_are_not_greedily_merged() {
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "Game", Some(r"C:\Games\Game")),
        observation("gog", "2", "Game", Some(r"C:\Games\Game")),
        observation("gog", "3", "Game", Some(r"C:\Games\Game")),
    ])
    .await;
    assert_eq!(f.count().await, 3);
}
#[tokio::test]
async fn user_title_and_sessions_survive_automatic_merge() {
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "Game", None),
        observation("gog", "2", "Game", None),
    ])
    .await;
    let id = f.game("gog", "2").await;
    sqlx::query("UPDATE games SET title='My personal title' WHERE id=?")
        .bind(&id)
        .execute(f.database.pool())
        .await
        .unwrap();
    sqlx::query(
        "UPDATE field_provenance SET provenance_kind='user',game_source_id=NULL WHERE game_id=?",
    )
    .bind(&id)
    .execute(f.database.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO play_sessions VALUES('session',?,10,20,10)")
        .bind(&id)
        .execute(f.database.pool())
        .await
        .unwrap();
    f.ingest(vec![
        observation("steam", "1", "Game", Some(r"C:\Games\Game")),
        observation("gog", "2", "Game", Some(r"C:\Games\Game")),
    ])
    .await;
    assert_eq!(f.count().await, 1);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        "My personal title"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM play_sessions p JOIN games g ON g.id=p.game_id"
        )
        .fetch_one(f.database.pool())
        .await
        .unwrap(),
        1
    );
}
#[tokio::test]
async fn durable_separation_vetoes_direct_and_transitive_matching() {
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "Game", None),
        observation("gog", "2", "Game", None),
    ])
    .await;
    let ids = sqlx::query_scalar::<_, String>("SELECT id FROM game_sources ORDER BY id")
        .fetch_all(f.database.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO association_decisions VALUES(?,?,'separate','user','User split',1)")
        .bind(&ids[0])
        .bind(&ids[1])
        .execute(f.database.pool())
        .await
        .unwrap();
    f.ingest(vec![
        observation("steam", "1", "Game", Some(r"C:\Games\Game")),
        observation("gog", "2", "Game", Some(r"C:\Games\Game")),
        observation("epic", "3", "Game", Some(r"C:\Games\Game")),
    ])
    .await;
    assert_ne!(f.game("steam", "1").await, f.game("gog", "2").await);
}

#[tokio::test]
async fn manual_merge_preserves_conflicting_user_values_sessions_and_repeat_scans() {
    use shadow_hub_lib::persistence::identity::IdentityStore;
    let f = Fixture::new().await;
    let games = vec![
        observation("steam", "1", "First", Some(r"C:\First")),
        observation("gog", "2", "Second", Some(r"C:\Second")),
        observation("epic", "3", "Third", None),
    ];
    f.ingest(games.clone()).await;
    let ids = vec![
        f.game("steam", "1").await,
        f.game("gog", "2").await,
        f.game("epic", "3").await,
    ];
    sqlx::query("UPDATE field_provenance SET provenance_kind='user',game_source_id=NULL")
        .execute(f.database.pool())
        .await
        .unwrap();
    for (n, id) in ids.iter().enumerate() {
        sqlx::query("INSERT INTO play_sessions VALUES(?,?,1,2,1)")
            .bind(n.to_string())
            .bind(id)
            .execute(f.database.pool())
            .await
            .unwrap();
    }
    let store = IdentityStore::new(f.database.pool().clone());
    assert_eq!(
        store
            .merge(ids.clone(), f.store.revision().await.unwrap())
            .await
            .unwrap(),
        ids[0]
    );
    assert_eq!(f.count().await, 1);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM merge_preserved_fields WHERE provenance_kind='user'"
        )
        .fetch_one(f.database.pool())
        .await
        .unwrap(),
        2
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM play_sessions")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        3
    );
    f.ingest(games).await;
    assert_eq!(f.count().await, 1);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        "First"
    );
}

#[tokio::test]
async fn manual_merge_rejects_stale_duplicate_missing_selections_and_rolls_back() {
    use shadow_hub_lib::persistence::identity::IdentityStore;
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "First", None),
        observation("steam", "2", "Second", None),
    ])
    .await;
    let ids = vec![f.game("steam", "1").await, f.game("steam", "2").await];
    let revision = f.store.revision().await.unwrap();
    let store = IdentityStore::new(f.database.pool().clone());
    assert!(store.merge(ids.clone(), revision - 1).await.is_err());
    assert!(store
        .merge(vec![ids[0].clone(), ids[0].clone()], revision)
        .await
        .is_err());
    assert!(store
        .merge(vec![ids[0].clone(), "missing".into()], revision)
        .await
        .is_err());
    sqlx::raw_sql("CREATE TRIGGER fail_merge BEFORE DELETE ON games BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;").execute(f.database.pool()).await.unwrap();
    assert!(store.merge(ids.clone(), revision).await.is_err());
    assert_eq!(f.count().await, 2);
    assert_eq!(f.store.revision().await.unwrap(), revision);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM association_decisions")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        0
    );
    sqlx::query("DROP TRIGGER fail_merge")
        .execute(f.database.pool())
        .await
        .unwrap();
    store.merge(ids, revision).await.unwrap();
    assert_eq!(f.count().await, 1);
}

#[tokio::test]
async fn split_moves_installations_keeps_sessions_and_survives_restart_and_remerge() {
    use shadow_hub_lib::persistence::identity::IdentityStore;
    let f = Fixture::new().await;
    let games = vec![
        observation("steam", "1", "Game", Some(r"C:\Games\Game")),
        observation("gog", "2", "Game", Some(r"C:\Games\Game")),
    ];
    f.ingest(games.clone()).await;
    let original = f.game("steam", "1").await;
    let selected: String =
        sqlx::query_scalar("SELECT id FROM game_sources WHERE source_instance_id='gog'")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    sqlx::query("INSERT INTO play_sessions VALUES('session',?,1,2,1)")
        .bind(&original)
        .execute(f.database.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO preferred_game_sources VALUES(?,?)")
        .bind(&original)
        .bind(&selected)
        .execute(f.database.pool())
        .await
        .unwrap();
    let store = IdentityStore::new(f.database.pool().clone());
    let split = store
        .split(
            &original,
            vec![selected.clone()],
            f.store.revision().await.unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(f.count().await, 2);
    assert_eq!(f.game("gog", "2").await, split);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT game_id FROM play_sessions")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        original
    );
    assert_eq!(sqlx::query_scalar::<_,String>("SELECT gs.game_id FROM installations i JOIN game_sources gs ON gs.id=i.game_source_id WHERE gs.id=?").bind(&selected).fetch_one(f.database.pool()).await.unwrap(),split);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT game_id FROM preferred_game_sources")
            .fetch_one(f.database.pool())
            .await
            .unwrap(),
        split
    );
    f.database.pool().close().await;
    let database = Database::initialize(&f.paths).await.unwrap();
    let library = LibraryStore::new(database.pool().clone());
    library
        .ingest_batch(ScanContext::default().batch(games).unwrap())
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        2
    );
    let store = IdentityStore::new(database.pool().clone());
    store
        .merge(
            vec![original.clone(), split],
            library.revision().await.unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM association_decisions WHERE decision='separate'"
        )
        .fetch_one(database.pool())
        .await
        .unwrap(),
        0
    );
    database.pool().close().await;
    let reopened = Database::initialize(&f.paths).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(reopened.pool())
            .await
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn split_user_title_is_copied_and_invalid_or_failed_splits_roll_back() {
    use shadow_hub_lib::persistence::identity::IdentityStore;
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "Game", Some(r"C:\Games\Game")),
        observation("gog", "2", "Game", Some(r"C:\Games\Game")),
    ])
    .await;
    let original = f.game("steam", "1").await;
    let ids = sqlx::query_scalar::<_, String>("SELECT id FROM game_sources ORDER BY id")
        .fetch_all(f.database.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE games SET title='Personal title'")
        .execute(f.database.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE field_provenance SET provenance_kind='user',game_source_id=NULL")
        .execute(f.database.pool())
        .await
        .unwrap();
    let store = IdentityStore::new(f.database.pool().clone());
    let revision = f.store.revision().await.unwrap();
    assert!(store.split(&original, ids.clone(), revision).await.is_err());
    assert!(store
        .split(&original, vec!["foreign".into()], revision)
        .await
        .is_err());
    sqlx::raw_sql("CREATE TRIGGER fail_split BEFORE UPDATE OF game_id ON game_sources BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;").execute(f.database.pool()).await.unwrap();
    assert!(store
        .split(&original, vec![ids[0].clone()], revision)
        .await
        .is_err());
    assert_eq!(f.count().await, 1);
    assert_eq!(f.store.revision().await.unwrap(), revision);
    sqlx::query("DROP TRIGGER fail_split")
        .execute(f.database.pool())
        .await
        .unwrap();
    store
        .split(&original, vec![ids[0].clone()], revision)
        .await
        .unwrap();
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM games g JOIN field_provenance p ON p.game_id=g.id WHERE g.title='Personal title' AND p.provenance_kind='user'").fetch_one(f.database.pool()).await.unwrap(),2);
}

#[tokio::test]
async fn preferred_source_is_membership_checked_and_survives_reopen() {
    use shadow_hub_lib::persistence::{identity::IdentityStore, LibraryPageRequest};
    let f = Fixture::new().await;
    f.ingest(vec![
        observation("steam", "1", "Game", Some(r"C:\Game")),
        observation("gog", "2", "Game", Some(r"C:\Game")),
        observation("epic", "3", "Other", None),
    ])
    .await;
    let game = f.game("steam", "1").await;
    let selected: String =
        sqlx::query_scalar("SELECT id FROM game_sources WHERE source_instance_id='gog'")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    let foreign: String =
        sqlx::query_scalar("SELECT id FROM game_sources WHERE source_instance_id='epic'")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    let store = IdentityStore::new(f.database.pool().clone());
    let revision = f.store.revision().await.unwrap();
    assert!(store
        .preferred(&game, Some(&foreign), revision)
        .await
        .is_err());
    store
        .preferred(&game, Some(&selected), revision)
        .await
        .unwrap();
    f.database.pool().close().await;
    let db = Database::initialize(&f.paths).await.unwrap();
    let library = LibraryStore::new(db.pool().clone());
    let page = library
        .page(LibraryPageRequest::new(0, 20).unwrap())
        .await
        .unwrap();
    assert_eq!(
        page.items
            .iter()
            .find(|g| g.id.as_str() == game)
            .unwrap()
            .preferred_source_id
            .as_deref(),
        Some(selected.as_str())
    );
    IdentityStore::new(db.pool().clone())
        .preferred(&game, None, page.revision)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM preferred_game_sources")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        0
    );
}
