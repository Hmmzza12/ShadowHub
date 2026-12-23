use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        steam_overview::{parse_overview, parse_trailers, Overview, Trailer},
        steam_store::{
            info_url, news_excerpt, parse_histogram, parse_info, parse_news, parse_reviews,
            steam_label, steam_link, GameInfo, NewsItem, ReviewSummary, SteamStoreClient,
            SteamStoreService, INFO_TTL_MS, NEWS_TTL_MS, REVIEWS_TTL_MS,
        },
    },
    infrastructure::{region::steam_language, storage::StoragePaths},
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
    infos: AtomicUsize,
    failing: std::sync::atomic::AtomicBool,
    /// The game's store page in the person's country, and in the US; how often each was asked for.
    page: std::sync::Mutex<serde_json::Value>,
    us_page: std::sync::Mutex<serde_json::Value>,
    pages: AtomicUsize,
    us_pages: AtomicUsize,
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
    async fn info(&self, app_id: &str) -> Result<Option<GameInfo>, String> {
        self.infos.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(Some(GameInfo {
            description: Some(format!("About game {app_id}")),
            developers: vec!["Dev Studio".into()],
            publishers: vec!["Pub House".into()],
            release_date: Some("1 Oct, 2007".into()),
            genres: vec!["Action".into()],
            full_game: (app_id == "2848330").then(|| "1627720".into()),
            source: None,
        }))
    }
    async fn overview(&self, app_id: &str) -> Result<Option<Overview>, String> {
        self.pages.fetch_add(1, Ordering::SeqCst);
        Ok(parse_overview(&self.page.lock().unwrap(), app_id))
    }
    async fn us_trailers(&self, app_id: &str) -> Result<Vec<Trailer>, String> {
        self.us_pages.fetch_add(1, Ordering::SeqCst);
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(parse_trailers(&self.us_page.lock().unwrap(), app_id))
    }
    async fn players(&self, _app_id: &str) -> Result<Option<u64>, String> {
        if self.failing.load(Ordering::SeqCst) {
            return Err("offline".into());
        }
        Ok(Some(1_234))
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
            excerpt: "First lines.".into(),
            url: "https://store.steampowered.com/news/app/440/view/5120".into(),
        }])
    }
}

struct Fixture {
    _temporary: TempDir,
    service: SteamStoreService,
    pool: sqlx::SqlitePool,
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
        pool: database.pool().clone(),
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

#[test]
fn steams_game_details_keep_only_plain_text_and_the_few_fields_the_page_shows() {
    let value = serde_json::json!({"440": {"success": true, "data": {
        "short_description": "A &quot;team&quot; game &amp; more.<br>Second <b>line</b>&#39;s end.",
        "developers": ["Valve", "  ", "A\u{0}B"],
        "publishers": ["Valve"],
        "release_date": {"coming_soon": false, "date": "10 Oct, 2007"},
        "genres": [{"id": "1", "description": "Action"}, {"id": "2"}],
        "pc_requirements": {"minimum": "<strong>big</strong>"}
    }}});
    let info = parse_info(&value, "440").unwrap();
    assert_eq!(
        info.description.as_deref(),
        Some("A \"team\" game & more.Second line's end.")
    );
    assert_eq!(info.developers[0], "Valve");
    assert_eq!(info.publishers, ["Valve"]);
    assert_eq!(info.release_date.as_deref(), Some("10 Oct, 2007"));
    assert_eq!(info.genres, ["Action"]);
    // A page Steam does not have, or one that says nothing, is no information.
    assert!(parse_info(&serde_json::json!({"440": {"success": false}}), "440").is_none());
    assert!(parse_info(
        &serde_json::json!({"440": {"success": true, "data": {}}}),
        "440"
    )
    .is_none());
    assert!(parse_info(&value, "570").is_none());
    let long = "x".repeat(5000);
    let capped = parse_info(
        &serde_json::json!({"1": {"success": true, "data": {"short_description": long}}}),
        "1",
    )
    .unwrap();
    assert_eq!(capped.description.unwrap().chars().count(), 1200);
}

#[test]
fn steam_is_told_only_the_country_and_the_display_language() {
    let url = info_url("440", Some("MA"), "french").unwrap();
    assert_eq!(url.host_str(), Some("store.steampowered.com"));
    let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query.len(), 3);
    assert_eq!(
        (
            query["appids"].as_str(),
            query["l"].as_str(),
            query["cc"].as_str()
        ),
        ("440", "french", "MA")
    );
    let bare: std::collections::HashMap<_, _> = info_url("440", None, "english")
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    assert!(!bare.contains_key("cc"));
    // Windows' display language, in Steam's own names; English when Steam has no such language.
    for (tag, name) in [
        ("fr-FR", "french"),
        ("en-GB", "english"),
        ("pt-BR", "brazilian"),
        ("pt-PT", "portuguese"),
        ("es-ES", "spanish"),
        ("es-MX", "latam"),
        ("zh-CN", "schinese"),
        ("zh-TW", "tchinese"),
        ("ja-JP", "japanese"),
        ("ko-KR", "koreana"),
        ("nb-NO", "norwegian"),
        ("xx-YY", "english"),
        ("", "english"),
    ] {
        assert_eq!(steam_language(tag), name, "{tag}");
    }
}

