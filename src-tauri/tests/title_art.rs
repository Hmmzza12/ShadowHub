//! D81: a game added by hand or found by a folder scan gets its art from Steam's public store by title;
//! art the person picked is never replaced, a title that matches nothing keeps its title tile, and a
//! store that cannot be reached is simply asked again. The store and the picture download are replaced
//! by scripted ones: nothing here touches the network.
use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        store_service::{Assets, Browse, FeedItem, StoreFeed, StorePrice},
        title_art::{PictureFetcher, TitleArtService},
    },
    domain::*,
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryStore},
};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicI64, Ordering},
        Arc,
    },
};
use tempfile::TempDir;

/// Steam's store as the tests script it: a few games by title, and a switch for "unreachable".
#[derive(Default)]
struct Store {
    down: AtomicBool,
    searches: std::sync::Mutex<Vec<String>>,
}
#[async_trait]
impl StoreFeed for Store {
    async fn assets(&self, ids: &[String]) -> Result<HashMap<String, Assets>, String> {
        Ok(ids
            .iter()
            .map(|id| {
                let url =
                    |name: &str| Some(format!("https://shared.akamai.steamstatic.com/{id}/{name}"));
                (
                    id.clone(),
                    Assets {
                        portrait: url("cover.jpg"),
                        header: url("header.jpg"),
                        hero: url("hero.jpg"),
                        logo: url("logo.png"),
                        icon: url("icon.jpg"),
                    },
                )
            })
            .collect())
    }
    async fn browse(&self, _: Browse) -> Result<Vec<FeedItem>, String> {
        Ok(vec![])
    }
    async fn search(&self, term: &str) -> Result<Vec<FeedItem>, String> {
        self.searches.lock().unwrap().push(term.to_owned());
        if self.down.load(Ordering::SeqCst) {
            return Err("The store could not be reached.".into());
        }
        let item = |id: &str, title: &str| FeedItem {
            store: "steam",
            external_id: id.into(),
            title: title.into(),
            price: None::<StorePrice>,
            coming_soon: false,
            header: None,
            cover: None,
            free: None,
        };
        Ok(match term.to_lowercase().as_str() {
            "elden ring" => vec![
                item("2622380", "ELDEN RING NIGHTREIGN"),
                item("1245620", "ELDEN RING"),
            ],
            // Only a sequel and a soundtrack: no game with this name.
            "hades" => vec![item("1145350", "Hades II"), item("9", "Hades Soundtrack")],
            _ => vec![],
        })
    }
    async fn prices(&self, _: &[String]) -> Result<HashMap<String, StorePrice>, String> {
        Ok(HashMap::new())
    }
}

/// A download that stores nothing and answers with a file name.
struct Fetch;
#[async_trait]
impl PictureFetcher for Fetch {
    async fn fetch(&self, url: &str) -> Result<String, String> {
        Ok(url
            .replace("https://shared.akamai.steamstatic.com/", "")
            .replace('/', "-"))
    }
}

async fn database() -> (TempDir, Database) {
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
    (temporary, database)
}

/// One game seen by a source, installed in `folder`.
async fn add(
    db: &Database,
    instance: &str,
    kind: &str,
    id: &str,
    title: &str,
    folder: &std::path::Path,
) -> String {
    let library = LibraryStore::new(db.pool().clone());
    library
        .register_source(&instance.into(), &kind.into(), instance)
        .await
        .unwrap();
    library
        .ingest_batch(
            ScanContext::default()
                .batch(vec![ScanObservation {
                    game: SourceGameRef {
                        source_instance_id: instance.into(),
                        source_game_id: id.into(),
                    },
                    title: Some(title.into()),
                    identifiers: vec![],
                    reported_playtime_ms: None,
                    reported_last_played_at: None,
                    ownership: OwnershipState::Owned,
                    installations: vec![InstallationObservation {
                        location_key: "fixture".into(),
                        state: InstallationState::Installed,
                        install_path: Some(folder.to_path_buf()),
                    }],
                }])
                .unwrap(),
        )
        .await
        .unwrap();
    sqlx::query_scalar(
        "SELECT game_id FROM game_sources WHERE source_instance_id=? AND external_id=?",
    )
    .bind(instance)
    .bind(id)
    .fetch_one(db.pool())
    .await
    .unwrap()
}

async fn selected(db: &Database, game: &str) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT kind, provider_id, relative_path FROM artwork_assets WHERE game_id=? AND selected=1 ORDER BY kind",
    )
    .bind(game)
    .fetch_all(db.pool())
    .await
    .unwrap()
}

struct World {
    _data: TempDir,
    _folder: TempDir,
    db: Database,
    store: Arc<Store>,
    clock: Arc<AtomicI64>,
    service: TitleArtService,
    elden: String,
    hades: String,
    nameless: String,
    steam: String,
}

