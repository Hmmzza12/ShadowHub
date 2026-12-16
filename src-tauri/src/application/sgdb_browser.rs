//! Browsing SteamGridDB for the artwork picker (Round 3C), only with the person's own key from the Windows
//! credential store; without one nothing is asked. The key is never logged or shown. Every image address
//! is checked against SteamGridDB's own hosts (and Steam's, for artist avatars) before it is offered.
use serde::{Deserialize, Serialize};

use crate::{
    domain::ProviderError,
    persistence::metadata_snapshot::validate_artwork_url,
    providers::{http::ProviderHttp, settings::ProviderSettings},
};

const BASE: &str = "https://www.steamgriddb.com/api/v2/";
/// Results per page the picker asks for.
pub const PAGE_SIZE: u32 = 24;

/// What a picker kind is on SteamGridDB: its endpoint, the sizes it has, the styles the API filters by, and the
/// size at or above which a picture counts as "HD" for that kind.
pub struct KindSpec {
    pub endpoint: &'static str,
    pub dimensions: &'static [&'static str],
    pub styles: &'static [&'static str],
    pub recommended: (u32, u32),
    pub mimes: &'static [&'static str],
}

pub fn kind_spec(kind: &str) -> Option<KindSpec> {
    const GRID_STYLES: &[&str] = &["alternate", "blurred", "white_logo", "material", "no_logo"];
    const GRID_MIMES: &[&str] = &["image/png", "image/jpeg", "image/webp"];
    Some(match kind {
        "cover" => KindSpec {
            endpoint: "grids",
            dimensions: &["600x900", "342x482", "660x930"],
            styles: GRID_STYLES,
            recommended: (600, 900),
            mimes: GRID_MIMES,
        },
        "wide" => KindSpec {
            endpoint: "grids",
            dimensions: &["920x430", "460x215"],
            styles: GRID_STYLES,
            recommended: (920, 430),
            mimes: GRID_MIMES,
        },
        "square" => KindSpec {
            endpoint: "grids",
            dimensions: &["1024x1024", "512x512"],
            styles: GRID_STYLES,
            recommended: (1024, 1024),
            mimes: GRID_MIMES,
        },
        "hero" => KindSpec {
            endpoint: "heroes",
            dimensions: &["1920x620", "3840x1240", "1600x650"],
            styles: &["alternate", "blurred", "material"],
            recommended: (1920, 620),
            mimes: GRID_MIMES,
        },
        "logo" => KindSpec {
            endpoint: "logos",
            dimensions: &[],
            styles: &["official", "white", "black", "custom"],
            recommended: (800, 300),
            mimes: &["image/png", "image/webp"],
        },
        "icon" => KindSpec {
            endpoint: "icons",
            dimensions: &[],
            styles: &["official", "custom"],
            recommended: (256, 256),
            mimes: &["image/png", "image/vnd.microsoft.icon"],
        },
        _ => return None,
    })
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SgdbGame {
    pub id: u64,
    pub name: String,
    /// The release year, when SteamGridDB knows it.
    #[serde(default)]
    pub year: Option<i32>,
}

/// One community picture, as the picker shows it.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SgdbImage {
    pub id: u64,
    pub url: String,
    pub thumb: String,
    pub width: u32,
    pub height: u32,
    pub mime: String,
    pub style: Option<String>,
    pub animated: bool,
    pub score: i64,
    pub upvotes: i64,
    /// At or above the kind's recommended size.
    pub hd: bool,
    pub nsfw: bool,
    pub humor: bool,
    pub epilepsy: bool,
    pub artist: Option<String>,
    pub artist_id: Option<String>,
    pub avatar: Option<String>,
}

/// The picker's filters for one page of results.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SgdbFilters {
    /// "static", "animated" or "all".
    pub animation: String,
    pub style: Option<String>,
    pub dimension: Option<String>,
    /// "liked" (SteamGridDB's own order, by score) or "newest".
    pub sort: String,
    pub page: u32,
    /// Shown only when the person turned them on in Settings (passed through by the caller).
    #[serde(default)]
    pub show_nsfw: bool,
    #[serde(default)]
    pub show_humor: bool,
    #[serde(default)]
    pub show_epilepsy: bool,
}