#[tokio::test]
async fn a_steam_games_information_is_asked_once_a_week_and_kept_when_steam_cannot_be_reached() {
    let f = fixture().await;
    let first = f.service.info("g-steam", true).await.unwrap().unwrap();
    assert_eq!(first.description.as_deref(), Some("About game 440"));
    assert_eq!(first.genres, ["Action"]);
    f.service.info("g-steam", true).await.unwrap();
    assert_eq!(f.steam.infos.load(Ordering::SeqCst), 1);
    // A game is running: only what is kept answers, however old.
    f.now.fetch_add(INFO_TTL_MS + 1, Ordering::SeqCst);
    assert!(f.service.info("g-steam", false).await.unwrap().is_some());
    assert_eq!(f.steam.infos.load(Ordering::SeqCst), 1);
    // A week later it is asked again; if Steam cannot be reached the old answer stays.
    f.steam.failing.store(true, Ordering::SeqCst);
    assert!(f.service.info("g-steam", true).await.unwrap().is_some());
    assert_eq!(f.steam.infos.load(Ordering::SeqCst), 2);
    // A game that is not a Steam or Epic game has none.
    assert!(f.service.info("g-gog", true).await.unwrap().is_none());
}

#[tokio::test]
async fn a_dlcs_full_game_is_learnt_once_also_for_information_kept_by_an_older_version() {
    let f = fixture().await;
    let kept = |pool: sqlx::SqlitePool, app: &'static str| async move {
        sqlx::query_scalar::<_, Option<String>>(
            "SELECT json_extract(payload_json,'$.fullGame') FROM game_info_cache WHERE app_id=?",
        )
        .bind(app)
        .fetch_optional(&pool)
        .await
        .unwrap()
        .flatten()
    };
    // Kept before the full game was: asked once more, then known for good, also when it is no DLC.
    sqlx::query(
        "INSERT INTO game_info_cache(app_id,payload_json,fetched_at) VALUES('2848330','{\"description\":\"x\"}',?)",
    )
    .bind(f.now.load(Ordering::SeqCst))
    .execute(&f.pool)
    .await
    .unwrap();
    for _ in 0..2 {
        f.service.learn_full_game("2848330").await;
        f.service.learn_full_game("620").await;
    }
    assert_eq!(f.steam.infos.load(Ordering::SeqCst), 2);
    assert_eq!(
        kept(f.pool.clone(), "2848330").await.as_deref(),
        Some("1627720")
    );
    assert_eq!(kept(f.pool.clone(), "620").await, None);
    // Only a DLC points at another game.
    let page = |kind: &str| serde_json::json!({"7":{"success":true,"data":{"type":kind,"short_description":"x","fullgame":{"appid":"9","name":"Nine"}}}});
    let full = |kind: &str| parse_info(&page(kind), "7").unwrap().full_game;
    assert_eq!(full("dlc").as_deref(), Some("9"));
    assert_eq!(full("demo"), None);
}

#[tokio::test]
async fn a_game_matched_to_steam_has_its_information_news_and_players() {
    let f = fixture().await;
    assert!(f.service.players("g-gog", true).await.unwrap().is_none());
    sqlx::query(
        "INSERT INTO art_matches(game_id,store_app_id,rank,title,score,linked,chosen,updated_at) VALUES('g-gog','620',0,'Gog Game',1.0,1,0,1)",
    )
    .execute(&f.pool)
    .await
    .unwrap();
    let info = f.service.info("g-gog", true).await.unwrap().unwrap();
    assert_eq!(info.description.as_deref(), Some("About game 620"));
    assert_eq!(info.source.as_deref(), Some("Steam"));
    let extras = f.service.extras("g-gog", true).await.unwrap();
    assert!(extras.steam && extras.reviews.is_some() && extras.news.len() == 1);
    assert!(f.service.news_link("g-gog", "5120").await.is_ok());
    assert_eq!(f.service.players("g-gog", true).await.unwrap(), Some(1_234));
    // Asked at most every ten minutes, and not while a game runs.
    f.steam.failing.store(true, Ordering::SeqCst);
    assert_eq!(f.service.players("g-gog", true).await.unwrap(), Some(1_234));
    f.now.fetch_add(11 * 60_000, Ordering::SeqCst);
    assert_eq!(f.service.players("g-gog", false).await.unwrap(), None);
    assert_eq!(f.service.players("g-gog", true).await.unwrap(), None);
}

