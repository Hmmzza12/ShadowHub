//! What Steam's public store says about the apps a person has played (is it a game, and its name), asked
//! for in batches with no key and kept in `steam_app_catalog`: a game for good, a non-game for two months,
//! an app the store has no page for for a week. Only app numbers are sent. Nothing is asked while a game
//! runs (the caller rests then), and nothing is logged but counts.

use crate::providers::http::ProviderHttp;
use crate::sources::steam::catalog::{parse_items, AppKind, SteamCatalog};
use async_trait::async_trait;
use sqlx::SqlitePool;
use std::{collections::HashMap, sync::Arc};

const ENDPOINT: &str = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1";
/// Apps asked about in one request.
const CHUNK: usize = 40;
const UNLISTED_RETRY_MS: i64 = 7 * 24 * 3_600_000;
const OTHER_TTL_MS: i64 = 60 * 24 * 3_600_000;

pub struct HttpSteamCatalog {
    pool: SqlitePool,
    http: ProviderHttp,
    endpoint: String,
    country: Option<String>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl HttpSteamCatalog {
    pub fn new(
        pool: SqlitePool,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Result<Self, String> {
        Self::at(
            pool,
            clock,
            ENDPOINT.to_owned(),
            crate::infrastructure::region::user_country(),
        )
    }

    /// Another address, for tests.
    pub fn at(
        pool: SqlitePool,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
        endpoint: String,
        country: Option<String>,
    ) -> Result<Self, String> {
        Ok(Self {
            pool,
            http: ProviderHttp::new().map_err(|_| "Steam requests are unavailable.")?,
            endpoint,
            country,
            clock,
        })
    }

    async fn rows(&self, ids: &[u32]) -> HashMap<u32, (String, Option<String>, i64)> {
        let mut rows = HashMap::new();
        for chunk in ids.chunks(400) {
            let marks = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "SELECT app_id, kind, name, fetched_at FROM steam_app_catalog WHERE app_id IN ({marks})"
            );
            let mut query = sqlx::query_as::<_, (String, String, Option<String>, i64)>(
                sqlx::AssertSqlSafe(sql),
            );
            for id in chunk {
                query = query.bind(id.to_string());
            }
            for (app, kind, name, at) in query.fetch_all(&self.pool).await.unwrap_or_default() {
                if let Ok(app) = app.parse::<u32>() {
                    rows.insert(app, (kind, name, at));
                }
            }
        }
        rows
    }
}

#[async_trait]
impl SteamCatalog for HttpSteamCatalog {
    async fn games(&self, app_ids: &[u32]) -> HashMap<u32, String> {
        self.rows(app_ids)
            .await
            .into_iter()
            .filter_map(|(app, (kind, name, _))| (kind == "game").then_some((app, name?)))
            .collect()
    }

    async fn unasked(&self, app_ids: &[u32]) -> Vec<u32> {
        let now = (self.clock)();
        let rows = self.rows(app_ids).await;
        app_ids
            .iter()
            .copied()
            .filter(|id| match rows.get(id) {
                None => true,
                Some((kind, _, at)) => match kind.as_str() {
                    "unlisted" => now - at > UNLISTED_RETRY_MS,
                    "other" => now - at > OTHER_TTL_MS,
                    _ => false,
                },
            })
            .collect()
    }

    async fn ask(&self, app_ids: &[u32]) -> Result<(), String> {
        let unreachable = || "Steam's store could not be reached.".to_owned();
        for chunk in app_ids.chunks(CHUNK) {
            let input = serde_json::json!({
                "ids": chunk.iter().map(|appid| serde_json::json!({"appid": appid})).collect::<Vec<_>>(),
                "context": {"language": "english", "country_code": self.country.as_deref().unwrap_or("US")},
                "data_request": {"include_basic_info": true},
            });
            let mut url = reqwest::Url::parse(&self.endpoint).map_err(|_| unreachable())?;
            url.query_pairs_mut()
                .append_pair("input_json", &input.to_string());
            let value: serde_json::Value = self
                .http
                .json(self.http.client.get(url))
                .await
                .map_err(|_| unreachable())?;
            let answers = parse_items(&value, chunk).ok_or_else(unreachable)?;
            let now = (self.clock)();
            let mut tx = self
                .pool
                .begin()
                .await
                .map_err(|_| "The store's answers could not be kept.".to_owned())?;
            for (app, entry) in answers {
                let kind = match entry.kind {
                    AppKind::Game => "game",
                    AppKind::Other => "other",
                    AppKind::Unlisted => "unlisted",
                };
                sqlx::query(
                    "INSERT INTO steam_app_catalog(app_id, kind, name, fetched_at) VALUES(?,?,?,?) \
                     ON CONFLICT(app_id) DO UPDATE SET kind=excluded.kind, name=excluded.name, fetched_at=excluded.fetched_at",
                )
                .bind(app.to_string())
                .bind(kind)
                .bind(entry.name)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(|_| "The store's answers could not be kept.".to_owned())?;
            }
            tx.commit()
                .await
                .map_err(|_| "The store's answers could not be kept.".to_owned())?;
        }
        Ok(())
    }
}
