//! The Store and the Wishlist (D48, D50, D52). The Store shows Steam's public store data (what is
//! popular, new, coming soon or on sale, and a search) with the price where Steam shares it; it never
//! buys or downloads anything. "View in store" opens the store's own page (Steam) or its own search
//! (Epic, GOG) in the browser; the addresses are built here from a store name, an id and a title,
//! never taken from the page. The Wishlist is local: Store games the person added, plus library
//! games still marked Wanted. A game that arrives in the library leaves the list by itself.
//! Steam is asked only when a screen opens, at most every 20 minutes per list, paced by the shared
//! provider gate, and never while a game runs.

use crate::providers::http::ProviderHttp;
use async_trait::async_trait;
use serde::Serialize;
use sqlx::{Row, SqlitePool};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::Mutex;

pub const FEED_TTL_MS: i64 = 20 * 60_000;
pub const PRICE_TTL_MS: i64 = 60 * 60_000;
pub const ASSET_TTL_MS: i64 = 6 * 60 * 60_000;
const MAX_ITEMS: usize = 40;
const ART: &str = "https://cdn.akamai.steamstatic.com/steam/apps";

/// A price as the store shares it: whole minor units (cents) and Steam's own currency code.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorePrice {
    pub currency: String,
    pub initial: i64,
    pub current: i64,
    pub discount_percent: u8,
}

/// One game as a store list returns it, before it is matched with the library.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FeedItem {
    pub external_id: String,
    pub title: String,
    pub price: Option<StorePrice>,
    pub coming_soon: bool,
    /// Steam's own header picture when the list gives one (newer games keep it in a hashed folder).
    pub header: Option<String>,
}

/// Only Steam's picture hosts are kept; the app asks for these through its own image gate.
fn steam_picture(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    (parsed.scheme() == "https"
        && parsed.port().is_none()
        && matches!(
            parsed.host_str(),
            Some(
                "cdn.akamai.steamstatic.com"
                    | "shared.akamai.steamstatic.com"
                    | "shared.cloudflare.steamstatic.com"
            )
        ))
    .then(|| {
        // The cache-busting query is dropped: the page asks for the plain picture.
        let mut plain = parsed.clone();
        plain.set_query(None);
        plain.set_fragment(None);
        plain.to_string()
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Browse {
    Popular,
    New,
    Soon,
    Sale,
}

impl Browse {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "popular" => Self::Popular,
            "new" => Self::New,
            "soon" => Self::Soon,
            "sale" => Self::Sale,
            _ => return None,
        })
    }
    fn key(self) -> &'static str {
        match self {
            Self::Popular => "top_sellers",
            Self::New => "new_releases",
            Self::Soon => "coming_soon",
            Self::Sale => "specials",
        }
    }
}

/// The pictures Steam's public store lists for a game: the portrait (its library capsule), the
/// header and the wide background. Each is the address on Steam's own picture host, without the
/// cache-busting query, so the app's checked image fetch accepts it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Assets {
    pub portrait: Option<String>,
    pub header: Option<String>,
    pub hero: Option<String>,
}

const PICTURES: &str = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps";

/// A picture file name as Steam writes it: an optional 40-letter hash folder, then a plain name.
fn picture_file(value: &serde_json::Value, allowed: &[&str]) -> Option<String> {
    let text = value.as_str()?;
    let (folder, name) = match text.split_once('/') {
        Some((folder, name)) => (Some(folder), name),
        None => (None, text),
    };
    let folder_ok =
        folder.is_none_or(|f| f.len() == 40 && f.bytes().all(|b| b.is_ascii_hexdigit()));
    let name_ok = allowed.contains(&name);
    (folder_ok && name_ok && !name.contains('/')).then(|| text.to_owned())
}