#[tokio::test]
async fn the_background_fills_one_steam_game_at_a_time_and_does_not_retry_a_failure_at_once() {
    let f = fixture().await;
    assert!(f.service.backfill_one().await);
    assert_eq!(f.steam.infos.load(Ordering::SeqCst), 1);
    // Only one Steam game: nothing more to do until its week is over.
    assert!(!f.service.backfill_one().await);
    f.now.fetch_add(INFO_TTL_MS + 1, Ordering::SeqCst);
    f.steam.failing.store(true, Ordering::SeqCst);
    assert!(f.service.backfill_one().await);
    // The failure is remembered for an hour, so the loop does not hammer Steam.
    assert!(!f.service.backfill_one().await);
    f.now.fetch_add(3_600_001, Ordering::SeqCst);
    f.steam.failing.store(false, Ordering::SeqCst);
    assert!(f.service.backfill_one().await);
    assert_eq!(f.steam.infos.load(Ordering::SeqCst), 3);
}

#[test]
fn a_news_post_gives_its_first_lines_as_plain_text() {
    let raw = "[p]Patch [b]1.2[/b] is out &amp; fixes the &quot;menu&quot;.[/p][img]{STEAM_CLAN_IMAGE}/1/a.png[/img]<br>Read more at https://example.com/post today";
    assert_eq!(
        news_excerpt(raw),
        "Patch 1.2 is out & fixes the \"menu\". Read more at today"
    );
    let long = format!("[p]{}[/p]", "word ".repeat(100));
    let cut = news_excerpt(&long);
    assert!(cut.chars().count() <= 221, "{}", cut.chars().count());
    assert!(cut.ends_with('…'));
    assert_eq!(news_excerpt("[img]{STEAM_CLAN_IMAGE}/x.png[/img]"), "");
    // The feed's `contents` becomes the excerpt, and the post still has no link in its JSON.
    let parsed = parse_news(&serde_json::json!({"appnews": {"newsitems": [{
        "gid": "5", "title": "Patch", "url": "https://store.steampowered.com/news/app/440/view/5",
        "date": 100, "feedlabel": "Community Announcements", "contents": "[p]Hello there[/p]"
    }]}}));
    assert_eq!(parsed[0].excerpt, "Hello there");
    assert!(!serde_json::to_string(&parsed[0])
        .unwrap()
        .contains("steampowered"));
}

#[tokio::test]
async fn a_game_without_trailers_here_gets_only_them_from_the_us_store() {
    const DAY: i64 = 24 * 3_600_000;
    let movie = |name: &str| serde_json::json!([{"name": name, "hls_h264": "https://video.akamai.steamstatic.com/store_trailers/440/a.m3u8"}]);
    let asked = |f: &Fixture| {
        (
            f.steam.pages.load(Ordering::SeqCst),
            f.steam.us_pages.load(Ordering::SeqCst),
        )
    };
    let f = fixture().await;
    let open = || f.service.overview("g-steam", true);
    *f.steam.us_page.lock().unwrap() = serde_json::json!({"440": {"success": true, "data": {
        "movies": movie("Launch Trailer"), "supported_languages": "Klingon", "controller_support": "partial"}}});

    // Hidden in the person's country: never looked for in another one.
    *f.steam.page.lock().unwrap() = serde_json::json!({"440": {"success": false}});
    assert_eq!(open().await.unwrap(), None);
    assert_eq!(asked(&f), (1, 0));

    // A record from before this existed, without trailers: only the US store is asked, once, by two pages at a time.
    let visible = serde_json::json!({"440": {"success": true, "data": {
        "supported_languages": "French", "controller_support": "full"}}});
    let old = serde_json::to_string(&parse_overview(&visible, "440")).unwrap();
    assert!(!old.contains("usAskedAt"));
    sqlx::query("UPDATE game_overview_cache SET payload_json=?")
        .bind(old)
        .execute(&f.pool)
        .await
        .unwrap();
    let kept = f.service.overview("g-steam", false).await.unwrap().unwrap();
    assert!(kept.trailers.is_empty());
    let (page, same) = tokio::join!(open(), open());
    let page = page.unwrap().unwrap();
    assert_eq!(same.unwrap().as_ref(), Some(&page));
    assert_eq!(page.trailers[0].name, "Launch Trailer");
    assert_eq!(page.languages[0].name, "French");
    assert_eq!(page.controller.as_deref(), Some("full"));
    assert_eq!(asked(&f), (1, 1));

    // Three days later both are asked again. A failure keeps the trailers and is not repeated before its time.
    *f.steam.page.lock().unwrap() = visible;
    f.steam.failing.store(true, Ordering::SeqCst);
    f.now.fetch_add(3 * DAY, Ordering::SeqCst);
    assert_eq!(open().await.unwrap().unwrap().trailers.len(), 1);
    f.now.fetch_add(2 * DAY, Ordering::SeqCst);
    assert_eq!(open().await.unwrap().unwrap().trailers.len(), 1);
    assert_eq!(asked(&f), (2, 2));

    // Trailers of the person's own store are used as they are.
    *f.steam.page.lock().unwrap() =
        serde_json::json!({"440": {"success": true, "data": {"movies": movie("Bande-annonce")}}});
    f.now.fetch_add(DAY, Ordering::SeqCst);
    let page = open().await.unwrap().unwrap();
    assert_eq!(page.trailers[0].name, "Bande-annonce");
    assert_eq!(asked(&f), (3, 2));
}
