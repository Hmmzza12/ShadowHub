use shadow_hub_lib::{
    application::{LibraryService, LibrarySnapshotService},
    infrastructure::storage::StoragePaths,
    persistence::{
        collections::{CollectionError, CollectionStore},
        identity::IdentityStore,
        metadata_snapshot::MetadataSnapshot,
        Database, LibraryPageRequest,
    },
};
use tempfile::TempDir;

struct Fixture {
    _temporary: TempDir,
    database: Database,
    collections: CollectionStore,
    library: LibraryService,
}

impl Fixture {
    async fn new() -> Self {
        let temporary = TempDir::new().unwrap();
        let root = temporary.path().to_path_buf();
        let paths = StoragePaths {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root,
        };
        std::fs::create_dir_all(&paths.backups).unwrap();
        let database = Database::initialize(&paths).await.unwrap();
        let fixture = Self {
            collections: CollectionStore(database.pool().clone()),
            library: LibraryService::new(&database),
            database,
            _temporary: temporary,
        };
        fixture.seed().await;
        fixture
    }

    async fn sql(&self, statement: &'static str) {
        sqlx::query(statement)
            .execute(self.database.pool())
            .await
            .unwrap();
    }

    /// Two stores, three games; game-3 is hidden and installed nowhere.
    async fn seed(&self) {
        for statement in [
            "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
            "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('gog-main','gog','GOG',1,1,1)",
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('game-1','Ashen Gate','ashen gate',1,1)",
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('game-2','Neon Harbor','neon harbor',1,1)",
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('game-3','Pale Signal','pale signal',1,1)",
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('a1','game-1','steam-main','1','owned',1,1)",
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('a2','game-2','gog-main','2','owned',1,1)",
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('a3','game-3','steam-main','3','owned',1,1)",
            "INSERT INTO collection_entries (game_id,favorite,status,hidden,updated_at) VALUES('game-2',1,'completed',0,1)",
            "INSERT INTO collection_entries (game_id,favorite,status,hidden,updated_at) VALUES('game-3',0,NULL,1,1)",
        ] {
            self.sql(statement).await;
        }
    }

    async fn titles(&self, filter: &str) -> Vec<String> {
        let page = self
            .library
            .library_page(
                LibraryPageRequest::new(0, 100)
                    .unwrap()
                    .filtered(filter, "")
                    .unwrap(),
            )
            .await
            .unwrap();
        page.items.into_iter().map(|item| item.title).collect()
    }
}