async fn world() -> World {
    let (data, db) = database().await;
    let folder = TempDir::new().unwrap();
    let path = folder.path();
    // By hand, with a title as typed; by a folder scan, with a folder name full of noise; a title Steam
    // has no exact game for; one no store knows; and a Steam game, which this never touches.
    let elden = add(&db, "manual-local", "manual", "m1", "Elden Ring™", path).await;
    let hades = add(
        &db,
        "folder-local",
        "folder",
        "f1",
        "Hades [GOG] (2020) v1.38",
        path,
    )
    .await;
    let nameless = add(
        &db,
        "folder-local",
        "folder",
        "f2",
        "Xqzv_Unknown.Thing v2.0.1",
        path,
    )
    .await;
    let steam = add(&db, "steam-main", "steam", "620", "Portal 2", path).await;
    let store = Arc::new(Store::default());
    let clock = Arc::new(AtomicI64::new(1_000));
    let ticking = clock.clone();
    let service = TitleArtService::new(
        db.pool().clone(),
        store.clone(),
        Arc::new(Fetch),
        Arc::new(move || ticking.load(Ordering::SeqCst)),
    );
    World {
        _data: data,
        _folder: folder,
        db,
        store,
        clock,
        service,
        elden,
        hades,
        nameless,
        steam,
    }
}

#[tokio::test]
async fn games_no_store_manages_are_looked_up_by_title_and_filled() {
    let w = world().await;
    // Only the games added by hand or by a scan are looked up; a Steam game has its own pictures.
    let pending: Vec<String> = w
        .service
        .pending()
        .await
        .unwrap()
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert_eq!(pending.len(), 3);
    assert!(!pending.contains(&w.steam));

    assert_eq!(w.service.run_once(false).await.unwrap(), 4);
    // An exact title ("ELDEN RING", not the game with more in its name): all four kinds.
    let art = selected(&w.db, &w.elden).await;
    assert_eq!(
        art.iter()
            .map(|(kind, provider, _)| (kind.as_str(), provider.as_str()))
            .collect::<Vec<_>>(),
        [
            ("cover", "steam-store"),
            ("hero", "steam-store"),
            ("icon", "steam-store"),
            ("logo", "steam-store")
        ]
    );
    assert!(art[0].2.starts_with("1245620-"));
    // A sequel and a soundtrack are not the game: the title tile stays. So does a title Steam does not know.
    assert!(selected(&w.db, &w.hades).await.is_empty());
    assert!(selected(&w.db, &w.nameless).await.is_empty());
    assert!(selected(&w.db, &w.steam).await.is_empty());
    // The folder names were cleaned before they were searched for.
    let searched = w.store.searches.lock().unwrap().clone();
    assert!(searched.iter().any(|term| term == "Hades"), "{searched:?}");
    assert!(
        searched.iter().any(|term| term == "Xqzv Unknown Thing"),
        "{searched:?}"
    );
    assert!(
        searched.iter().any(|term| term == "Elden Ring"),
        "{searched:?}"
    );

    // Looked up once: not again for a week, and then again for what is still missing.
    assert!(w.service.pending().await.unwrap().is_empty());
    w.clock.store(1_000 + 8 * 24 * 3_600_000, Ordering::SeqCst);
    let again: Vec<String> = w
        .service
        .pending()
        .await
        .unwrap()
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert!(again.contains(&w.hades) && again.contains(&w.nameless));
    // The game with all four kinds is complete and is not looked at again.
    assert!(!again.contains(&w.elden));
}

#[tokio::test]
async fn art_the_person_picked_is_never_replaced_and_nothing_runs_while_a_game_does() {
    let w = world().await;
    sqlx::query(
        "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
         VALUES('mine',?,'user','cover','file://mine','mine.png','You',1,1,1)",
    )
    .bind(&w.elden)
    .execute(w.db.pool())
    .await
    .unwrap();
    // A game is running: nothing is asked of Steam.
    assert_eq!(w.service.run_once(true).await.unwrap(), 0);
    assert!(w.store.searches.lock().unwrap().is_empty());
    assert_eq!(w.service.run_once(false).await.unwrap(), 3);
    let art = selected(&w.db, &w.elden).await;
    assert_eq!(art.len(), 4);
    let cover = art.iter().find(|(kind, _, _)| kind == "cover").unwrap();
    assert_eq!((cover.1.as_str(), cover.2.as_str()), ("user", "mine.png"));
}

#[tokio::test]
async fn a_store_that_cannot_be_reached_is_asked_again_and_not_counted_as_a_look_up() {
    let w = world().await;
    w.store.down.store(true, Ordering::SeqCst);
    assert_eq!(w.service.run_once(false).await.unwrap(), 0);
    assert_eq!(w.service.pending().await.unwrap().len(), 3);
    w.store.down.store(false, Ordering::SeqCst);
    assert_eq!(w.service.run_once(false).await.unwrap(), 4);
    assert_eq!(w.service.pending().await.unwrap().len(), 0);
}
