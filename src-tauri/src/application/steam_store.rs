//! Steam's public review summary and news for one Steam game (D30), from Steam's own endpoints
//! with no key. Fetched only when the game's details open, never while a game runs, cached per
//! game (news a few hours, reviews about a day) and paced by the shared provider HTTP gate.
//! Nothing is crawled in the background.

use crate::providers::http::ProviderHttp;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::Arc;
use tokio::sync::Mutex;

pub const NEWS_TTL_MS: i64 = 4 * 3_600_000;
pub const REVIEWS_TTL_MS: i64 = 24 * 3_600_000;
/// How long the Overview data of a game is kept before Steam is asked again.
const OVERVIEW_TTL_MS: i64 = 3 * 24 * 60 * 60 * 1000;
/// What Steam says about a game (its description, makers, release, genres) is kept a week.
pub const INFO_TTL_MS: i64 = 7 * 24 * 3_600_000;
const MAX_NEWS: usize = 10;

/// "Very positive · 92% of 12,345 reviews · Steam".
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSummary {
    pub description: String,
    pub percent: u8,
    pub total: u64,
}

/// One Steam news post. Its link stays in the cache; the app opens it by id.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsItem {
    pub gid: String,
    pub title: String,
    pub feed_label: String,
    /// Unix ms.
    pub published_at: i64,
    /// The first lines of the post as plain text (its markup removed), for the news card.
    #[serde(default)]
    pub excerpt: String,
    #[serde(skip_serializing)]
    #[serde(default)]
    pub url: String,
}

/// What a store says about a game, for its About and Information (B2). Everything is the store's own
/// words; nothing here is ever written over what the person typed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    pub description: Option<String>,
    pub developers: Vec<String>,
    pub publishers: Vec<String>,
    /// As the store writes it, in the PC's language ("1 Oct, 2007").
    pub release_date: Option<String>,
    pub genres: Vec<String>,
}

impl GameInfo {
    pub fn is_empty(&self) -> bool {
        self.description.is_none()
            && self.developers.is_empty()
            && self.publishers.is_empty()
            && self.release_date.is_none()
            && self.genres.is_empty()
    }
}

pub(super) fn plain_text(raw: &str, limit: usize) -> Option<String> {
    // The store writes plain text with character references; a stray tag is dropped, not shown.
    let mut text = String::with_capacity(raw.len());
    let mut in_tag = false;
    for c in raw.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    let text = super::store_lists::decode_entities(&text);
    let text: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(limit)
        .collect();
    (!text.is_empty()).then_some(text)
}

fn names(value: Option<&serde_json::Value>, key: Option<&str>) -> Vec<String> {
    value
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter_map(|item| match key {
            Some(key) => item.get(key)?.as_str().map(str::to_owned),
            None => item.as_str().map(str::to_owned),
        })
        .filter_map(|name| plain_text(&name, 120))
        .take(6)
        .collect()
}

/// `appdetails` for one app: `{ "<id>": { "success": true, "data": { ... } } }`. None when Steam has
/// no page for it or says nothing useful.
pub fn parse_info(value: &serde_json::Value, app_id: &str) -> Option<GameInfo> {
    let entry = value.get(app_id)?;
    if entry.get("success")?.as_bool() != Some(true) {
        return None;
    }
    let data = entry.get("data")?;
    let info = GameInfo {
        description: data
            .get("short_description")
            .and_then(|d| d.as_str())
            .and_then(|d| plain_text(d, 1200)),
        developers: names(data.get("developers"), None),
        publishers: names(data.get("publishers"), None),
        release_date: data
            .get("release_date")
            .and_then(|r| r.get("date"))
            .and_then(|d| d.as_str())
            .and_then(|d| plain_text(d, 40)),
        genres: names(data.get("genres"), Some("description")),
    };
    (!info.is_empty()).then_some(info)
}