/// Steam's browse service: `response.store_items[].assets`.
pub fn parse_assets(value: &serde_json::Value) -> HashMap<String, Assets> {
    let mut out = HashMap::new();
    let Some(items) = value
        .get("response")
        .and_then(|r| r.get("store_items"))
        .and_then(|i| i.as_array())
    else {
        return out;
    };
    for item in items {
        let Some(id) = item.get("appid").and_then(id_of) else {
            continue;
        };
        let Some(assets) = item.get("assets") else {
            continue;
        };
        let url = |file: String| format!("{PICTURES}/{id}/{file}");
        let pick = |names: &[&str], allowed: &[&str]| {
            names
                .iter()
                .find_map(|name| assets.get(*name).and_then(|v| picture_file(v, allowed)))
                .map(url)
        };
        out.insert(
            id.clone(),
            Assets {
                portrait: pick(
                    &["library_capsule_2x", "library_capsule"],
                    &[
                        "library_capsule_2x.jpg",
                        "library_capsule.jpg",
                        "library_600x900_2x.jpg",
                        "library_600x900.jpg",
                    ],
                ),
                header: pick(&["header"], &["header.jpg"]),
                hero: pick(
                    &["library_hero_2x", "library_hero"],
                    &["library_hero_2x.jpg", "library_hero.jpg"],
                ),
            },
        );
    }
    out
}

#[async_trait]
pub trait StoreFeed: Send + Sync {
    /// The pictures of up to fifty games.
    async fn assets(&self, ids: &[String]) -> Result<HashMap<String, Assets>, String>;
    async fn browse(&self, list: Browse) -> Result<Vec<FeedItem>, String>;
    async fn search(&self, term: &str) -> Result<Vec<FeedItem>, String>;
    async fn prices(&self, ids: &[String]) -> Result<HashMap<String, StorePrice>, String>;
}

pub struct HttpStoreFeed {
    http: ProviderHttp,
    /// The country of the PC's Windows region: the `cc` of every store address, so lists, search
    /// and wishlist prices come in one currency. `None` when it cannot be read.
    country: Option<String>,
}

impl HttpStoreFeed {
    pub fn new() -> Result<Self, String> {
        Self::with_country(crate::infrastructure::region::user_country())
    }

    pub fn with_country(country: Option<String>) -> Result<Self, String> {
        Ok(Self {
            http: ProviderHttp::new().map_err(|_| "Steam requests are unavailable.")?,
            country,
        })
    }
}

#[async_trait]
impl StoreFeed for HttpStoreFeed {
    async fn assets(&self, ids: &[String]) -> Result<HashMap<String, Assets>, String> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let input = serde_json::json!({
            "ids": ids.iter().filter(|id| valid_id(id)).filter_map(|id| id.parse::<u64>().ok()).map(|appid| serde_json::json!({"appid": appid})).collect::<Vec<_>>(),
            "context": {"language": "english", "country_code": assets_country(self.country.as_deref())},
            "data_request": {"include_assets": true},
        });
        let mut url =
            reqwest::Url::parse("https://api.steampowered.com/IStoreBrowseService/GetItems/v1")
                .map_err(|_| "The store could not be reached.")?;
        url.query_pairs_mut()
            .append_pair("input_json", &input.to_string());
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "The store could not be reached.")?;
        Ok(parse_assets(&value))
    }
    async fn browse(&self, list: Browse) -> Result<Vec<FeedItem>, String> {
        let url = featured_url(self.country.as_deref());
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "The store could not be reached.")?;
        Ok(parse_featured(&value, list.key()))
    }
    async fn search(&self, term: &str) -> Result<Vec<FeedItem>, String> {
        let url =
            search_url(term, self.country.as_deref()).ok_or("The store could not be reached.")?;
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "The store could not be reached.")?;
        Ok(parse_search(&value))
    }
    async fn prices(&self, ids: &[String]) -> Result<HashMap<String, StorePrice>, String> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let url = prices_url(ids, self.country.as_deref());
        let value: serde_json::Value = self
            .http
            .json(self.http.client.get(url))
            .await
            .map_err(|_| "The store could not be reached.")?;
        Ok(parse_prices(&value))
    }
}

/// Steam's store search address. It answers an empty list for every term unless a country is
/// given (`cc`): the person's, and when that cannot be read, US (prices in the answer name their own
/// currency). Nothing else about the person is sent.
pub fn search_url(term: &str, country: Option<&str>) -> Option<reqwest::Url> {
    let mut url = reqwest::Url::parse("https://store.steampowered.com/api/storesearch/").ok()?;
    url.query_pairs_mut()
        .append_pair("term", term)
        .append_pair("l", "english")
        .append_pair("cc", country.unwrap_or("US"));
    Some(url)
}

