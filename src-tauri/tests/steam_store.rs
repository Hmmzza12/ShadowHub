use async_trait::async_trait;
use shadow_hub_lib::{
    application::steam_store::{
        parse_histogram, parse_news, parse_reviews, steam_label, steam_link, NewsItem,
        ReviewSummary, SteamStoreClient, SteamStoreService, NEWS_TTL_MS, REVIEWS_TTL_MS,
    },
    infrastructure::storage::StoragePaths,
    persistence::Database,
};
use std::sync::{
    atomic::{AtomicI64, AtomicUsize, Ordering},
    Arc,
};
use tempfile::TempDir;

/// Answers like Steam would, counts calls, and can be told to fail. No network.
#[derive(Default)]
struct FakeSteam {
    reviews: AtomicUsize,
    news: AtomicUsize,
    failing: std::sync::atomic::AtomicBool,
}

#[async_trait]
impl SteamStoreClient for FakeSteam {
    async fn reviews(&self, _app_id: &str) -> Result<Option<ReviewSummary>, String> {
        self.reviews.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(Some(ReviewSummary {
            description: "Very Positive".into(),
            percent: 92,
            total: 12_345,
        }))
    }
    async fn news(&self, _app_id: &str) -> Result<Vec<NewsItem>, String> {
        self.news.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(vec![NewsItem {
            gid: "5120".into(),
            title: "Patch 1.2".into(),
            feed_label: "Community Announcements".into(),
            published_at: 1_000,
            url: "https://store.steampowered.com/news/app/440/view/5120".into(),
        }])
    }
}

struct Fixture {
    _temporary: TempDir,
    service: SteamStoreService,
    steam: Arc<FakeSteam>,
    now: Arc<AtomicI64>,
}

async fn fixture() -> Fixture {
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
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('gog-main','gog','GOG',1,1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-steam','Team Game','team game',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-gog','Gog Game','gog game',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s1','g-steam','steam-main','440','owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s2','g-gog','gog-main','1207658924','owned',1,1)",
    ] {
        sqlx::query(statement)
            .execute(database.pool())
            .await
            .unwrap();
    }
    let steam = Arc::new(FakeSteam::default());
    let now = Arc::new(AtomicI64::new(10_000_000));
    let clock = now.clone();
    let service = SteamStoreService::new(
        database.pool().clone(),
        steam.clone(),
        Arc::new(move || clock.load(Ordering::SeqCst)),
    );
    Fixture {
        _temporary: temporary,
        service,
        steam,
        now,
    }
}

