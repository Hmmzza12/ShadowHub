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
    #[serde(skip_serializing)]
    #[serde(default)]
    pub url: String,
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
}

pub struct HttpSteamStore {
    http: ProviderHttp,
}

impl HttpSteamStore {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            http: ProviderHttp::new().map_err(|_| "Steam requests are unavailable.")?,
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
    async fn news(&self, app_id: &str) -> Result<Vec<NewsItem>, String> {
        let url = format!(
            "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={app_id}&count={MAX_NEWS}&maxlength=1&feeds=steam_community_announcements&format=json"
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
}

impl SteamStoreService {
    pub fn new(pool: SqlitePool, client: Arc<dyn SteamStoreClient>, clock: Clock) -> Self {
        Self {
            pool,
            client,
            clock,
            single: Arc::new(Mutex::new(())),
        }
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
                            .map(|n| serde_json::json!({"gid":n.gid,"title":n.title,"feedLabel":n.feed_label,"publishedAt":n.published_at,"url":n.url}))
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