#[derive(Deserialize)]
struct Envelope<T> {
    success: bool,
    data: Option<T>,
}
#[derive(Deserialize)]
struct RawGame {
    id: u64,
    name: String,
    #[serde(default)]
    release_date: Option<i64>,
}
#[derive(Deserialize)]
struct RawAuthor {
    name: Option<String>,
    steam64: Option<String>,
    avatar: Option<String>,
}
#[derive(Deserialize)]
struct RawImage {
    id: u64,
    url: String,
    thumb: Option<String>,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    mime: String,
    style: Option<String>,
    #[serde(default)]
    score: i64,
    #[serde(default)]
    upvotes: i64,
    #[serde(default)]
    nsfw: bool,
    #[serde(default)]
    humor: bool,
    #[serde(default)]
    epilepsy: bool,
    author: Option<RawAuthor>,
}

#[derive(Clone)]
pub struct SgdbBrowser {
    settings: ProviderSettings,
    http: std::sync::Arc<ProviderHttp>,
    /// The chooser's card art (one cover, one logo) per SteamGridDB game, asked once per run.
    game_art: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<u64, SgdbGameArt>>>,
    /// The chooser asks for card art three games at a time.
    gentle: std::sync::Arc<tokio::sync::Semaphore>,
}

/// A game's card in the chooser: its first cover and logo thumbnails on SteamGridDB, when it has them.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SgdbGameArt {
    pub cover: Option<String>,
    pub logo: Option<String>,
}

/// The picker's error codes: no key, a key SteamGridDB refused, a rate limit, or anything else.
fn code(error: ProviderError) -> String {
    match error {
        ProviderError::Safe {
            code: "credentials_missing",
        } => "sgdb_no_key",
        ProviderError::Safe {
            code: "credentials_rejected",
        } => "sgdb_bad_key",
        ProviderError::Safe {
            code: "rate_limited",
        } => "sgdb_rate_limited",
        ProviderError::Safe {
            code: "keychain_unavailable",
        } => "sgdb_keychain",
        ProviderError::Safe { code: "not_found" } => "sgdb_not_found",
        _ => "sgdb_unreachable",
    }
    .into()
}

impl SgdbBrowser {
    pub fn new(settings: ProviderSettings) -> Result<Self, String> {
        Ok(Self {
            settings,
            http: std::sync::Arc::new(
                ProviderHttp::new().map_err(|_| "sgdb_unreachable".to_owned())?,
            ),
            game_art: std::sync::Arc::default(),
            gentle: std::sync::Arc::new(tokio::sync::Semaphore::new(3)),
        })
    }

    /// Whether a key is saved (never the key itself). A key that is there but cannot be read is an error,
    /// not "no key".
    pub fn key_state(&self) -> Result<bool, String> {
        match self.settings.load("steamgriddb") {
            Ok(_) => Ok(true),
            Err(ProviderError::Safe {
                code: "credentials_missing",
            }) => Ok(false),
            Err(error) => Err(code(error)),
        }
    }