#[tokio::test]
async fn a_steam_game_gets_reviews_and_news_once_then_from_the_cache() {
    let f = fixture().await;
    let first = f.service.extras("g-steam", true).await.unwrap();
    assert!(first.steam);
    assert_eq!(first.reviews.as_ref().unwrap().percent, 92);
    assert_eq!(first.news.len(), 1);
    assert_eq!(first.news[0].title, "Patch 1.2");
    // The link never leaves the backend.
    let json = serde_json::to_value(&first).unwrap();
    assert!(json["news"][0].get("url").is_none());

    f.service.extras("g-steam", true).await.unwrap();
    assert_eq!(f.steam.reviews.load(Ordering::SeqCst), 1);
    assert_eq!(f.steam.news.load(Ordering::SeqCst), 1);

    // News expires after a few hours, reviews after a day.
    f.now.fetch_add(NEWS_TTL_MS, Ordering::SeqCst);
    f.service.extras("g-steam", true).await.unwrap();
    assert_eq!(f.steam.news.load(Ordering::SeqCst), 2);
    assert_eq!(f.steam.reviews.load(Ordering::SeqCst), 1);
    f.now.fetch_add(REVIEWS_TTL_MS, Ordering::SeqCst);
    f.service.extras("g-steam", true).await.unwrap();
    assert_eq!(f.steam.reviews.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn nothing_is_asked_while_a_game_runs_and_failures_keep_the_cache() {
    let f = fixture().await;
    let none = f.service.extras("g-steam", false).await.unwrap();
    assert!(none.steam && none.reviews.is_none() && none.news.is_empty());
    assert_eq!(f.steam.reviews.load(Ordering::SeqCst), 0);

    f.service.extras("g-steam", true).await.unwrap();
    f.now.fetch_add(REVIEWS_TTL_MS, Ordering::SeqCst);
    f.steam.failing.store(true, Ordering::SeqCst);
    let stale = f.service.extras("g-steam", true).await.unwrap();
    assert_eq!(stale.reviews.unwrap().total, 12_345);
    assert_eq!(stale.news.len(), 1);
}

#[tokio::test]
async fn other_stores_get_empty_extras_and_news_links_come_only_from_the_cache() {
    let f = fixture().await;
    let gog = f.service.extras("g-gog", true).await.unwrap();
    assert!(!gog.steam && gog.reviews.is_none() && gog.news.is_empty());
    assert_eq!(f.steam.reviews.load(Ordering::SeqCst), 0);

    assert!(f.service.news_link("g-steam", "5120").await.is_err());
    f.service.extras("g-steam", true).await.unwrap();
    assert_eq!(
        f.service.news_link("g-steam", "5120").await.unwrap(),
        "https://store.steampowered.com/news/app/440/view/5120"
    );
    assert!(f.service.news_link("g-steam", "999").await.is_err());
}

#[test]
fn steam_answers_are_parsed_and_checked() {
    let reviews = serde_json::json!({"success":1,"query_summary":{"num_reviews":0,"review_score":8,"review_score_desc":"Very Positive","total_positive":11358,"total_negative":987,"total_reviews":12345}});
    assert_eq!(
        parse_reviews(&reviews),
        Some(ReviewSummary {
            description: "Very Positive".into(),
            percent: 92,
            total: 12_345
        })
    );
    let none = serde_json::json!({"query_summary":{"review_score_desc":"No user reviews","total_positive":0,"total_reviews":0}});
    assert_eq!(parse_reviews(&none), None);

    let news = serde_json::json!({"appnews":{"appid":440,"newsitems":[
        {"gid":"5120","title":"  Patch 1.2  ","url":"https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5120","date":1700000000,"feedlabel":"Community Announcements"},
        {"gid":"5121","title":"Elsewhere","url":"https://example.com/post","date":1700000000},
        {"gid":"x","title":"Bad id","url":"https://store.steampowered.com/news","date":1700000000},
        {"gid":"5122","title":"Plain http","url":"http://store.steampowered.com/news","date":1700000000}
    ]}});
    let items = parse_news(&news);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].title, "Patch 1.2");
    assert_eq!(items[0].published_at, 1_700_000_000_000);
    assert!(steam_link(
        "https://steamcommunity.com/games/440/announcements/detail/1"
    ));
    assert!(!steam_link("https://store.steampowered.com.evil.test/x"));
    assert!(!steam_link("https://store.steampowered.com:8443/x"));
}

#[test]
fn the_histogram_fallback_sums_counts_and_uses_steams_labels() {
    let value = serde_json::json!({"success":1,"results":{"rollups":[
        {"date":1,"recommendations_up":9000,"recommendations_down":300},
        {"date":2,"recommendations_up":2358,"recommendations_down":687}
    ]}});
    assert_eq!(
        parse_histogram(&value),
        Some(ReviewSummary {
            description: "Very Positive".into(),
            percent: 92,
            total: 12_345
        })
    );
    assert_eq!(steam_label(97, 600), Some("Overwhelmingly Positive"));
    assert_eq!(steam_label(85, 30), Some("Positive"));
    assert_eq!(steam_label(55, 100), Some("Mixed"));
    assert_eq!(steam_label(10, 600), Some("Overwhelmingly Negative"));
    assert_eq!(steam_label(90, 9), None);
    let few = serde_json::json!({"results":{"rollups":[{"recommendations_up":3,"recommendations_down":1}]}});
    assert_eq!(parse_histogram(&few), None);
}