/// Steam's store address for one game's details: the PC's country and display language only.
pub fn info_url(app_id: &str, country: Option<&str>, language: &str) -> Option<reqwest::Url> {
    let mut url = reqwest::Url::parse("https://store.steampowered.com/api/appdetails").ok()?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("appids", app_id)
            .append_pair("l", language);
        if let Some(country) = country {
            query.append_pair("cc", country);
        }
    }
    Some(url)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameExtras {
    /// Set for Steam games only; the UI shows the empty states otherwise.
    pub steam: bool,
    pub reviews: Option<ReviewSummary>,
    pub news: Vec<NewsItem>,
}

#[async_trait]
pub trait SteamStoreClient: Send + Sync {
    async fn reviews(&self, app_id: &str) -> Result<Option<ReviewSummary>, String>;
    async fn news(&self, app_id: &str) -> Result<Vec<NewsItem>, String>;
    /// The store's own description, makers, release and genres; none when it has no page for the game.
    async fn info(&self, _app_id: &str) -> Result<Option<GameInfo>, String> {
        Ok(None)
    }
    /// The store page's trailers, screenshots, requirements and languages; none when it has no page for the game.
    async fn overview(
        &self,
        _app_id: &str,
    ) -> Result<Option<super::steam_overview::Overview>, String> {
        Ok(None)
    }
}

pub struct HttpSteamStore {
    http: ProviderHttp,
    /// The PC's country and display language, the only things about the person that Steam is told.
    country: Option<String>,
    language: &'static str,
}

impl HttpSteamStore {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            http: ProviderHttp::new().map_err(|_| "Steam requests are unavailable.")?,
            country: crate::infrastructure::region::user_country(),
            language: crate::infrastructure::region::user_steam_language(),
        })
    }
}

#[async_trait]
impl SteamStoreClient for HttpSteamStore {
    async fn reviews(&self, app_id: &str) -> Result<Option<ReviewSummary>, String> {
        let url = format!(
            "https://store.steampowered.com/appreviews/{app_id}?json=1&language=all&purchase_type=all&num_per_page=0&filter=summary"
        );
        if let Ok(value) = self
            .http
            .json::<serde_json::Value>(self.http.client.get(url))
            .await
        {
            return Ok(parse_reviews(&value));
        }
        // Some networks get only a redirect from appreviews; the histogram still answers.
        let url = format!(
            "https://store.steampowered.com/appreviewhistogram/{app_id}?l=english&review_score_preference=0"
        );
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "Steam reviews could not be read.")?;
        Ok(parse_histogram(&value))
    }
    async fn info(&self, app_id: &str) -> Result<Option<GameInfo>, String> {
        let url = info_url(app_id, self.country.as_deref(), self.language)
            .ok_or("Steam game information could not be read.")?;
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "Steam game information could not be read.")?;
        Ok(parse_info(&value, app_id))
    }
    async fn overview(
        &self,
        app_id: &str,
    ) -> Result<Option<super::steam_overview::Overview>, String> {
        let url = info_url(app_id, self.country.as_deref(), self.language)
            .ok_or("Steam game information could not be read.")?;
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "Steam game information could not be read.")?;
        Ok(super::steam_overview::parse_overview(&value, app_id))
    }
    async fn news(&self, app_id: &str) -> Result<Vec<NewsItem>, String> {
        let url = format!(
            "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={app_id}&count={MAX_NEWS}&maxlength=600&feeds=steam_community_announcements&format=json"
        );
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "Steam news could not be read.")?;
        Ok(parse_news(&value))
    }
}

/// Steam's own summary; no score without reviews.
pub fn parse_reviews(value: &serde_json::Value) -> Option<ReviewSummary> {
    let summary = value.get("query_summary")?;
    let positive = summary.get("total_positive")?.as_u64()?;
    let total = summary.get("total_reviews")?.as_u64()?;
    if total == 0 || positive > total {
        return None;
    }
    let description = summary
        .get("review_score_desc")
        .and_then(|d| d.as_str())
        .map(str::trim)
        .filter(|d| !d.is_empty() && d.len() <= 64 && !d.contains(" user reviews"))
        .unwrap_or("Reviews")
        .to_owned();
    Some(ReviewSummary {
        description,
        percent: ((positive * 100 + total / 2) / total) as u8,
        total,
    })
}

