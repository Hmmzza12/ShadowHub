use async_trait::async_trait;
use serde_json::json;
use shadow_hub_lib::{
    application::store_service::{
        assets_country, featured_url, parse_assets, parse_featured, parse_prices, parse_search,
        prices_url, search_url, store_address, Assets, Browse, FeedItem, StoreFeed, StorePrice,
        StoreService,
    },
    infrastructure::{region::country_code, storage::StoragePaths},
    persistence::Database,
};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering},
    Arc,
};
use tempfile::TempDir;

fn price(current: i64, initial: i64, percent: u8) -> StorePrice {
    StorePrice {
        currency: "EUR".into(),
        initial,
        current,
        discount_percent: percent,
    }
}

/// Answers like Steam would, counts calls, and can be told to fail. No network.
#[derive(Default)]
struct FakeFeed {
    asset_calls: AtomicUsize,
    browses: AtomicUsize,
    prices: AtomicUsize,
    failing: AtomicBool,
}

#[async_trait]
impl StoreFeed for FakeFeed {
    async fn assets(&self, ids: &[String]) -> Result<HashMap<String, Assets>, String> {
        self.asset_calls.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        // Game 570 has a portrait; the others only a header, as Steam says for some games.
        Ok(ids
            .iter()
            .map(|id| {
                (
                    id.clone(),
                    Assets {
                        portrait: (id == "570").then(|| {
                            "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/570/abc/library_capsule_2x.jpg".to_owned()
                        }),
                        header: Some(format!(
                            "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{id}/def/header.jpg"
                        )),
                        hero: None,
                    },
                )
            })
            .collect())
    }
    async fn browse(&self, _list: Browse) -> Result<Vec<FeedItem>, String> {
        self.browses.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(vec![
            FeedItem {
                external_id: "440".into(),
                title: "Team Game".into(),
                price: Some(price(1499, 1999, 25)),
                coming_soon: false,
                header: None,
            },
            FeedItem {
                external_id: "570".into(),
                title: "Other Game".into(),
                price: None,
                coming_soon: true,
                header: None,
            },
        ])
    }
    async fn search(&self, _term: &str) -> Result<Vec<FeedItem>, String> {
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(vec![FeedItem {
            external_id: "570".into(),
            title: "Other Game".into(),
            price: Some(price(999, 999, 0)),
            coming_soon: false,
            header: None,
        }])
    }
    async fn prices(&self, ids: &[String]) -> Result<HashMap<String, StorePrice>, String> {
        self.prices.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(ids
            .iter()
            .filter(|id| id.as_str() == "570")
            .map(|id| (id.clone(), price(999, 1999, 50)))
            .collect())
    }
}

struct Fixture {
    _temporary: TempDir,
    service: StoreService,
    feed: Arc<FakeFeed>,
    now: Arc<AtomicI64>,
    pool: sqlx::SqlitePool,
}

async fn fixture(statements: &[&'static str]) -> Fixture {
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
    for statement in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
    ]
    .iter()
    .chain(statements.iter())
    {
        sqlx::query(*statement)
            .execute(database.pool())
            .await
            .unwrap();
    }
    let feed = Arc::new(FakeFeed::default());
    let now = Arc::new(AtomicI64::new(10_000_000));
    let clock = now.clone();
    let service = StoreService::new(
        database.pool().clone(),
        feed.clone(),
        Arc::new(move || clock.load(Ordering::SeqCst)),
    );
    Fixture {
        _temporary: temporary,
        service,
        feed,
        now,
        pool: database.pool().clone(),
    }
}

const OWNED_440: [&str; 2] = [
    "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-440','Team Game','team game',1,1)",
    "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s1','g-440','steam-main','440','owned',1,1)",
];