fn ids(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[tokio::test]
async fn collections_are_named_lists_and_status_names_stay_collections() {
    let f = Fixture::new().await;
    let next = f.collections.create("  Next up  ").await.unwrap();
    assert_eq!(next.name, "Next up");
    assert_eq!(next.game_count, 0);

    assert_eq!(
        f.collections.create("next UP").await,
        Err(CollectionError::DuplicateName)
    );
    assert_eq!(
        f.collections.create("   ").await,
        Err(CollectionError::InvalidName)
    );
    assert_eq!(
        f.collections.create(&"x".repeat(81)).await,
        Err(CollectionError::InvalidName)
    );

    // A status name is allowed, and it stays a collection: the status itself is untouched.
    let completed = f.collections.create("Completed").await.unwrap();
    assert_eq!(completed.game_count, 0);
    assert_eq!(f.titles("completed").await, ["Neon Harbor"]);

    let renamed = f.collections.rename(&next.id, "After hours").await.unwrap();
    assert_eq!(renamed.name, "After hours");
    assert_eq!(
        f.collections.rename(&next.id, "completed").await,
        Err(CollectionError::DuplicateName)
    );
    assert_eq!(
        f.collections.rename("missing", "Anything").await,
        Err(CollectionError::NotFound)
    );

    let names: Vec<_> = f
        .collections
        .list()
        .await
        .unwrap()
        .into_iter()
        .map(|c| c.name)
        .collect();
    assert_eq!(names, ["After hours", "Completed"]);
}

#[tokio::test]
async fn members_filter_the_library_and_hidden_games_are_not_counted() {
    let f = Fixture::new().await;
    let list = f.collections.create("Couch co-op").await.unwrap();
    let added = f
        .collections
        .add_games(&list.id, &ids(&["game-1", "game-3", "game-1"]))
        .await
        .unwrap();
    // game-3 is hidden: it is a member but not counted or listed.
    assert_eq!(added.game_count, 1);
    assert_eq!(
        f.collections.of_game("game-1").await.unwrap(),
        std::slice::from_ref(&list.id)
    );
    assert!(f.collections.of_game("game-2").await.unwrap().is_empty());
    assert_eq!(
        f.titles(&format!("collection:{}", list.id)).await,
        ["Ashen Gate"]
    );

    assert_eq!(
        f.collections
            .add_games(&list.id, &ids(&["no-such-game"]))
            .await,
        Err(CollectionError::UnknownGame)
    );
    assert_eq!(
        f.collections.add_games("missing", &ids(&["game-1"])).await,
        Err(CollectionError::NotFound)
    );

    let removed = f
        .collections
        .remove_games(&list.id, &ids(&["game-1"]))
        .await
        .unwrap();
    assert_eq!(removed.game_count, 0);

    // Deleting a collection never deletes games.
    f.collections.delete(&list.id).await.unwrap();
    assert_eq!(f.titles("all").await, ["Ashen Gate", "Neon Harbor"]);
    assert_eq!(
        f.collections.delete(&list.id).await,
        Err(CollectionError::NotFound)
    );
}

#[tokio::test]
async fn sidebar_counts_cover_lists_statuses_and_each_store() {
    let f = Fixture::new().await;
    f.sql("INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i1','a1','loc-1','installed',NULL,1,1)")
        .await;
    let counts = f.library.counts().await.unwrap();
    assert_eq!(counts.all, 2, "the hidden game is left out");
    assert_eq!(counts.favorites, 1);
    assert_eq!(counts.installed, 1);
    assert_eq!(counts.completed, 1);
    assert_eq!(counts.wanted, 0);
    let stores: Vec<_> = counts
        .sources
        .iter()
        .map(|s| (s.display_name.as_str(), s.count))
        .collect();
    assert_eq!(stores, [("GOG", 1), ("Steam", 1)]);

    assert_eq!(f.titles("source:steam-main").await, ["Ashen Gate"]);
    assert_eq!(f.titles("source:gog-main").await, ["Neon Harbor"]);
    assert!(LibraryPageRequest::new(0, 10)
        .unwrap()
        .filtered("source:x'; DROP TABLE games;--", "")
        .is_err());
}

#[tokio::test]
async fn a_merged_game_keeps_every_collection_it_was_in() {
    let f = Fixture::new().await;
    let a = f.collections.create("A").await.unwrap();
    let b = f.collections.create("B").await.unwrap();
    f.collections
        .add_games(&a.id, &ids(&["game-1"]))
        .await
        .unwrap();
    f.collections
        .add_games(&b.id, &ids(&["game-2"]))
        .await
        .unwrap();
    let revision = f.library.revision().await.unwrap();
    let survivor = IdentityStore::new(f.database.pool().clone())
        .merge(ids(&["game-1", "game-2"]), revision)
        .await
        .unwrap();
    for collection in [&a, &b] {
        let members: Vec<String> =
            sqlx::query_scalar("SELECT game_id FROM user_collection_members WHERE collection_id=?")
                .bind(&collection.id)
                .fetch_all(f.database.pool())
                .await
                .unwrap();
        assert_eq!(
            members,
            std::slice::from_ref(&survivor),
            "{}",
            collection.name
        );
    }
}

#[tokio::test]
async fn library_snapshots_carry_collections_and_older_snapshots_still_load() {
    let f = Fixture::new().await;
    let list = f.collections.create("After hours").await.unwrap();
    f.collections
        .add_games(&list.id, &ids(&["game-1"]))
        .await
        .unwrap();
    let json = LibrarySnapshotService::new(&f.database)
        .export_json()
        .await
        .unwrap();
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    let metadata = &value["metadata"];
    assert_eq!(metadata["userCollections"][0]["name"], "After hours");
    assert_eq!(metadata["userCollectionMembers"][0]["gameId"], "game-1");

    let mut older = metadata.clone();
    older.as_object_mut().unwrap().remove("userCollections");
    older
        .as_object_mut()
        .unwrap()
        .remove("userCollectionMembers");
    let parsed: MetadataSnapshot = serde_json::from_value(older).unwrap();
    assert!(parsed.user_collections.is_empty());
}