/// Steam's published review labels, from the share of positive reviews and their number.
/// Fewer than 10 reviews get no label, as on Steam.
pub fn steam_label(percent: u8, total: u64) -> Option<&'static str> {
    if total < 10 {
        return None;
    }
    Some(match percent {
        95..=100 if total >= 500 => "Overwhelmingly Positive",
        80..=100 if total >= 50 => "Very Positive",
        80..=100 => "Positive",
        70..=79 => "Mostly Positive",
        40..=69 => "Mixed",
        20..=39 => "Mostly Negative",
        0..=19 if total >= 500 => "Overwhelmingly Negative",
        0..=19 if total >= 50 => "Very Negative",
        _ => "Negative",
    })
}

/// The review histogram's rollups summed into one summary, labelled like Steam.
pub fn parse_histogram(value: &serde_json::Value) -> Option<ReviewSummary> {
    let rollups = value.get("results")?.get("rollups")?.as_array()?;
    let (mut up, mut down) = (0u64, 0u64);
    for rollup in rollups {
        up = up.saturating_add(rollup.get("recommendations_up")?.as_u64()?);
        down = down.saturating_add(rollup.get("recommendations_down")?.as_u64()?);
    }
    let total = up.checked_add(down)?;
    if total == 0 {
        return None;
    }
    let percent = ((up * 100 + total / 2) / total) as u8;
    Some(ReviewSummary {
        description: steam_label(percent, total)?.to_owned(),
        percent,
        total,
    })
}

/// Only Steam-hosted https links are kept, so the app never opens anything else.
pub fn steam_link(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.port().is_none()
            && matches!(
                u.host_str(),
                Some("store.steampowered.com" | "steamcommunity.com" | "steamstore-a.akamaihd.net")
            )
    })
}

/// The first lines of a Steam post as plain text: its BBCode, tags, links to Steam's own images and
/// character references removed, cut at a word, at most 220 characters.
pub fn news_excerpt(raw: &str) -> String {
    // A picture's address is not text: [img]...[/img] goes whole.
    let mut source = raw.to_owned();
    while let Some(start) = source.find("[img]") {
        let end = source[start..]
            .find("[/img]")
            .map_or(source.len(), |at| start + at + "[/img]".len());
        source.replace_range(start..end, " ");
    }
    let mut out = String::with_capacity(source.len());
    let mut depth_bracket = false;
    let mut in_tag = false;
    for c in source.chars() {
        match c {
            '[' if !in_tag => depth_bracket = true,
            ']' if depth_bracket => {
                depth_bracket = false;
                out.push(' ');
            }
            '<' if !depth_bracket => in_tag = true,
            '>' if in_tag => {
                in_tag = false;
                out.push(' ');
            }
            _ if depth_bracket || in_tag => {}
            _ => out.push(c),
        }
    }
    let text = super::store_lists::decode_entities(&out);
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|w| !w.starts_with("{STEAM_CLAN_IMAGE}") && !w.starts_with("http"))
        .collect();
    let joined = words.join(" ");
    if joined.chars().count() <= 220 {
        return joined;
    }
    let cut: String = joined.chars().take(220).collect();
    let cut = cut.rsplit_once(' ').map_or(cut.as_str(), |(head, _)| head);
    format!("{}…", cut.trim_end_matches(|c: char| ".,;:- ".contains(c)))
}