#[test]
fn featured_parses_games_with_prices_and_skips_bundles_and_repeats() {
    let value = json!({"specials": {"items": [
        {"id": 440, "type": 0, "name": "Team Game", "discounted": true, "discount_percent": 25,
         "original_price": 1999, "final_price": 1499, "currency": "EUR"},
        {"id": 440, "type": 0, "name": "Team Game again", "final_price": 1},
        {"id": 7, "type": 4, "name": "A bundle", "final_price": 5},
        {"id": "abc", "type": 0, "name": "Bad id"},
        {"id": 570, "name": "  No price yet  ", "header_image": "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/570/abc/header.jpg?t=1"},
        {"id": 571, "name": "Elsewhere", "header_image": "https://evil.example/header.jpg"}
    ]}});
    let items = parse_featured(&value, "specials");
    assert_eq!(items.len(), 3);
    assert_eq!(items[0].price, Some(price(1499, 1999, 25)));
    assert_eq!(items[1].title, "No price yet");
    assert_eq!(items[1].price, None);
    // Steam's own picture host is kept; anything else is dropped.
    assert!(items[1]
        .header
        .as_deref()
        .unwrap()
        .contains("steamstatic.com"));
    assert_eq!(
        items[1].header.as_deref(),
        Some(
            "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/570/abc/header.jpg"
        )
    );
    assert_eq!(items[2].header, None);
    assert!(parse_featured(&value, "missing").is_empty());
    assert!(
        parse_featured(
            &json!({"coming_soon": {"items": [{"id": 9, "name": "Soon"}]}}),
            "coming_soon"
        )[0]
        .coming_soon
    );
}

#[test]
fn only_a_real_two_letter_region_is_a_country() {
    assert_eq!(country_code("MA").as_deref(), Some("MA"));
    assert_eq!(country_code(" fr\n").as_deref(), Some("FR"));
    for not_a_country in ["", "  ", "001", "1A", "USA", "M", "XX", "ma-MA", "é"] {
        assert_eq!(country_code(not_a_country), None, "{not_a_country:?}");
    }
}

#[test]
fn every_store_address_carries_the_one_country_and_nothing_else_about_the_person() {
    let ids = vec!["10".to_owned(), "20".to_owned()];
    let search = search_url("star drift & co", Some("MA")).unwrap();
    let query: std::collections::HashMap<_, _> = search.query_pairs().into_owned().collect();
    assert_eq!(
        query.get("term").map(String::as_str),
        Some("star drift & co")
    );
    assert_eq!(query.get("cc").map(String::as_str), Some("MA"));
    assert_eq!(query.get("l").map(String::as_str), Some("english"));
    assert_eq!(query.len(), 3);
    assert_eq!(search.host_str(), Some("store.steampowered.com"));
    assert_eq!(
        featured_url(Some("MA")),
        "https://store.steampowered.com/api/featuredcategories?l=english&cc=MA"
    );
    assert_eq!(
        prices_url(&ids, Some("MA")),
        "https://store.steampowered.com/api/appdetails?filters=price_overview&appids=10,20&cc=MA"
    );
    assert_eq!(assets_country(Some("MA")), "MA");
}

#[test]
fn without_a_readable_region_the_lists_and_prices_let_steam_decide_and_search_uses_us() {
    let ids = vec!["10".to_owned()];
    assert_eq!(
        featured_url(None),
        "https://store.steampowered.com/api/featuredcategories?l=english"
    );
    assert_eq!(
        prices_url(&ids, None),
        "https://store.steampowered.com/api/appdetails?filters=price_overview&appids=10"
    );
    let search = search_url("zelda", None).unwrap();
    let query: std::collections::HashMap<_, _> = search.query_pairs().into_owned().collect();
    assert_eq!(query.get("cc").map(String::as_str), Some("US"));
    assert_eq!(assets_country(None), "US");
}

#[test]
fn search_works_out_the_discount_and_ignores_other_kinds() {
    let value = json!({"items": [
        {"id": 1, "type": "app", "name": "Sale", "price": {"currency": "USD", "initial": 2000, "final": 1000}},
        {"id": 2, "type": "app", "name": "Free"},
        {"id": 3, "type": "sub", "name": "Package", "price": {"currency": "USD", "initial": 1, "final": 1}}
    ]});
    let items = parse_search(&value);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].price.as_ref().unwrap().discount_percent, 50);
    assert_eq!(items[1].price, None);
}

#[test]
fn prices_read_only_what_steam_shares() {
    let value = json!({
        "570": {"success": true, "data": {"price_overview": {"currency": "EUR", "initial": 1999, "final": 999, "discount_percent": 50}}},
        "730": {"success": true, "data": []},
        "9": {"success": false}
    });
    let prices = parse_prices(&value);
    assert_eq!(prices.len(), 1);
    assert_eq!(prices["570"], price(999, 1999, 50));
}