    /// Asks SteamGridDB whether a key works, without saving it: true when it answered, false when it refused
    /// the key; an error when it could not be asked (offline, rate limited).
    pub async fn check_key(&self, key: &str) -> Result<bool, String> {
        let mut url = reqwest::Url::parse(BASE).map_err(|_| "sgdb_unreachable".to_owned())?;
        url.path_segments_mut()
            .map_err(|_| "sgdb_unreachable".to_owned())?
            .pop_if_empty()
            .extend(["games", "steam", "440"]);
        match self
            .http
            .json::<Envelope<RawGame>>(self.http.client.get(url).bearer_auth(key))
            .await
        {
            Ok(_)
            | Err(ProviderError::Safe { code: "not_found" })
            | Err(ProviderError::Safe {
                code: "request_rejected",
            }) => Ok(true),
            Err(ProviderError::Safe {
                code: "credentials_rejected",
            }) => Ok(false),
            Err(error) => Err(code(error)),
        }
    }

    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        path: &[&str],
        query: &[(&str, String)],
    ) -> Result<T, String> {
        let mut url = reqwest::Url::parse(BASE).map_err(|_| "sgdb_unreachable".to_owned())?;
        url.path_segments_mut()
            .map_err(|_| "sgdb_unreachable".to_owned())?
            .pop_if_empty()
            .extend(path);
        url.query_pairs_mut()
            .extend_pairs(query.iter().map(|(k, v)| (*k, v.as_str())));
        let credential = self.settings.load("steamgriddb").map_err(code)?;
        let result: Envelope<T> = self
            .http
            .json(self.http.client.get(url).bearer_auth(credential.secret()))
            .await
            .map_err(code)?;
        match (result.success, result.data) {
            (true, Some(data)) => Ok(data),
            _ => Err("sgdb_unreachable".into()),
        }
    }

    /// The SteamGridDB game for a Steam app (none when SteamGridDB has no such game).
    pub async fn game_for_steam(&self, app_id: u32) -> Result<Option<SgdbGame>, String> {
        self.game_for_platform("steam", &app_id.to_string()).await
    }

    /// The SteamGridDB game for a store's own ID (`steam`, `egs` with Epic's app name, `gog`, `uplay`,
    /// `origin`, `bnet`); none when SteamGridDB knows no game by that ID.
    pub async fn game_for_platform(
        &self,
        platform: &str,
        id: &str,
    ) -> Result<Option<SgdbGame>, String> {
        let known = matches!(
            platform,
            "steam" | "egs" | "gog" | "uplay" | "origin" | "bnet"
        );
        let safe = !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'));
        if !known || !safe {
            return Ok(None);
        }
        match self.get::<RawGame>(&["games", platform, id], &[]).await {
            Ok(game) => Ok(Some(game_view(game))),
            Err(error) if error == "sgdb_not_found" => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// A SteamGridDB game by its own ID (the person's saved choice); none when it is gone.
    pub async fn game_by_id(&self, id: u64) -> Result<Option<SgdbGame>, String> {
        match self
            .get::<RawGame>(&["games", "id", &id.to_string()], &[])
            .await
        {
            Ok(game) => Ok(Some(game_view(game))),
            Err(error) if error == "sgdb_not_found" => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// A game's card art for the chooser: the first portrait cover and the first logo (thumbnails, static,
    /// without NSFW, humor or epilepsy-flagged images). Asked three games at a time and once per run.
    pub async fn game_art(&self, id: u64) -> Result<SgdbGameArt, String> {
        if let Some(known) = self
            .game_art
            .lock()
            .ok()
            .and_then(|art| art.get(&id).cloned())
        {
            return Ok(known);
        }
        let _turn = self
            .gentle
            .acquire()
            .await
            .map_err(|_| "sgdb_unreachable".to_owned())?;
        if let Some(known) = self
            .game_art
            .lock()
            .ok()
            .and_then(|art| art.get(&id).cloned())
        {
            return Ok(known);
        }
        let safe = |extra: &[(&'static str, &str)]| {
            let mut query: Vec<(&str, String)> = vec![
                ("types", "static".into()),
                ("nsfw", "false".into()),
                ("humor", "false".into()),
                ("epilepsy", "false".into()),
                ("limit", "1".into()),
            ];
            query.extend(extra.iter().map(|(k, v)| (*k, (*v).to_owned())));
            query
        };
        let first = |found: Result<Vec<RawImage>, String>| -> Result<Option<String>, String> {
            match found {
                Ok(images) => Ok(images.into_iter().find_map(|image| {
                    image
                        .thumb
                        .filter(|thumb| validate_artwork_url(thumb).is_ok())
                        .or_else(|| {
                            validate_artwork_url(&image.url)
                                .is_ok()
                                .then_some(image.url)
                        })
                })),
                Err(error) if error == "sgdb_not_found" => Ok(None),
                Err(error) => Err(error),
            }
        };
        let id_text = id.to_string();
        let cover = first(
            self.get(
                &["grids", "game", &id_text],
                &safe(&[("dimensions", "600x900,342x482,660x930")]),
            )
            .await,
        )?;
        let logo = first(self.get(&["logos", "game", &id_text], &safe(&[])).await)?;
        let art = SgdbGameArt { cover, logo };
        if let Ok(mut known) = self.game_art.lock() {
            if known.len() > 500 {
                known.clear();
            }
            known.insert(id, art.clone());
        }
        Ok(art)
    }

    /// Games whose name matches, for the game chooser.
    pub async fn search(&self, term: &str) -> Result<Vec<SgdbGame>, String> {
        let term = term.trim();
        if term.is_empty() || term.chars().count() > 200 || term.chars().any(char::is_control) {
            return Err("sgdb_bad_search".into());
        }
        let games: Vec<RawGame> = self.get(&["search", "autocomplete", term], &[]).await?;
        Ok(games.into_iter().take(20).map(game_view).collect())
    }

    /// One page of pictures of a game for a kind, filtered as asked.
    pub async fn images(
        &self,
        game_id: u64,
        kind: &str,
        filters: &SgdbFilters,
    ) -> Result<Vec<SgdbImage>, String> {
        let spec = kind_spec(kind).ok_or("sgdb_bad_kind")?;
        let query = image_query(&spec, filters)?;
        let raw: Vec<RawImage> = self
            .get(&[spec.endpoint, "game", &game_id.to_string()], &query)
            .await?;
        let mut images = shape(raw, kind, &spec, filters);
        if filters.sort == "newest" {
            // SteamGridDB orders by score; newer uploads have higher IDs.
            images.sort_by_key(|image| std::cmp::Reverse(image.id));
        }
        Ok(images)
    }
}

fn game_view(game: RawGame) -> SgdbGame {
    use chrono_free::year_of;
    SgdbGame {
        id: game.id,
        name: game.name.chars().take(200).collect(),
        year: game.release_date.and_then(year_of),
    }
}

/// The query for one page: sizes, style, static or animated, and the content flags (hidden by default).
pub fn image_query(
    spec: &KindSpec,
    filters: &SgdbFilters,
) -> Result<Vec<(&'static str, String)>, String> {
    let mut query = vec![
        ("page", filters.page.min(500).to_string()),
        ("limit", PAGE_SIZE.to_string()),
        (
            "nsfw",
            if filters.show_nsfw { "any" } else { "false" }.to_owned(),
        ),
        (
            "humor",
            if filters.show_humor { "any" } else { "false" }.to_owned(),
        ),
        (
            "epilepsy",
            if filters.show_epilepsy {
                "any"
            } else {
                "false"
            }
            .to_owned(),
        ),
    ];
    match filters.animation.as_str() {
        "static" => query.push(("types", "static".into())),
        "animated" => query.push(("types", "animated".into())),
        "all" | "" => query.push(("types", "static,animated".into())),
        _ => return Err("sgdb_bad_filter".into()),
    }
    if let Some(style) = filters.style.as_deref().filter(|s| !s.is_empty()) {
        if !spec.styles.contains(&style) {
            return Err("sgdb_bad_filter".into());
        }
        query.push(("styles", style.to_owned()));
    }
    let dimension = filters.dimension.as_deref().filter(|s| !s.is_empty());
    if let Some(dimension) = dimension {
        if !spec.dimensions.contains(&dimension) {
            return Err("sgdb_bad_filter".into());
        }
        query.push(("dimensions", dimension.to_owned()));
    } else if !spec.dimensions.is_empty() {
        query.push(("dimensions", spec.dimensions.join(",")));
    }
    if filters.animation == "static" {
        query.push(("mimes", spec.mimes.join(",")));
    }
    Ok(query)
}

/// Whether a picture's shape suits the kind (a wide picture never shows among covers). Pictures of
/// unknown size (icons) and logos, which come in every shape, always do.
fn fits(kind: &str, width: u32, height: u32) -> bool {
    if width == 0 || height == 0 {
        return true;
    }
    let ratio = f64::from(width) / f64::from(height);
    match kind {
        "cover" => ratio < 0.85,
        "wide" | "hero" => ratio > 1.6,
        "square" => (0.9..=1.1).contains(&ratio),
        _ => true,
    }
}

/// Only pictures on SteamGridDB's hosts, without the flags the person hides; each with its badges.
fn shape(raw: Vec<RawImage>, kind: &str, spec: &KindSpec, filters: &SgdbFilters) -> Vec<SgdbImage> {
    raw.into_iter()
        .filter(|image| validate_artwork_url(&image.url).is_ok())
        .filter(|image| fits(kind, image.width, image.height))
        .filter(|image| {
            (filters.show_nsfw || !image.nsfw)
                && (filters.show_humor || !image.humor)
                && (filters.show_epilepsy || !image.epilepsy)
        })
        .map(|image| {
            let thumb = image
                .thumb
                .filter(|thumb| validate_artwork_url(thumb).is_ok())
                .unwrap_or_else(|| image.url.clone());
            let animated = is_animated(&image.mime, &image.url);
            let author = image.author;
            SgdbImage {
                id: image.id,
                hd: image.width >= spec.recommended.0 && image.height >= spec.recommended.1,
                width: image.width,
                height: image.height,
                mime: image.mime.chars().take(64).collect(),
                style: image.style.map(|s| s.chars().take(32).collect()),
                animated,
                score: image.score,
                upvotes: image.upvotes,
                nsfw: image.nsfw,
                humor: image.humor,
                epilepsy: image.epilepsy,
                artist: author
                    .as_ref()
                    .and_then(|a| a.name.clone())
                    .map(|name| name.chars().take(64).collect()),
                artist_id: author
                    .as_ref()
                    .and_then(|a| a.steam64.clone())
                    .filter(|id| id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit())),
                avatar: author
                    .and_then(|a| a.avatar)
                    .filter(|avatar| validate_artwork_url(avatar).is_ok()),
                url: image.url,
                thumb,
            }
        })
        .collect()
}

/// A moving picture: WebM, or an animated WebP/PNG/GIF as SteamGridDB marks them.
pub fn is_animated(mime: &str, url: &str) -> bool {
    mime == "video/webm" || mime == "image/gif" || url.ends_with(".webm") || url.ends_with(".gif")
}

/// Years without a date library: the release date is seconds since 1970.
mod chrono_free {
    pub fn year_of(seconds: i64) -> Option<i32> {
        if seconds <= 0 {
            return None;
        }
        // Average Gregorian year; exact enough to label a game's year.
        let year = 1970.0 + seconds as f64 / 31_556_952.0;
        Some(year.floor() as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filters() -> SgdbFilters {
        SgdbFilters {
            animation: "all".into(),
            sort: "liked".into(),
            ..Default::default()
        }
    }

    #[test]
    fn every_kind_has_its_endpoint_and_content_flags_are_hidden_by_default() {
        for (kind, endpoint) in [
            ("cover", "grids"),
            ("wide", "grids"),
            ("square", "grids"),
            ("hero", "heroes"),
            ("logo", "logos"),
            ("icon", "icons"),
        ] {
            assert_eq!(kind_spec(kind).unwrap().endpoint, endpoint);
        }
        assert!(kind_spec("screenshot").is_none());
        let query = image_query(&kind_spec("wide").unwrap(), &filters()).unwrap();
        let get = |k: &str| {
            query
                .iter()
                .find(|(key, _)| *key == k)
                .map(|(_, v)| v.clone())
        };
        assert_eq!(get("nsfw").as_deref(), Some("false"));
        assert_eq!(get("humor").as_deref(), Some("false"));
        assert_eq!(get("epilepsy").as_deref(), Some("false"));
        assert_eq!(get("dimensions").as_deref(), Some("920x430,460x215"));
        assert_eq!(get("types").as_deref(), Some("static,animated"));
        let mut bad = filters();
        bad.style = Some("evil".into());
        assert!(image_query(&kind_spec("cover").unwrap(), &bad).is_err());
    }

    #[test]
    fn shaping_drops_foreign_hosts_and_flagged_images_and_marks_hd_and_animated() {
        let raw: Vec<RawImage> = serde_json::from_str(
            r#"[
              {"id":1,"url":"https://cdn2.steamgriddb.com/grid/a.png","thumb":"https://cdn2.steamgriddb.com/thumb/a.jpg","width":600,"height":900,"mime":"image/png","score":12,"upvotes":12,"author":{"name":"Artist","steam64":"76561198000000000","avatar":"https://avatars.steamstatic.com/x_full.jpg"}},
              {"id":2,"url":"https://evil.invalid/b.png","width":600,"height":900,"mime":"image/png"},
              {"id":3,"url":"https://cdn2.steamgriddb.com/grid/c.webm","width":342,"height":482,"mime":"video/webm","nsfw":true},
              {"id":4,"url":"https://cdn2.steamgriddb.com/grid/d.webm","width":342,"height":482,"mime":"video/webm","epilepsy":true},
              {"id":5,"url":"https://cdn2.steamgriddb.com/grid/e.webm","width":342,"height":482,"mime":"video/webm"}
            ]"#,
        )
        .unwrap();
        let shaped = shape(raw, "cover", &kind_spec("cover").unwrap(), &filters());
        assert_eq!(shaped.iter().map(|i| i.id).collect::<Vec<_>>(), [1, 5]);
        assert!(shaped[0].hd && !shaped[0].animated);
        assert_eq!(shaped[0].artist.as_deref(), Some("Artist"));
        assert!(shaped[0].avatar.is_some());
        assert!(!shaped[1].hd && shaped[1].animated);
    }
}