pub fn parse_news(value: &serde_json::Value) -> Vec<NewsItem> {
    let Some(items) = value
        .get("appnews")
        .and_then(|n| n.get("newsitems"))
        .and_then(|n| n.as_array())
    else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let gid = item.get("gid")?.as_str()?;
            let title: String = item
                .get("title")?
                .as_str()?
                .trim()
                .chars()
                .take(200)
                .collect();
            let url = item.get("url")?.as_str()?;
            let date = item.get("date")?.as_i64()?;
            (gid.len() <= 32
                && gid.bytes().all(|b| b.is_ascii_digit())
                && !title.is_empty()
                && steam_link(url)
                && date > 0)
                .then(|| NewsItem {
                    gid: gid.to_owned(),
                    title,
                    feed_label: item
                        .get("feedlabel")
                        .and_then(|l| l.as_str())
                        .map(|l| l.chars().take(64).collect())
                        .unwrap_or_else(|| "Steam news".into()),
                    published_at: date.saturating_mul(1000),
                    excerpt: item
                        .get("contents")
                        .and_then(|c| c.as_str())
                        .map(news_excerpt)
                        .unwrap_or_default(),
                    url: url.to_owned(),
                })
        })
        .take(MAX_NEWS)
        .collect()
}

pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

#[derive(Clone)]
pub struct SteamStoreService {
    pool: SqlitePool,
    client: Arc<dyn SteamStoreClient>,
    clock: Clock,
    /// One Steam request sequence at a time across the app.
    single: Arc<Mutex<()>>,
    /// Epic's own catalog cache on this PC (the launcher keeps a description and developer per game).
    epic_catalog: Option<Arc<dyn Fn() -> Option<std::path::PathBuf> + Send + Sync>>,
}

impl SteamStoreService {
    pub fn new(pool: SqlitePool, client: Arc<dyn SteamStoreClient>, clock: Clock) -> Self {
        Self {
            pool,
            client,
            clock,
            single: Arc::new(Mutex::new(())),
            epic_catalog: None,
        }
    }

    /// Lets an Epic game's page use the description and developer the Epic launcher itself keeps.
    pub fn with_epic_catalog(
        mut self,
        catalog: Arc<dyn Fn() -> Option<std::path::PathBuf> + Send + Sync>,
    ) -> Self {
        self.epic_catalog = Some(catalog);
        self
    }

    async fn cached_info(&self, app_id: &str) -> Option<(Option<GameInfo>, i64)> {
        let (json, at): (String, i64) =
            sqlx::query_as("SELECT payload_json, fetched_at FROM game_info_cache WHERE app_id=?")
                .bind(app_id)
                .fetch_optional(&self.pool)
                .await
                .ok()
                .flatten()?;
        Some((serde_json::from_str(&json).ok().flatten(), at))
    }

    async fn store_info(&self, app_id: &str, info: &Option<GameInfo>, at: i64) {
        let json = serde_json::to_string(info).unwrap_or_else(|_| "null".into());
        let _ = sqlx::query(
            "INSERT INTO game_info_cache(app_id,payload_json,fetched_at) VALUES(?,?,?) \
             ON CONFLICT(app_id) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at",
        )
        .bind(app_id)
        .bind(json)
        .bind(at)
        .execute(&self.pool)
        .await;
    }

    /// What the store says about one game: Steam's public page for a Steam game (kept a week, asked
    /// when the game's page opens), the launcher's own catalog for an Epic game. With `network` false
    /// (a game is running) only what is kept answers.
    pub async fn info(&self, game_id: &str, network: bool) -> Result<Option<GameInfo>, String> {
        if let Some(app_id) = self.app_id(game_id).await? {
            let now = (self.clock)();
            let cached = self.cached_info(&app_id).await;
            if let Some((info, at)) = &cached {
                if now >= *at && now - *at < INFO_TTL_MS {
                    return Ok(info.clone());
                }
            }
            if network {
                let _turn = self.single.lock().await;
                if let Ok(info) = self.client.info(&app_id).await {
                    self.store_info(&app_id, &info, now).await;
                    return Ok(info);
                }
            }
            return Ok(cached.and_then(|(info, _)| info));
        }
        Ok(self.epic_info(game_id).await)
    }