#[test]
fn addresses_are_built_here_and_only_for_known_stores() {
    assert_eq!(
        store_address("steam", Some("440"), "Team Game")
            .unwrap()
            .as_str(),
        "https://store.steampowered.com/app/440/"
    );
    let epic = store_address("epic", None, "Half & Half").unwrap();
    assert_eq!(epic.host_str(), Some("store.epicgames.com"));
    assert!(epic.as_str().contains("q=Half+%26+Half"));
    assert_eq!(
        store_address("gog", None, "Team Game").unwrap().host_str(),
        Some("www.gog.com")
    );
    assert!(store_address("steam", Some("4 4"), "x").unwrap().path() == "/search/");
    assert!(store_address("evil", None, "x").is_err());
    assert!(store_address("steam", Some("440"), "   ").is_err());
}

#[tokio::test]
async fn browse_marks_owned_and_wishlisted_games_and_caches_for_twenty_minutes() {
    let f = fixture(&OWNED_440).await;
    let id = f.service.add("570", "Other Game").await.unwrap();
    let page = f.service.browse(Browse::Popular, true).await.unwrap();
    assert!(!page.offline);
    assert_eq!(page.items[0].library_game_id.as_deref(), Some("g-440"));
    assert_eq!(page.items[0].wishlist_id, None);
    assert_eq!(page.items[1].wishlist_id.as_deref(), Some(id.as_str()));
    // Game 570 has a portrait cover; 440 has none, so the page falls back to its header.
    assert!(page.items[1]
        .cover_url
        .as_deref()
        .is_some_and(|url| url.ends_with("/570/abc/library_capsule_2x.jpg")));
    assert_eq!(page.items[0].cover_url, None);
    assert!(page.items[0].header_url.ends_with("/440/def/header.jpg"));
    // The pictures are asked for once and kept for hours, not on every visit.
    assert_eq!(f.feed.asset_calls.load(Ordering::SeqCst), 1);
    f.service.browse(Browse::Popular, true).await.unwrap();
    assert_eq!(f.feed.browses.load(Ordering::SeqCst), 1);
    f.now.fetch_add(21 * 60_000, Ordering::SeqCst);
    f.service.browse(Browse::Popular, true).await.unwrap();
    assert_eq!(f.feed.browses.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn browse_says_offline_and_keeps_the_last_list_and_asks_nothing_while_a_game_runs() {
    let f = fixture(&[]).await;
    f.service.browse(Browse::Sale, true).await.unwrap();
    f.now.fetch_add(60 * 60_000, Ordering::SeqCst);
    f.feed.failing.store(true, Ordering::SeqCst);
    let page = f.service.browse(Browse::Sale, true).await.unwrap();
    assert!(page.offline);
    assert_eq!(page.items.len(), 2);
    // Nothing cached and offline: an empty, honest page.
    let empty = f.service.browse(Browse::New, true).await.unwrap();
    assert!(empty.offline && empty.items.is_empty());
    let calls = f.feed.browses.load(Ordering::SeqCst);
    f.service.browse(Browse::Soon, false).await.unwrap();
    f.service.search("team", false).await.unwrap();
    assert_eq!(f.feed.browses.load(Ordering::SeqCst), calls);
}

#[tokio::test]
async fn search_needs_two_letters_and_reports_offline() {
    let f = fixture(&[]).await;
    assert!(f.service.search("a", true).await.unwrap().items.is_empty());
    assert_eq!(
        f.service.search("other", true).await.unwrap().items.len(),
        1
    );
    f.feed.failing.store(true, Ordering::SeqCst);
    let page = f.service.search("other", true).await.unwrap();
    assert!(page.offline && page.items.is_empty());
}

#[tokio::test]
async fn adding_twice_keeps_one_entry_and_removing_takes_it_off() {
    let f = fixture(&[]).await;
    let first = f.service.add("570", "Other Game").await.unwrap();
    let again = f.service.add("570", "Other Game").await.unwrap();
    assert_eq!(first, again);
    assert!(f.service.add("57x", "Bad").await.is_err());
    assert_eq!(f.service.count().await.unwrap(), 1);
    f.service.remove(&first).await.unwrap();
    assert_eq!(f.service.count().await.unwrap(), 0);
}

#[tokio::test]
async fn the_wishlist_shows_prices_where_shared_and_a_game_that_reached_the_library_leaves() {
    let f = fixture(&OWNED_440).await;
    f.service.add("440", "Team Game").await.unwrap();
    f.service.add("570", "Other Game").await.unwrap();
    let page = f.service.wishlist(true).await.unwrap();
    // 440 is owned now, so it is no longer wishlisted.
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].title, "Other Game");
    assert_eq!(page.entries[0].price, Some(price(999, 1999, 50)));
    // Prices are remembered for an hour.
    f.service.wishlist(true).await.unwrap();
    assert_eq!(f.feed.prices.load(Ordering::SeqCst), 1);
    // Offline later: the entry stays and the price is the last one seen.
    f.feed.failing.store(true, Ordering::SeqCst);
    f.now.fetch_add(2 * 3_600_000, Ordering::SeqCst);
    let page = f.service.wishlist(true).await.unwrap();
    assert!(page.offline);
    assert_eq!(page.entries.len(), 1);
}