/// The lists' address: the person's country as `cc`, or none, so Steam decides by the connection.
pub fn featured_url(country: Option<&str>) -> String {
    let mut url = "https://store.steampowered.com/api/featuredcategories?l=english".to_owned();
    if let Some(country) = country {
        url.push_str("&cc=");
        url.push_str(country);
    }
    url
}

/// The wishlist prices' address: the same country, or none.
pub fn prices_url(ids: &[String], country: Option<&str>) -> String {
    let mut url = format!(
        "https://store.steampowered.com/api/appdetails?filters=price_overview&appids={}",
        ids.join(",")
    );
    if let Some(country) = country {
        url.push_str("&cc=");
        url.push_str(country);
    }
    url
}

/// The country of the pictures request, which wants one: the person's, else US.
pub fn assets_country(country: Option<&str>) -> &str {
    country.unwrap_or("US")
}

fn valid_id(id: &str) -> bool {
    (1..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

fn clean_title(raw: &str) -> Option<String> {
    let title: String = raw.trim().chars().take(200).collect();
    (!title.is_empty()).then_some(title)
}

fn id_of(value: &serde_json::Value) -> Option<String> {
    let id = match value {
        serde_json::Value::Number(n) => n.as_u64()?.to_string(),
        serde_json::Value::String(s) => s.clone(),
        _ => return None,
    };
    valid_id(&id).then_some(id)
}

fn money(value: Option<&serde_json::Value>) -> Option<i64> {
    let v = value?;
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        .filter(|n| (0..=100_000_000).contains(n))
}

/// Steam's "featured categories" page: `specials`, `top_sellers`, `new_releases`, `coming_soon`.
pub fn parse_featured(value: &serde_json::Value, key: &str) -> Vec<FeedItem> {
    let Some(items) = value
        .get(key)
        .and_then(|c| c.get("items"))
        .and_then(|i| i.as_array())
    else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    items
        .iter()
        .filter_map(|item| {
            // type 0 is a game; bundles and packages have no store page of their own here.
            if item.get("type").and_then(|t| t.as_i64()).unwrap_or(0) != 0 {
                return None;
            }
            let external_id = id_of(item.get("id")?)?;
            let title = clean_title(item.get("name")?.as_str()?)?;
            if !seen.insert(external_id.clone()) {
                return None;
            }
            let current = money(item.get("final_price"));
            let initial = money(item.get("original_price")).or(current);
            let price = match (current, initial) {
                (Some(current), Some(initial)) => Some(StorePrice {
                    currency: item
                        .get("currency")
                        .and_then(|c| c.as_str())
                        .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
                        .unwrap_or("USD")
                        .to_owned(),
                    initial: initial.max(current),
                    current,
                    discount_percent: item
                        .get("discount_percent")
                        .and_then(|d| d.as_u64())
                        .filter(|d| *d <= 100)
                        .unwrap_or(0) as u8,
                }),
                _ => None,
            };
            Some(FeedItem {
                external_id,
                title,
                price,
                coming_soon: key == "coming_soon",
                header: item
                    .get("header_image")
                    .and_then(|h| h.as_str())
                    .and_then(steam_picture),
            })
        })
        .take(MAX_ITEMS)
        .collect()
}

/// Steam's store search.
pub fn parse_search(value: &serde_json::Value) -> Vec<FeedItem> {
    let Some(items) = value.get("items").and_then(|i| i.as_array()) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            if item.get("type").and_then(|t| t.as_str()).unwrap_or("app") != "app" {
                return None;
            }
            let external_id = id_of(item.get("id")?)?;
            let title = clean_title(item.get("name")?.as_str()?)?;
            let price = item.get("price").and_then(|p| {
                let current = money(p.get("final"))?;
                let initial = money(p.get("initial")).unwrap_or(current).max(current);
                Some(StorePrice {
                    currency: p
                        .get("currency")
                        .and_then(|c| c.as_str())
                        .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
                        .unwrap_or("USD")
                        .to_owned(),
                    initial,
                    current,
                    discount_percent: if initial > 0 && current < initial {
                        (((initial - current) * 100 + initial / 2) / initial) as u8
                    } else {
                        0
                    },
                })
            });
            Some(FeedItem {
                external_id,
                title,
                price,
                coming_soon: false,
                header: item
                    .get("tiny_image")
                    .and_then(|h| h.as_str())
                    .and_then(steam_picture),
            })
        })
        .take(MAX_ITEMS)
        .collect()
}