    /// The Steam page's trailers, screenshots, requirements and languages for the game's page (D101): for a Steam
    /// game, or a game matched to one by name. Kept for three days; with `network` false (a game is running) only
    /// what is kept answers.
    pub async fn overview(
        &self,
        game_id: &str,
        network: bool,
    ) -> Result<Option<super::steam_overview::Overview>, String> {
        let app_id = match self.app_id(game_id).await? {
            Some(id) => id,
            None => {
                let linked: Option<String> = sqlx::query_scalar(
                    "SELECT store_app_id FROM art_matches WHERE game_id=? AND linked=1",
                )
                .bind(game_id)
                .fetch_optional(&self.pool)
                .await
                .map_err(|_| "The game's Steam id could not be read.")?;
                match linked.filter(|id| {
                    (1..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
                }) {
                    Some(id) => id,
                    None => return Ok(None),
                }
            }
        };
        let now = (self.clock)();
        let cached: Option<(String, i64)> = sqlx::query_as(
            "SELECT payload_json, fetched_at FROM game_overview_cache WHERE app_id=?",
        )
        .bind(&app_id)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten();
        let kept = cached
            .as_ref()
            .and_then(|(json, _)| serde_json::from_str(json).ok());
        if let Some((_, at)) = &cached {
            if now >= *at && now - *at < OVERVIEW_TTL_MS {
                return Ok(kept);
            }
        }
        if network {
            let _turn = self.single.lock().await;
            if let Ok(fresh) = self.client.overview(&app_id).await {
                let json = serde_json::to_string(&fresh).unwrap_or_else(|_| "null".into());
                let _ = sqlx::query(
                    "INSERT INTO game_overview_cache(app_id,payload_json,fetched_at) VALUES(?,?,?) \
                     ON CONFLICT(app_id) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at",
                )
                .bind(&app_id)
                .bind(json)
                .bind(now)
                .execute(&self.pool)
                .await;
                return Ok(fresh);
            }
        }
        Ok(kept)
    }

    async fn epic_info(&self, game_id: &str) -> Option<GameInfo> {
        let catalog = (self.epic_catalog.as_ref()?)()?;
        let external: String = sqlx::query_scalar(
            "SELECT gs.external_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE gs.game_id=? AND si.source_type_id='epic' ORDER BY gs.id LIMIT 1",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten()?;
        let item = super::launcher_art::epic_catalog_item_id(&external)?;
        let bytes = tokio::task::spawn_blocking(move || std::fs::read(catalog).ok())
            .await
            .ok()
            .flatten()?;
        super::launcher_art::epic_game_info(&bytes, &item)
    }

    /// One Steam game whose information is missing or a week old, asked for slowly in the background
    /// (the caller paces it and never calls while a game runs). True when a game was handled.
    pub async fn backfill_one(&self) -> bool {
        let now = (self.clock)();
        let app_id: Option<String> = sqlx::query_scalar(
            "SELECT gs.external_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE si.source_type_id='steam' AND gs.external_id NOT GLOB '*[^0-9]*' \
               AND length(gs.external_id) BETWEEN 1 AND 16 \
               AND NOT EXISTS (SELECT 1 FROM game_info_cache c WHERE c.app_id=gs.external_id AND c.fetched_at>?) \
             ORDER BY gs.id LIMIT 1",
        )
        .bind(now - INFO_TTL_MS)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten();
        let Some(app_id) = app_id else {
            return false;
        };
        let _turn = self.single.lock().await;
        match self.client.info(&app_id).await {
            Ok(info) => self.store_info(&app_id, &info, now).await,
            // Not reachable now: tried again in an hour, not at once.
            Err(_) => {
                self.store_info(&app_id, &None, now - INFO_TTL_MS + 3_600_000)
                    .await
            }
        }
        true
    }

    async fn app_id(&self, game_id: &str) -> Result<Option<String>, String> {
        let id: Option<String> = sqlx::query_scalar(
            "SELECT gs.external_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE gs.game_id=? AND si.source_type_id='steam' ORDER BY gs.id LIMIT 1",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The game's Steam id could not be read.")?;
        Ok(id.filter(|id| (1..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())))
    }

    async fn cached(&self, app_id: &str, kind: &str) -> Option<(String, i64)> {
        sqlx::query_as(
            "SELECT payload_json, fetched_at FROM steam_store_cache WHERE app_id=? AND kind=?",
        )
        .bind(app_id)
        .bind(kind)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten()
    }

    async fn store(&self, app_id: &str, kind: &str, payload: &str) {
        let _ = sqlx::query(
            "INSERT INTO steam_store_cache(app_id,kind,payload_json,fetched_at) VALUES(?,?,?,?) \
             ON CONFLICT(app_id,kind) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at",
        )
        .bind(app_id)
        .bind(kind)
        .bind(payload)
        .bind((self.clock)())
        .execute(&self.pool)
        .await;
    }

    /// Reviews and news for one game. With `network` false (a game is running, or offline) only
    /// the cache answers. A failed request falls back to what was cached before.
    pub async fn extras(&self, game_id: &str, network: bool) -> Result<GameExtras, String> {
        let Some(app_id) = self.app_id(game_id).await? else {
            return Ok(GameExtras::default());
        };
        let now = (self.clock)();
        let reviews_cache = self.cached(&app_id, "reviews").await;
        let news_cache = self.cached(&app_id, "news").await;
        let fresh = |cache: &Option<(String, i64)>, ttl: i64| {
            cache
                .as_ref()
                .is_some_and(|(_, at)| now - at < ttl && now >= *at)
        };

        let mut reviews_json = reviews_cache.as_ref().map(|(json, _)| json.clone());
        let mut news_json = news_cache.as_ref().map(|(json, _)| json.clone());
        if network && (!fresh(&reviews_cache, REVIEWS_TTL_MS) || !fresh(&news_cache, NEWS_TTL_MS)) {
            let _turn = self.single.lock().await;
            if !fresh(&reviews_cache, REVIEWS_TTL_MS) {
                if let Ok(reviews) = self.client.reviews(&app_id).await {
                    let json = serde_json::to_string(&reviews).unwrap_or_else(|_| "null".into());
                    self.store(&app_id, "reviews", &json).await;
                    reviews_json = Some(json);
                }
            }
            if !fresh(&news_cache, NEWS_TTL_MS) {
                if let Ok(news) = self.client.news(&app_id).await {
                    let json = serde_json::to_string(
                        &news
                            .iter()
                            .map(|n| serde_json::json!({"gid":n.gid,"title":n.title,"feedLabel":n.feed_label,"publishedAt":n.published_at,"excerpt":n.excerpt,"url":n.url}))
                            .collect::<Vec<_>>(),
                    )
                    .unwrap_or_else(|_| "[]".into());
                    self.store(&app_id, "news", &json).await;
                    news_json = Some(json);
                }
            }
        }
        Ok(GameExtras {
            steam: true,
            reviews: reviews_json.and_then(|json| serde_json::from_str(&json).ok().flatten()),
            news: news_json
                .and_then(|json| serde_json::from_str(&json).ok())
                .unwrap_or_default(),
        })
    }

    /// The cached link of one news post, checked again before it is opened.
    pub async fn news_link(&self, game_id: &str, gid: &str) -> Result<String, String> {
        let app_id = self
            .app_id(game_id)
            .await?
            .ok_or("This isn't a Steam game.")?;
        let (json, _) = self
            .cached(&app_id, "news")
            .await
            .ok_or("That news post is no longer available.")?;
        let news: Vec<NewsItem> = serde_json::from_str(&json).unwrap_or_default();
        news.into_iter()
            .find(|n| n.gid == gid)
            .map(|n| n.url)
            .filter(|url| steam_link(url))
            .ok_or_else(|| "That news post is no longer available.".to_owned())
    }
}