#[tokio::test]
async fn wanted_library_games_are_on_the_wishlist_and_the_notice_shows_once() {
    let f = fixture(&[
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-w','Wanted Game','wanted game',1,1)",
    ])
    .await;
    // The migration ran before this game existed, so the notice does not apply; set it as an upgrade would.
    sqlx::query("INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('g-w',0,'wanted',0,5)")
        .execute(&f.pool)
        .await
        .unwrap();
    sqlx::query("UPDATE wishlist_meta SET notice_seen=0, moved_to_backlog=2, kept_on_wishlist=1")
        .execute(&f.pool)
        .await
        .unwrap();
    let page = f.service.wishlist(false).await.unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].kind, "wanted");
    assert_eq!(page.entries[0].game_id.as_deref(), Some("g-w"));
    let notice = page.notice.unwrap();
    assert_eq!((notice.moved_to_backlog, notice.kept_on_wishlist), (2, 1));
    f.service.notice_seen().await.unwrap();
    assert!(f.service.wishlist(false).await.unwrap().notice.is_none());
    assert_eq!(f.service.count().await.unwrap(), 1);
}

#[tokio::test]
async fn migration_turns_an_owned_wanted_game_into_backlog_and_keeps_the_others() {
    use shadow_hub_lib::persistence::Database;
    // A database with Wanted games, then the move statement of 0029 on top.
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
    let pool = database.pool();
    for statement in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('s','steam','Steam',1,1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('own','Owned','owned',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('not','Not owned','not owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('a','own','s','1','owned',1,1)",
        "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('own',0,'wanted',0,5)",
        "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('not',0,'wanted',0,5)",
    ] {
        sqlx::query(statement).execute(pool).await.unwrap();
    }
    // The statement of 0029 that moves games, taken from the migration file itself.
    let migration = include_str!("../migrations/0029_wishlist.sql");
    let update = &migration[migration.find("UPDATE collection_entries").unwrap()..];
    sqlx::query(update).execute(pool).await.unwrap();
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT game_id, status FROM collection_entries ORDER BY game_id")
            .fetch_all(pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![
            ("not".to_string(), "wanted".to_string()),
            ("own".to_string(), "backlog".to_string())
        ]
    );
}

#[test]
fn pictures_are_read_from_steams_browse_service_and_only_steams_own_files_are_kept() {
    let value = json!({"response": {"store_items": [
        {"appid": 2272360, "assets": {
            "library_capsule": "c7dfb77d135e6da1b8a392af39b4272c59b1162a/library_capsule.jpg",
            "library_capsule_2x": "c7dfb77d135e6da1b8a392af39b4272c59b1162a/library_capsule_2x.jpg",
            "header": "f50a309da98ef75cbdae400a7d492e36314ce415/header.jpg",
            "library_hero": "3333333333333333333333333333333333333333/library_hero.jpg"}},
        {"appid": 1174180, "assets": {"library_capsule": "library_600x900.jpg", "header": "header.jpg"}},
        {"appid": 5, "assets": {"library_capsule_2x": "../../evil.jpg", "header": "nothex/header.jpg"}},
        {"appid": 6}
    ]}});
    let found = parse_assets(&value);
    let base = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps";
    // The 2x portrait is preferred, and there is no cache-busting query.
    assert_eq!(
        found["2272360"].portrait.as_deref(),
        Some(
            format!(
                "{base}/2272360/c7dfb77d135e6da1b8a392af39b4272c59b1162a/library_capsule_2x.jpg"
            )
            .as_str()
        )
    );
    assert!(found["2272360"].hero.is_some());
    // An older game keeps its plain file names.
    assert_eq!(
        found["1174180"].portrait.as_deref(),
        Some(format!("{base}/1174180/library_600x900.jpg").as_str())
    );
    // Anything that is not one of Steam's own picture names is dropped.
    assert_eq!(found["5"].portrait, None);
    assert_eq!(found["5"].header, None);
    assert!(!found.contains_key("6"));
}
