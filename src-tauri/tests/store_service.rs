use async_trait::async_trait;
use serde_json::json;
use shadow_hub_lib::{
    application::store_lists::{
        epic_free_url, giveaway_items, giveaway_url, list_url, page_slug, parse_epic_free,
        parse_search_rows, parse_utc_ms, search_items, tag_items, tag_url, SearchRow,
    },
    application::store_service::{
        assets_country, featured_url, parse_assets, parse_featured, parse_prices, parse_search,
        prices_url, search_url, steam_client_address, store_address, Assets, Browse, FeedItem,
        FreeOffer, StoreFeed, StorePrice, StoreService,
    },
    infrastructure::{region::country_code, storage::StoragePaths},
    persistence::Database,
};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering},
    Arc, Mutex,
};
use tempfile::TempDir;

/// The fake clock's first reading, in milliseconds.
const START: i64 = 10_000_000;
const HOUR: i64 = 3_600_000;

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
    /// Every id the pictures were asked for.
    asked: Mutex<Vec<String>>,
    browses: AtomicUsize,
    prices: AtomicUsize,
    failing: AtomicBool,
}

fn steam(id: &str, title: &str, price: Option<StorePrice>, coming_soon: bool) -> FeedItem {
    FeedItem {
        store: "steam",
        external_id: id.into(),
        title: title.into(),
        price,
        coming_soon,
        header: None,
        cover: None,
        free: None,
    }
}

/// An Epic game as the "Free right now" list returns it.
fn epic(slug: &str, title: &str, upcoming: bool, starts: i64, ends: i64) -> FeedItem {
    FeedItem {
        store: "epic",
        external_id: slug.into(),
        title: title.into(),
        price: None,
        coming_soon: false,
        header: Some(format!("https://cdn1.epicgames.com/offer/x/{slug}-wide")),
        cover: Some(format!("https://cdn1.epicgames.com/offer/x/{slug}-tall")),
        free: Some(FreeOffer {
            upcoming,
            starts_at: Some(starts),
            ends_at: Some(ends),
        }),
    }
}