/// `appdetails?filters=price_overview`: a game with a price answers `price_overview`; a free or
/// unreleased one answers an empty list, which is no price (never a made-up one).
pub fn parse_prices(value: &serde_json::Value) -> HashMap<String, StorePrice> {
    let mut out = HashMap::new();
    let Some(map) = value.as_object() else {
        return out;
    };
    for (id, entry) in map {
        if !valid_id(id) || entry.get("success").and_then(|s| s.as_bool()) != Some(true) {
            continue;
        }
        let Some(overview) = entry.get("data").and_then(|d| d.get("price_overview")) else {
            continue;
        };
        let (Some(current), Some(initial)) =
            (money(overview.get("final")), money(overview.get("initial")))
        else {
            continue;
        };
        out.insert(
            id.clone(),
            StorePrice {
                currency: overview
                    .get("currency")
                    .and_then(|c| c.as_str())
                    .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
                    .unwrap_or("USD")
                    .to_owned(),
                initial: initial.max(current),
                current,
                discount_percent: overview
                    .get("discount_percent")
                    .and_then(|d| d.as_u64())
                    .filter(|d| *d <= 100)
                    .unwrap_or(0) as u8,
            },
        );
    }
    out
}

/// What the page shows for one store game.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreItem {
    pub store_id: String,
    pub external_id: String,
    pub title: String,
    pub price: Option<StorePrice>,
    pub coming_soon: bool,
    /// The id of the library game when it is already in the library.
    pub library_game_id: Option<String>,
    pub wishlist_id: Option<String>,
    /// Allowed image addresses the page asks the backend for (the app never shows a remote image).
    /// The portrait cover Steam has, if it has one.
    pub cover_url: Option<String>,
    pub header_url: String,
    pub hero_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorePage {
    pub items: Vec<StoreItem>,
    /// Steam could not be reached: the list is the last one seen (or empty).
    pub offline: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WishlistEntry {
    /// "store" (added from the Store) or "wanted" (a library game marked Wanted).
    pub kind: String,
    pub id: String,
    pub store_id: Option<String>,
    pub external_id: Option<String>,
    pub game_id: Option<String>,
    pub title: String,
    pub added_at: i64,
    pub price: Option<StorePrice>,
    pub cover_url: Option<String>,
    pub header_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WishlistNotice {
    pub moved_to_backlog: i64,
    pub kept_on_wishlist: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WishlistPage {
    pub entries: Vec<WishlistEntry>,
    pub offline: bool,
    pub notice: Option<WishlistNotice>,
}

pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;
type ListCache = Arc<Mutex<HashMap<Browse, (i64, Vec<FeedItem>)>>>;
type PriceCache = Arc<Mutex<HashMap<String, (i64, Option<StorePrice>)>>>;
type AssetCache = Arc<Mutex<HashMap<String, (i64, Assets)>>>;

#[derive(Clone)]
pub struct StoreService {
    pool: SqlitePool,
    feed: Arc<dyn StoreFeed>,
    clock: Clock,
    lists: ListCache,
    prices: PriceCache,
    assets: AssetCache,
}

impl StoreService {
    pub fn new(pool: SqlitePool, feed: Arc<dyn StoreFeed>, clock: Clock) -> Self {
        Self {
            pool,
            feed,
            clock,
            lists: Arc::new(Mutex::new(HashMap::new())),
            prices: Arc::new(Mutex::new(HashMap::new())),
            assets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Steam app id to library game id, for every Steam game the library already has.
    async fn library_steam(&self) -> Result<HashMap<String, String>, String> {
        let rows = sqlx::query(
            "SELECT gs.external_id, gs.game_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE si.source_type_id='steam'",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The library could not be read.")?;
        Ok(rows
            .iter()
            .filter_map(|row| {
                Some((
                    row.try_get::<String, _>(0).ok()?,
                    row.try_get::<String, _>(1).ok()?,
                ))
            })
            .collect())
    }

    async fn wishlist_ids(&self) -> Result<HashMap<String, String>, String> {
        let rows =
            sqlx::query("SELECT external_id, id FROM wishlist_entries WHERE store_id='steam'")
                .fetch_all(&self.pool)
                .await
                .map_err(|_| "The wishlist could not be read.")?;
        Ok(rows
            .iter()
            .filter_map(|row| {
                Some((
                    row.try_get::<String, _>(0).ok()?,
                    row.try_get::<String, _>(1).ok()?,
                ))
            })
            .collect())
    }

    /// The pictures of these games: what Steam's browse service says, kept six hours. A game it
    /// has no pictures for is remembered as having none, and nothing is asked for while a game runs.
    pub async fn assets_for(&self, ids: &[String], network: bool) -> HashMap<String, Assets> {
        let now = (self.clock)();
        let mut out = HashMap::new();
        let mut missing = Vec::new();
        {
            let cache = self.assets.lock().await;
            for id in ids {
                match cache.get(id) {
                    Some((at, assets)) if now >= *at && now - *at < ASSET_TTL_MS => {
                        out.insert(id.clone(), assets.clone());
                    }
                    Some((_, assets)) if !network => {
                        out.insert(id.clone(), assets.clone());
                    }
                    _ => missing.push(id.clone()),
                }
            }
        }
        if network {
            for chunk in missing.chunks(50) {
                if let Ok(found) = self.feed.assets(chunk).await {
                    let mut cache = self.assets.lock().await;
                    for id in chunk {
                        let assets = found.get(id).cloned().unwrap_or_default();
                        cache.insert(id.clone(), (now, assets.clone()));
                        out.insert(id.clone(), assets);
                    }
                }
            }
        }
        out
    }

    async fn annotate(
        &self,
        items: Vec<FeedItem>,
        network: bool,
    ) -> Result<Vec<StoreItem>, String> {
        let library = self.library_steam().await?;
        let wishlist = self.wishlist_ids().await?;
        let ids: Vec<String> = items.iter().map(|item| item.external_id.clone()).collect();
        let assets = self.assets_for(&ids, network).await;
        Ok(items
            .into_iter()
            .map(|item| {
                let own = assets.get(&item.external_id).cloned().unwrap_or_default();
                StoreItem {
                    store_id: "steam".into(),
                    library_game_id: library.get(&item.external_id).cloned(),
                    wishlist_id: wishlist.get(&item.external_id).cloned(),
                    cover_url: own.portrait,
                    header_url: own
                        .header
                        .or(item.header.clone())
                        .unwrap_or_else(|| format!("{ART}/{}/header.jpg", item.external_id)),
                    hero_url: own
                        .hero
                        .unwrap_or_else(|| format!("{ART}/{}/library_hero.jpg", item.external_id)),
                    external_id: item.external_id,
                    title: item.title,
                    price: item.price,
                    coming_soon: item.coming_soon,
                }
            })
            .collect())
    }

    /// One of the four lists. With `network` false (a game is running) only the last answer is used.
    pub async fn browse(&self, list: Browse, network: bool) -> Result<StorePage, String> {
        let now = (self.clock)();
        let cached = self.lists.lock().await.get(&list).cloned();
        let fresh = cached
            .as_ref()
            .is_some_and(|(at, _)| now >= *at && now - *at < FEED_TTL_MS);
        let (items, offline) = if fresh || !network {
            (
                cached.map(|(_, items)| items).unwrap_or_default(),
                !fresh && network,
            )
        } else {
            match self.feed.browse(list).await {
                Ok(items) => {
                    self.lists.lock().await.insert(list, (now, items.clone()));
                    (items, false)
                }
                Err(_) => (cached.map(|(_, items)| items).unwrap_or_default(), true),
            }
        };
        Ok(StorePage {
            items: self.annotate(items, network).await?,
            offline,
        })
    }

    pub async fn search(&self, term: &str, network: bool) -> Result<StorePage, String> {
        let term = term.trim();
        if term.chars().count() < 2
            || term.chars().count() > 80
            || term.chars().any(char::is_control)
        {
            return Ok(StorePage {
                items: Vec::new(),
                offline: false,
            });
        }
        if !network {
            return Ok(StorePage {
                items: Vec::new(),
                offline: true,
            });
        }
        let (items, offline) = match self.feed.search(term).await {
            Ok(items) => (items, false),
            Err(_) => (Vec::new(), true),
        };
        Ok(StorePage {
            items: self.annotate(items, network).await?,
            offline,
        })
    }

    pub async fn add(&self, external_id: &str, title: &str) -> Result<String, String> {
        if !valid_id(external_id) {
            return Err("That game can't be added.".into());
        }
        let title = clean_title(title).ok_or("That game can't be added.")?;
        if let Some(existing) = self.wishlist_ids().await?.get(external_id) {
            return Ok(existing.clone());
        }
        let id = format!("wl-{}", uuid::Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO wishlist_entries(id,store_id,external_id,title,added_at) VALUES(?,?,?,?,?)",
        )
        .bind(&id)
        .bind("steam")
        .bind(external_id)
        .bind(&title)
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "The wishlist could not be saved.")?;
        crate::events::notify("wishlist");
        Ok(id)
    }

    pub async fn remove(&self, id: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM wishlist_entries WHERE id=?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|_| "The wishlist could not be saved.")?;
        crate::events::notify("wishlist");
        Ok(())
    }

    /// Entries whose game has reached the library leave the list: the library has it now.
    async fn reconcile(&self) -> Result<(), String> {
        let done = sqlx::query(
            "DELETE FROM wishlist_entries WHERE store_id='steam' AND external_id IN \
             (SELECT gs.external_id FROM game_sources gs \
              JOIN source_instances si ON si.id=gs.source_instance_id \
              WHERE si.source_type_id='steam' AND gs.ownership_status='owned')",
        )
        .execute(&self.pool)
        .await
        .map_err(|_| "The wishlist could not be read.")?;
        if done.rows_affected() > 0 {
            crate::events::notify("wishlist");
        }
        Ok(())
    }

    async fn price_map(
        &self,
        ids: Vec<String>,
        network: bool,
    ) -> (HashMap<String, Option<StorePrice>>, bool) {
        let now = (self.clock)();
        let mut out = HashMap::new();
        let mut missing = Vec::new();
        {
            let cache = self.prices.lock().await;
            for id in ids {
                match cache.get(&id) {
                    Some((at, price)) if now >= *at && now - *at < PRICE_TTL_MS => {
                        out.insert(id, price.clone());
                    }
                    Some((_, price)) if !network => {
                        out.insert(id, price.clone());
                    }
                    _ => missing.push(id),
                }
            }
        }
        if missing.is_empty() || !network {
            return (out, false);
        }
        let mut offline = false;
        // Steam answers prices for many games at once; keep each request modest.
        for chunk in missing.chunks(50) {
            match self.feed.prices(chunk).await {
                Ok(found) => {
                    let mut cache = self.prices.lock().await;
                    for id in chunk {
                        let price = found.get(id).cloned();
                        cache.insert(id.clone(), (now, price.clone()));
                        out.insert(id.clone(), price);
                    }
                }
                Err(_) => offline = true,
            }
        }
        (out, offline)
    }

    pub async fn wishlist(&self, network: bool) -> Result<WishlistPage, String> {
        self.reconcile().await?;
        let rows = sqlx::query(
            "SELECT id, external_id, title, added_at FROM wishlist_entries ORDER BY added_at DESC, id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The wishlist could not be read.")?;
        let ids: Vec<String> = rows
            .iter()
            .filter_map(|row| row.try_get::<String, _>(1).ok())
            .collect();
        let assets = self.assets_for(&ids, network).await;
        let (prices, offline) = self.price_map(ids, network).await;
        let mut entries: Vec<WishlistEntry> = rows
            .iter()
            .filter_map(|row| {
                let external_id: String = row.try_get(1).ok()?;
                Some(WishlistEntry {
                    kind: "store".into(),
                    id: row.try_get(0).ok()?,
                    store_id: Some("steam".into()),
                    price: prices.get(&external_id).cloned().flatten(),
                    cover_url: assets
                        .get(&external_id)
                        .and_then(|own| own.portrait.clone()),
                    header_url: Some(
                        assets
                            .get(&external_id)
                            .and_then(|own| own.header.clone())
                            .unwrap_or_else(|| format!("{ART}/{external_id}/header.jpg")),
                    ),
                    external_id: Some(external_id),
                    game_id: None,
                    title: row.try_get(2).ok()?,
                    added_at: row.try_get(3).ok()?,
                })
            })
            .collect();
        // Library games still marked Wanted (D52) are on the list too.
        let wanted = sqlx::query(
            "SELECT g.id, g.title, c.updated_at FROM collection_entries c \
             JOIN games g ON g.id=c.game_id WHERE c.status='wanted' AND c.hidden=0 \
             ORDER BY c.updated_at DESC, g.id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The wishlist could not be read.")?;
        for row in &wanted {
            let (Ok(game_id), Ok(title), Ok(at)) = (
                row.try_get::<String, _>(0),
                row.try_get::<String, _>(1),
                row.try_get::<i64, _>(2),
            ) else {
                continue;
            };
            entries.push(WishlistEntry {
                kind: "wanted".into(),
                id: format!("game-{game_id}"),
                store_id: None,
                external_id: None,
                game_id: Some(game_id),
                title,
                added_at: at,
                price: None,
                cover_url: None,
                header_url: None,
            });
        }
        let meta = sqlx::query(
            "SELECT notice_seen, moved_to_backlog, kept_on_wishlist FROM wishlist_meta WHERE singleton=1",
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The wishlist could not be read.")?;
        let notice = meta.and_then(|row| {
            let seen: i64 = row.try_get(0).ok()?;
            (seen == 0).then(|| WishlistNotice {
                moved_to_backlog: row.try_get(1).unwrap_or(0),
                kept_on_wishlist: row.try_get(2).unwrap_or(0),
            })
        });
        Ok(WishlistPage {
            entries,
            offline,
            notice,
        })
    }

    pub async fn notice_seen(&self) -> Result<(), String> {
        sqlx::query("UPDATE wishlist_meta SET notice_seen=1 WHERE singleton=1")
            .execute(&self.pool)
            .await
            .map_err(|_| "The wishlist could not be saved.")?;
        Ok(())
    }

    /// How many entries the sidebar counts: the added games plus the Wanted library games.
    pub async fn count(&self) -> Result<i64, String> {
        let added: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM wishlist_entries")
            .fetch_one(&self.pool)
            .await
            .map_err(|_| "The wishlist could not be read.")?;
        let wanted: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM collection_entries WHERE status='wanted' AND hidden=0",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "The wishlist could not be read.")?;
        Ok(added + wanted)
    }
}

/// The address "View in store" opens, built here: a Steam game's own page, otherwise the store's
/// own search for the title. Only Steam, Epic and GOG addresses are ever produced.
pub fn store_address(
    store: &str,
    external_id: Option<&str>,
    title: &str,
) -> Result<reqwest::Url, String> {
    let invalid = || "That store page can't be opened.".to_owned();
    let title = clean_title(title).ok_or_else(invalid)?;
    match store {
        "steam" => match external_id {
            Some(id) if valid_id(id) => {
                reqwest::Url::parse(&format!("https://store.steampowered.com/app/{id}/"))
                    .map_err(|_| invalid())
            }
            _ => {
                let mut url = reqwest::Url::parse("https://store.steampowered.com/search/")
                    .map_err(|_| invalid())?;
                url.query_pairs_mut().append_pair("term", &title);
                Ok(url)
            }
        },
        "epic" => {
            let mut url = reqwest::Url::parse("https://store.epicgames.com/en-US/browse")
                .map_err(|_| invalid())?;
            url.query_pairs_mut()
                .append_pair("q", &title)
                .append_pair("sortBy", "relevancy")
                .append_pair("sortDir", "DESC");
            Ok(url)
        }
        "gog" => {
            let mut url =
                reqwest::Url::parse("https://www.gog.com/en/games").map_err(|_| invalid())?;
            url.query_pairs_mut().append_pair("query", &title);
            Ok(url)
        }
        _ => Err(invalid()),
    }
}