#[async_trait]
impl StoreFeed for FakeFeed {
    async fn assets(&self, ids: &[String]) -> Result<HashMap<String, Assets>, String> {
        self.asset_calls.fetch_add(1, Ordering::SeqCst);
        self.asked.lock().unwrap().extend(ids.iter().cloned());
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
                        ..Assets::default()
                    },
                )
            })
            .collect())
    }
    async fn browse(&self, list: Browse) -> Result<Vec<FeedItem>, String> {
        self.browses.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        if list == Browse::Free {
            // One Epic game free for the next hour, the next one starting in 80 minutes, and a Steam
            // giveaway (Steam's page gives no end time).
            let mut giveaway = steam("570", "Other Game", Some(price(0, 1999, 100)), false);
            giveaway.free = Some(FreeOffer {
                upcoming: false,
                starts_at: None,
                ends_at: None,
            });
            return Ok(vec![
                epic(
                    "quiet-atlas",
                    "Quiet Atlas",
                    true,
                    START + 4_800_000,
                    START + 9 * HOUR,
                ),
                giveaway,
                epic(
                    "strange-antiquities-e37660",
                    "Strange Antiquities",
                    false,
                    START - 167 * HOUR,
                    START + HOUR,
                ),
            ]);
        }
        Ok(vec![
            steam("440", "Team Game", Some(price(1499, 1999, 25)), false),
            steam("570", "Other Game", None, true),
        ])
    }
    async fn search(&self, _term: &str) -> Result<Vec<FeedItem>, String> {
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(vec![steam(
            "570",
            "Other Game",
            Some(price(999, 999, 0)),
            false,
        )])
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
    let now = Arc::new(AtomicI64::new(START));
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

#[test]
fn tv_mode_opens_a_steam_game_in_the_steam_client_and_only_for_a_real_app_id() {
    assert_eq!(
        steam_client_address(Some("440")).unwrap().as_str(),
        "steam://store/440"
    );
    for bad in [
        None,
        Some(""),
        Some("4 4"),
        Some("../x"),
        Some("abc"),
        Some("12345678901234567"),
    ] {
        assert!(steam_client_address(bad).is_none(), "{bad:?}");
    }
}

#[test]
fn an_epic_game_opens_its_own_page_and_anything_else_opens_epics_search() {
    let page = store_address(
        "epic",
        Some("strange-antiquities-e37660"),
        "Strange Antiquities",
    )
    .unwrap();
    assert_eq!(
        page.as_str(),
        "https://store.epicgames.com/en-US/p/strange-antiquities-e37660"
    );
    // A Steam id (a wishlist entry's Epic button), a path, a space or capitals are no Epic page.
    for not_a_slug in [
        "570",
        "../evil",
        "two words",
        "Capitals",
        "-edge",
        "a/b",
        "",
    ] {
        let url = store_address("epic", Some(not_a_slug), "Half & Half").unwrap();
        assert_eq!(url.path(), "/en-US/browse", "{not_a_slug:?}");
    }
    assert_eq!(
        page_slug("thems-fightin-herds/home").as_deref(),
        Some("thems-fightin-herds")
    );
    assert_eq!(page_slug("[]"), None);
    assert_eq!(page_slug(&"a".repeat(121)), None);
}

#[test]
fn epic_times_are_read_only_in_the_exact_utc_form() {
    assert_eq!(
        parse_utc_ms("2026-12-03T16:00:00.000Z"),
        Some(1_796_313_600_000)
    );
    assert_eq!(
        parse_utc_ms("2026-12-10T16:00:00.000Z"),
        Some(1_796_918_400_000)
    );
    assert_eq!(parse_utc_ms("1970-01-01T00:00:00Z"), Some(0));
    assert_eq!(
        parse_utc_ms("2024-02-29T23:59:59.5Z"),
        Some(1_709_251_199_500)
    );
    assert_eq!(
        parse_utc_ms("2000-03-01T00:00:00.123456Z"),
        Some(951_868_800_123)
    );
    for not_a_time in [
        "",
        "2026-12-10",
        "2026-12-10T16:00:00",
        "2026-12-10T16:00:00+01:00",
        "2026-13-10T16:00:00Z",
        "2026-02-30T16:00:00Z",
        "2025-02-29T16:00:00Z",
        "2026-12-10T24:00:00Z",
        "2026-12-10 16:00:00Z",
        "2026-12-10T16:00:00.Z",
        "2026-12-10T16:00:00.12x Z",
        "２０２６-12-10T16:00:00Z",
    ] {
        assert_eq!(parse_utc_ms(not_a_time), None, "{not_a_time:?}");
    }
}

/// An Epic offer as the free-games feed writes it. Windows are (start, end, share still paid).
fn epic_game(
    title: &str,
    slug: &str,
    original: i64,
    paid: i64,
    current: Option<(&str, &str, u32)>,
    upcoming: Option<(&str, &str, u32)>,
) -> serde_json::Value {
    let window = |(start, end, percent): (&str, &str, u32)| {
        vec![json!({"promotionalOffers": [{
            "startDate": start, "endDate": end,
            "discountSetting": {"discountType": "PERCENTAGE", "discountPercentage": percent}
        }]})]
    };
    json!({
        "title": title, "offerType": "BASE_GAME", "status": "ACTIVE",
        "isCodeRedemptionOnly": false, "productSlug": null,
        "offerMappings": [{"pageSlug": slug, "pageType": "productHome"}],
        "keyImages": [
            {"type": "Thumbnail", "url": format!("https://cdn1.epicgames.com/offer/x/{slug}-thumb")},
            {"type": "OfferImageWide", "url": format!("https://cdn1.epicgames.com/offer/x/{slug}-wide")},
            {"type": "OfferImageTall", "url": format!("https://cdn1.epicgames.com/offer/x/{slug}-tall")}
        ],
        "price": {"totalPrice": {"originalPrice": original, "discountPrice": paid, "currencyCode": "USD"}},
        "promotions": {
            "promotionalOffers": current.map(window).unwrap_or_default(),
            "upcomingPromotionalOffers": upcoming.map(window).unwrap_or_default()
        }
    })
}

fn epic_feed(elements: Vec<serde_json::Value>) -> serde_json::Value {
    json!({"data": {"Catalog": {"searchStore": {"elements": elements}}}})
}

const NOW_WINDOW: (&str, &str, u32) = ("2026-12-03T16:00:00.000Z", "2026-12-10T16:00:00.000Z", 0);
const NEXT_WINDOW: (&str, &str, u32) = ("2026-12-10T16:00:00.000Z", "2026-12-17T16:00:00.000Z", 0);

#[test]
fn epic_free_games_are_only_real_hundred_percent_promotions_with_a_page_to_claim_them_on() {
    let mut elsewhere = epic_game("Elsewhere", "elsewhere", 999, 0, Some(NOW_WINDOW), None);
    elsewhere["keyImages"] = json!([
        {"type": "OfferImageTall", "url": "https://cdn2.unrealengine.com/elsewhere-tall.jpg"},
        {"type": "OfferImageWide", "url": "https://evil.example/wide.jpg"},
        {"type": "Thumbnail", "url": "http://cdn1.epicgames.com/offer/x/insecure"}
    ]);
    let mut add_on = epic_game(
        "Costume Pack",
        "costume-pack",
        399,
        0,
        Some(NOW_WINDOW),
        None,
    );
    add_on["offerType"] = json!("ADD_ON");
    let mut hidden = epic_game("Withdrawn", "withdrawn", 999, 0, Some(NOW_WINDOW), None);
    hidden["status"] = json!("INACTIVE");
    let mut codes = epic_game("Codes Only", "codes-only", 999, 0, Some(NOW_WINDOW), None);
    codes["isCodeRedemptionOnly"] = json!(true);
    let mut no_page = epic_game("No Page", "x", 999, 0, Some(NOW_WINDOW), None);
    no_page["offerMappings"] = json!([]);
    no_page["productSlug"] = json!("[]");
    let mut by_product_slug = epic_game("Older Page", "x", 999, 0, Some(NOW_WINDOW), None);
    by_product_slug["offerMappings"] = json!([]);
    by_product_slug["productSlug"] = json!("older-page/home");
    let mut mystery = epic_game("Mystery Game 1", "x", 0, 0, None, Some(NEXT_WINDOW));
    mystery["offerType"] = json!("OTHERS");
    mystery["offerMappings"] = json!([]);
    mystery["productSlug"] = json!("[]");
    let feed = epic_feed(vec![
        epic_game(
            "Quiet Atlas",
            "quiet-atlas",
            2499,
            2499,
            None,
            Some(NEXT_WINDOW),
        ),
        epic_game(
            "Strange Antiquities",
            "strange-antiquities-e37660",
            1799,
            0,
            Some(NOW_WINDOW),
            None,
        ),
        // On sale, not free: the share still paid is 70.
        epic_game(
            "TerraScape",
            "terrascape",
            1699,
            1189,
            Some(("2026-11-21T16:00:00.000Z", "2026-12-21T16:00:00.000Z", 70)),
            None,
        ),
        epic_game(
            "Cheaper Later",
            "cheaper-later",
            1999,
            1999,
            None,
            Some(("2026-12-10T16:00:00.000Z", "2027-01-07T16:00:00.000Z", 20)),
        ),
        // A free-to-play game has no price a promotion could take to nothing.
        epic_game("Always Free", "always-free", 0, 0, Some(NOW_WINDOW), None),
        // A promotion that says it is on but a price that has not moved is not trusted.
        epic_game("Not Yet", "not-yet", 999, 999, Some(NOW_WINDOW), None),
        epic_game(
            "Strange Antiquities again",
            "strange-antiquities-e37660",
            1799,
            0,
            Some(NOW_WINDOW),
            None,
        ),
        elsewhere,
        add_on,
        hidden,
        codes,
        no_page,
        by_product_slug,
        mystery,
    ]);
    let items = parse_epic_free(&feed).unwrap();
    let listed: Vec<(&str, bool)> = items
        .iter()
        .map(|item| (item.external_id.as_str(), item.free.unwrap().upcoming))
        .collect();
    // Free now first (the one ending soonest first), then the next ones.
    assert_eq!(
        listed,
        [
            ("strange-antiquities-e37660", false),
            ("elsewhere", false),
            ("older-page", false),
            ("quiet-atlas", true)
        ]
    );
    assert!(items
        .iter()
        .all(|item| item.store == "epic" && item.price.is_none()));
    assert_eq!(
        items[0].free,
        Some(FreeOffer {
            upcoming: false,
            starts_at: Some(1_796_313_600_000),
            ends_at: Some(1_796_918_400_000)
        })
    );
    assert_eq!(items[3].free.unwrap().starts_at, Some(1_796_918_400_000));
    // Pictures: Epic's own picture host only, over https; the rest is dropped.
    assert_eq!(
        items[0].header.as_deref(),
        Some("https://cdn1.epicgames.com/offer/x/strange-antiquities-e37660-wide")
    );
    assert_eq!(
        items[0].cover.as_deref(),
        Some("https://cdn1.epicgames.com/offer/x/strange-antiquities-e37660-tall")
    );
    assert_eq!(
        (items[1].header.as_deref(), items[1].cover.as_deref()),
        (None, None)
    );
}

#[test]
fn an_epic_answer_that_is_not_the_feed_is_no_answer_and_an_empty_feed_is_an_empty_list() {
    for not_the_feed in [
        json!({}),
        json!({"data": {}}),
        json!({"data": {"Catalog": {"searchStore": {"elements": "none"}}}}),
        json!([]),
        json!("<html>maintenance</html>"),
    ] {
        assert!(parse_epic_free(&not_the_feed).is_none(), "{not_the_feed}");
    }
    assert_eq!(parse_epic_free(&epic_feed(vec![])), Some(vec![]));
}

#[test]
fn the_two_lists_sources_are_built_here_with_the_one_country_and_nothing_else() {
    let epic = epic_free_url(Some("MA")).unwrap();
    assert_eq!(
        epic.host_str(),
        Some("store-site-backend-static.ak.epicgames.com")
    );
    assert_eq!(epic.path(), "/freeGamesPromotions");
    let query: HashMap<_, _> = epic.query_pairs().into_owned().collect();
    assert_eq!(query.len(), 3);
    assert_eq!(query["country"], "MA");
    assert_eq!(query["allowCountries"], "MA");
    assert_eq!(query["locale"], "en-US");
    let query: HashMap<_, _> = epic_free_url(None)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    assert_eq!(query["country"], "US");

    let rpg = tag_url(122, Some("MA")).unwrap();
    assert_eq!(rpg.host_str(), Some("store.steampowered.com"));
    assert_eq!(rpg.path(), "/search/results/");
    let query: HashMap<_, _> = rpg.query_pairs().into_owned().collect();
    assert_eq!(query["tags"], "122");
    assert_eq!(query["cc"], "MA");
    // Games only, the best sellers first, as JSON.
    assert_eq!(query["category1"], "998");
    assert_eq!(query["filter"], "topsellers");
    assert_eq!(query["infinite"], "1");
    assert_eq!(query["count"], "36");
    // No country readable: none is sent, and Steam decides by the connection, as for the lists.
    let query: HashMap<_, _> = tag_url(1685, None)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    assert!(!query.contains_key("cc"));
    assert_eq!(query["tags"], "1685");

    let giveaways = giveaway_url(Some("MA")).unwrap();
    let query: HashMap<_, _> = giveaways.query_pairs().into_owned().collect();
    assert_eq!(
        (
            query["specials"].as_str(),
            query["maxprice"].as_str(),
            query["category1"].as_str()
        ),
        ("1", "free", "998")
    );
    assert!(!query.contains_key("tags"));
}

/// Rows as Steam's search page writes them: a game with a discount, free-to-play games (one carrying
/// the price of its paid upgrade), a bundle (skipped), a title with character references, a game with
/// no price yet, a real 100% giveaway, a bad id and a repeat.
const SEARCH_PAGE: &str = r#"
<!-- List Items -->
<a href="https://store.steampowered.com/app/1091500/Cyberpunk_2077/?snr=1_7_7_7000_150_2"
   data-ds-appid="1091500" data-ds-itemkey="App_1091500" data-ds-tagids="[4115,1695,122]" class="search_result_row ds_collapse_flag ">
  <div class="search_capsule"><img src="https://shared.fastly.steamstatic.com/x.jpg" ></div>
  <div class="search_name ellipsis"><span class="title">Cyberpunk 2077</span></div>
  <div class="search_price_discount_combined responsive_secondrow" data-price-final="1799">
    <div class="search_discount_and_price responsive_secondrow">
      <div class="discount_block search_discount_block" data-price-final="1799" data-bundlediscount="0" data-discount="70"><div class="discount_pct">-70%</div></div>
    </div>
  </div>
</a>
<a href="https://store.steampowered.com/app/230410/Warframe/?snr=1_7_7_7000_150_5" data-ds-appid="230410" class="search_result_row ">
  <div class="search_name ellipsis"><span class="title">Warframe</span></div>
  <div class="search_price_discount_combined responsive_secondrow" data-price-final="0">
    <div class="discount_block no_discount search_discount_block"> <div class="discount_final_price free">Free</div></div>
  </div>
</a>
<a href="https://store.steampowered.com/app/730/CounterStrike_2/?snr=1" data-ds-appid="730" class="search_result_row ">
  <div class="search_name ellipsis"><span class="title">Counter-Strike 2</span></div>
  <div class="search_price_discount_combined responsive_secondrow" data-price-final="1329">
    <div class="discount_block no_discount search_discount_block"> <div class="discount_prices"> <div class="discount_final_price free">Free</div> </div></div>
  </div>
</a>
<a href="https://store.steampowered.com/bundle/1234/A_Bundle/?snr=1" data-ds-bundleid="1234" class="search_result_row ">
  <div class="search_name ellipsis"><span class="title">A Bundle</span></div>
  <div class="search_price_discount_combined" data-price-final="999"></div>
</a>
<a href="https://store.steampowered.com/app/10/Half_Half/?snr=1" data-ds-appid="10" class="search_result_row ">
  <div class="search_name ellipsis"><span class="title">Half &amp; Half&#39;s &quot;Quest&quot; &#x2122; &reg; &unknown;</span></div>
</a>
<a href="https://store.steampowered.com/app/abc/Bad/" data-ds-appid="abc" class="search_result_row "><span class="title">Bad id</span></a>
<a href="https://store.steampowered.com/app/20/Free_Gift/?snr=1" data-ds-appid="20" class="search_result_row ">
  <div class="search_name ellipsis"><span class="title">Free Gift</span></div>
  <div class="search_price_discount_combined responsive_secondrow" data-price-final="0">
    <div class="discount_block search_discount_block" data-price-final="0" data-bundlediscount="0" data-discount="100"><div class="discount_pct">-100%</div><div class="discount_prices"><div class="discount_original_price">$19.99</div><div class="discount_final_price">$0.00</div></div></div>
  </div>
</a>
<a href="https://store.steampowered.com/app/1091500/Again/?snr=1" data-ds-appid="1091500" class="search_result_row "><span class="title">Cyberpunk again</span></a>
<a href="https://store.steampowered.com/app/30/Untitled/" data-ds-appid="30" class="search_result_row "><div class="search_name"></div></a>
"#;

fn search_page(html: &str) -> serde_json::Value {
    json!({"success": 1, "results_html": html, "total_count": 1787, "start": 0})
}

#[test]
fn steams_search_page_is_read_into_games_with_what_it_says_they_cost() {
    let rows = parse_search_rows(&search_page(SEARCH_PAGE)).unwrap();
    let row = |id: &str, title: &str, price: Option<i64>, discount: u8, free: bool| SearchRow {
        id: id.into(),
        title: title.into(),
        price_final: price,
        discount,
        free_to_play: free,
    };
    assert_eq!(
        rows,
        [
            row("1091500", "Cyberpunk 2077", Some(1799), 70, false),
            row("230410", "Warframe", Some(0), 0, true),
            // Its page carries the price of a paid upgrade, but the price it shows is "Free".
            row("730", "Counter-Strike 2", Some(1329), 0, true),
            row(
                "10",
                "Half & Half's \"Quest\" \u{2122} \u{ae} &unknown;",
                None,
                0,
                false
            ),
            row("20", "Free Gift", Some(0), 100, false),
        ]
    );
    let needs: Vec<bool> = rows.iter().map(SearchRow::needs_price).collect();
    assert_eq!(needs, [true, false, false, false, true]);
    let giveaways: Vec<bool> = rows.iter().map(SearchRow::is_giveaway).collect();
    assert_eq!(giveaways, [false, false, false, false, true]);
}

#[test]
fn a_search_answer_that_is_not_a_search_page_is_no_answer_and_an_empty_page_is_an_empty_list() {
    for not_a_page in [
        json!({}),
        json!({"success": 0, "results_html": "<a>"}),
        json!({"success": 1}),
        json!({"success": 1, "results_html": 5}),
        json!("<html>Access denied</html>"),
    ] {
        assert!(parse_search_rows(&not_a_page).is_none(), "{not_a_page}");
    }
    assert_eq!(parse_search_rows(&search_page("")), Some(vec![]));
    assert_eq!(
        parse_search_rows(&search_page("\n<!-- List Items -->\n\n")),
        Some(vec![])
    );
}

#[test]
fn a_tags_games_are_priced_from_what_steam_shares_and_free_games_cost_nothing() {
    let rows = parse_search_rows(&search_page(SEARCH_PAGE)).unwrap();
    let mut prices = HashMap::new();
    prices.insert("1091500".to_owned(), price(1799, 5999, 70));
    let items = tag_items(rows.clone(), &prices);
    assert_eq!(items.len(), 5);
    assert!(items
        .iter()
        .all(|item| item.store == "steam" && item.free.is_none()));
    assert_eq!(items[0].price, Some(price(1799, 5999, 70)));
    // A free game is a price of nothing (the page says "Free to play"), in the currency seen.
    assert_eq!(items[1].price, Some(price(0, 0, 0)));
    // The page says "Free" for Counter-Strike 2: the price of its paid upgrade is not its own.
    assert_eq!(items[2].price, Some(price(0, 0, 0)));
    // No price on the page, or none could be had: none, never a made-up one.
    assert_eq!(items[3].price, None);
    // Without any price answer a game that costs something has none; a free game still costs nothing.
    let bare = tag_items(rows, &HashMap::new());
    assert_eq!(bare[0].price, None);
    assert_eq!(bare[1].price.as_ref().map(|p| p.current), Some(0));
    assert_eq!(bare[2].price.as_ref().map(|p| p.current), Some(0));
    assert_eq!(bare[4].price, None);
}

#[test]
fn steams_giveaways_are_only_games_that_are_free_now_at_a_hundred_percent() {
    let rows = parse_search_rows(&search_page(SEARCH_PAGE)).unwrap();
    let mut prices = HashMap::new();
    prices.insert("20".to_owned(), price(0, 1999, 100));
    let items = giveaway_items(rows, &prices);
    assert_eq!(items.len(), 1);
    assert_eq!(
        (items[0].store, items[0].external_id.as_str()),
        ("steam", "20")
    );
    assert_eq!(items[0].price, Some(price(0, 1999, 100)));
    // Steam gives no end time, so none is made up.
    assert_eq!(
        items[0].free,
        Some(FreeOffer {
            upcoming: false,
            starts_at: None,
            ends_at: None
        })
    );
}

#[test]
fn the_four_main_lists_are_whole_pages_of_games_from_steams_search() {
    let pairs = [
        (Browse::Popular, ("filter", "topsellers"), None),
        (Browse::New, ("filter", "newreleases"), None),
        (Browse::Soon, ("filter", "comingsoon"), None),
        (
            Browse::Sale,
            ("filter", "topsellers"),
            Some(("specials", "1")),
        ),
    ];
    for (list, (key, value), extra) in pairs {
        let url = list_url(list, Some("MA")).unwrap();
        assert_eq!(url.path(), "/search/results/");
        let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(query[key], value, "{list:?}");
        // Games only (no hardware, soundtracks or add-ons), a page of 36, the one country.
        assert_eq!(query["category1"], "998");
        assert_eq!(query["count"], "36");
        assert_eq!(query["cc"], "MA");
        if let Some((k, v)) = extra {
            assert_eq!(query[k], v);
        }
    }
    assert!(list_url(Browse::Free, None).is_none());
}

#[test]
fn a_coming_soon_row_has_no_price_and_is_never_free_to_play() {
    let rows = parse_search_rows(&search_page(SEARCH_PAGE)).unwrap();
    let soon = search_items(rows.clone(), &HashMap::new(), true);
    assert_eq!(soon.len(), 5);
    assert!(soon
        .iter()
        .all(|item| item.coming_soon && item.price.is_none()));
    let released = search_items(rows, &HashMap::new(), false);
    assert!(released.iter().all(|item| !item.coming_soon));
}

#[test]
fn the_added_lists_have_their_own_names() {
    assert_eq!(Browse::parse("free"), Some(Browse::Free));
    assert_eq!(Browse::parse("coop"), Some(Browse::Coop));
    assert_eq!(Browse::parse("rpg"), Some(Browse::Rpg));
    assert_eq!(Browse::parse("Free"), None);
    assert_eq!(Browse::parse("co-op"), None);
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
async fn free_right_now_carries_each_games_own_store_pictures_and_times() {
    let f = fixture(&OWNED_440).await;
    let page = f.service.browse(Browse::Free, true).await.unwrap();
    assert!(!page.offline);
    let listed: Vec<(&str, &str)> = page
        .items
        .iter()
        .map(|item| (item.store_id.as_str(), item.external_id.as_str()))
        .collect();
    // Free now first (Steam's giveaway has no end time, so it follows the Epic game), then the next one.
    assert_eq!(
        listed,
        [
            ("epic", "strange-antiquities-e37660"),
            ("steam", "570"),
            ("epic", "quiet-atlas")
        ]
    );
    let [now, giveaway, next] = &page.items[..] else {
        panic!("three games")
    };
    let epic_base = "https://cdn1.epicgames.com/offer/x/strange-antiquities-e37660";
    assert_eq!(
        now.cover_url.as_deref(),
        Some(format!("{epic_base}-tall").as_str())
    );
    assert_eq!(now.header_url, format!("{epic_base}-wide"));
    assert_eq!(
        (now.library_game_id.clone(), now.wishlist_id.clone()),
        (None, None)
    );
    assert_eq!(now.price, None);
    assert_eq!(now.free.unwrap().ends_at, Some(START + HOUR));
    assert!(next.free.unwrap().upcoming);
    // The Steam giveaway has its pictures from Steam's browse service, and no made-up times.
    assert!(giveaway
        .cover_url
        .as_deref()
        .is_some_and(|url| url.ends_with("/570/abc/library_capsule_2x.jpg")));
    assert_eq!(giveaway.free.unwrap().ends_at, None);
    // Only Steam's games ask Steam for pictures; an Epic game's come with its own list.
    assert_eq!(*f.feed.asked.lock().unwrap(), vec!["570".to_string()]);
    // The page gets the promotion in the shape it reads.
    let json = serde_json::to_value(now).unwrap();
    assert_eq!(json["storeId"], "epic");
    assert_eq!(json["free"]["upcoming"], false);
    assert_eq!(json["free"]["endsAt"], START + HOUR);
    assert_eq!(
        serde_json::to_value(giveaway).unwrap()["free"]["endsAt"],
        json!(null)
    );
}

#[tokio::test]
async fn a_kept_free_list_drops_what_has_ended_and_turns_on_what_has_begun_while_a_game_runs() {
    let f = fixture(&[]).await;
    f.service.browse(Browse::Free, true).await.unwrap();
    f.now.fetch_add(90 * 60_000, Ordering::SeqCst);
    let calls = f.feed.browses.load(Ordering::SeqCst);
    let page = f.service.browse(Browse::Free, false).await.unwrap();
    // Nothing is asked while a game runs.
    assert_eq!(f.feed.browses.load(Ordering::SeqCst), calls);
    assert!(!page.offline);
    let listed: Vec<&str> = page.items.iter().map(|i| i.external_id.as_str()).collect();
    // The first ended an hour in. The second began after 80 minutes and ends in nine hours, so it
    // comes before the giveaway, which has no end time.
    assert_eq!(listed, ["quiet-atlas", "570"]);
    assert!(!page.items[0].free.unwrap().upcoming);
    f.now.fetch_add(9 * HOUR, Ordering::SeqCst);
    let later = f.service.browse(Browse::Free, false).await.unwrap();
    assert_eq!(
        later
            .items
            .iter()
            .map(|i| i.external_id.as_str())
            .collect::<Vec<_>>(),
        ["570"]
    );
}

#[tokio::test]
async fn each_added_list_fails_quietly_and_keeps_its_last_list() {
    let f = fixture(&[]).await;
    for list in [Browse::Free, Browse::Coop, Browse::Rpg] {
        let page = f.service.browse(list, true).await.unwrap();
        assert!(!page.offline && !page.items.is_empty(), "{list:?}");
    }
    f.now.fetch_add(30 * 60_000, Ordering::SeqCst);
    f.feed.failing.store(true, Ordering::SeqCst);
    for list in [Browse::Free, Browse::Coop, Browse::Rpg] {
        let page = f.service.browse(list, true).await.unwrap();
        assert!(page.offline, "{list:?}");
        assert!(!page.items.is_empty(), "{list:?} keeps its last list");
    }
    // Each list has its own memory: one never seen is an honest empty page.
    let none = f.service.browse(Browse::Popular, true).await.unwrap();
    assert!(none.offline && none.items.is_empty());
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
