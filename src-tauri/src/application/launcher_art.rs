//! Art for Epic and GOG games from what each launcher itself keeps for the games the person owns
//! (D55). Nothing is scraped and no website is read:
//!
//! - **Epic:** the launcher's own catalog cache (`Data\Catalog\catcache.bin`) lists the box art the
//!   launcher shows for each item (`DieselGameBoxTall` = cover, `DieselGameBox` = background,
//!   `DieselGameBoxLogo` = logo). Only the addresses it records, on Epic's own image host, are
//!   fetched, the same files the launcher fetches.
//! - **GOG Galaxy:** images Galaxy has already downloaded sit in its web cache
//!   (`ProgramData\GOG.com\Galaxy\webcache\<user>\gog\<product>\`); they are read from disk and
//!   told apart by their shape (tall = cover, wide = background, small square = icon).
//!
//! - **Steam games the local cache has no portrait for** (B4): Steam's public store lists each
//!   game's pictures (the portrait "library capsule" and the wide background) on its own picture
//!   host, including newer games whose files sit in hash folders. Only the cover and background are
//!   asked for, only for a game with no cover, and only the files Steam names are fetched.
//!
//! Only kinds with no selected art are filled, so anything the person picked, or art another
//! provider supplied, is never replaced. A game is looked at again after a week if art is still
//! missing. Everything pauses while a game runs.

use crate::application::store_service::StoreFeed;
use crate::infrastructure::{artwork::ArtworkCache, launch::reparse};
use base64::Engine as _;
use serde::Deserialize;
use sqlx::SqlitePool;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

const RETRY_MS: i64 = 7 * 24 * 3_600_000;
const BATCH: i64 = 500;
const MAX_LOCAL: u64 = 8 * 1024 * 1024;
const KINDS: [&str; 4] = ["cover", "hero", "logo", "icon"];

/// The address prefix of the launcher's own image host. `cdn1.epicgames.com` is allowed by
/// `validate_artwork_url`; anything else in the catalog is ignored.
const EPIC_HOST: &str = "cdn1.epicgames.com";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EpicImage {
    pub kind: &'static str,
    pub url: String,
}

#[derive(Deserialize)]
struct CatalogItem {
    id: String,
    #[serde(default, rename = "keyImages")]
    key_images: Vec<KeyImage>,
}

#[derive(Deserialize)]
struct KeyImage {
    #[serde(rename = "type")]
    kind: String,
    url: String,
}

/// The images Epic's catalog cache lists for one catalog item. `catalog` is the file's bytes
/// (base64 of a JSON list, as the launcher writes it).
pub fn epic_images(catalog: &[u8], catalog_item_id: &str) -> Vec<EpicImage> {
    let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(
        catalog
            .iter()
            .copied()
            .filter(|b| !b.is_ascii_whitespace())
            .collect::<Vec<u8>>(),
    ) else {
        return Vec::new();
    };
    let Ok(items) = serde_json::from_slice::<Vec<CatalogItem>>(&decoded) else {
        return Vec::new();
    };
    let Some(item) = items.into_iter().find(|item| item.id == catalog_item_id) else {
        return Vec::new();
    };
    let mut found: BTreeMap<&'static str, String> = BTreeMap::new();
    for image in item.key_images {
        let kind = match image.kind.as_str() {
            "DieselGameBoxTall" => "cover",
            "DieselGameBox" => "hero",
            "DieselGameBoxLogo" => "logo",
            _ => continue,
        };
        let on_epics_host = reqwest::Url::parse(&image.url)
            .ok()
            .is_some_and(|url| url.scheme() == "https" && url.host_str() == Some(EPIC_HOST));
        if on_epics_host {
            found.entry(kind).or_insert(image.url);
        }
    }
    found
        .into_iter()
        .map(|(kind, url)| EpicImage { kind, url })
        .collect()
}

/// The images GOG Galaxy has already downloaded for one product, told apart by shape.
/// `webcache` is `...\Galaxy\webcache`.
pub fn gog_images(webcache: &Path, product_id: &str) -> Vec<(&'static str, PathBuf)> {
    if product_id.is_empty() || !product_id.bytes().all(|b| b.is_ascii_digit()) {
        return Vec::new();
    }
    let mut best: BTreeMap<&'static str, (u64, PathBuf)> = BTreeMap::new();
    let Ok(users) = std::fs::read_dir(webcache) else {
        return Vec::new();
    };
    for user in users.flatten() {
        let folder = user.path().join("gog").join(product_id);
        if reparse(&folder) {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&folder) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            let usable = path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
                matches!(
                    e.to_ascii_lowercase().as_str(),
                    "png" | "jpg" | "jpeg" | "webp"
                )
            });
            if !usable || reparse(&path) {
                continue;
            }
            let Some((width, height)) = dimensions(&path) else {
                continue;
            };
            let ratio = f64::from(width) / f64::from(height);
            let kind = if (0.6..=0.8).contains(&ratio) && height >= 300 {
                "cover"
            } else if ratio >= 1.6 && width >= 1000 {
                "hero"
            } else if (0.9..=1.1).contains(&ratio) && width <= 512 {
                "icon"
            } else {
                continue;
            };
            let area = u64::from(width) * u64::from(height);
            if best.get(kind).is_none_or(|(a, _)| area > *a) {
                best.insert(kind, (area, path));
            }
        }
    }
    best.into_iter()
        .map(|(kind, (_, path))| (kind, path))
        .collect()
}

fn dimensions(path: &Path) -> Option<(u32, u32)> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_LOCAL {
        return None;
    }
    let (width, height) = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()?;
    (width > 0 && height > 0).then_some((width, height))
}

fn read_local(path: &Path) -> Option<Vec<u8>> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_LOCAL || reparse(path) {
        return None;
    }
    std::fs::read(path).ok()
}

/// What an Epic game's `external_id` holds: `[namespace, catalogItemId, appName]`.
pub fn epic_catalog_item_id(external_id: &str) -> Option<String> {
    epic_catalog_item(external_id)
}

/// What the launcher's catalog cache says about one item: its description and developer, in its own
/// words. None when the item is not there or says nothing.
pub fn epic_game_info(
    catalog: &[u8],
    catalog_item_id: &str,
) -> Option<super::steam_store::GameInfo> {
    #[derive(Deserialize)]
    struct Described {
        id: String,
        #[serde(default)]
        description: String,
        #[serde(default, rename = "longDescription")]
        long_description: String,
        #[serde(default)]
        developer: String,
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(
            catalog
                .iter()
                .copied()
                .filter(|b| !b.is_ascii_whitespace())
                .collect::<Vec<u8>>(),
        )
        .ok()?;
    let items: Vec<Described> = serde_json::from_slice(&decoded).ok()?;
    let item = items.into_iter().find(|item| item.id == catalog_item_id)?;
    let text = |raw: &str, limit: usize| {
        let text: String = raw
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(limit)
            .collect();
        (!text.is_empty()).then_some(text)
    };
    // The short line, else the start of the long one; the title alone is no description.
    let description = text(&item.description, 1200).or_else(|| text(&item.long_description, 1200));
    let developer = text(&item.developer, 120);
    let info = super::steam_store::GameInfo {
        description,
        developers: developer.into_iter().collect(),
        ..Default::default()
    };
    (!info.is_empty()).then_some(info)
}

fn epic_catalog_item(external_id: &str) -> Option<String> {
    let parts: Vec<String> = serde_json::from_str(external_id).ok()?;
    parts.get(1).filter(|id| !id.is_empty()).cloned()
}

#[derive(Clone)]
pub struct LauncherArtService {
    pool: SqlitePool,
    cache: ArtworkCache,
    epic_catalog: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    gog_webcache: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    /// False in tests: no network, only what is on disk.
    use_network: bool,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// Steam's public store, asked for the pictures of Steam games with no portrait.
    steam: Option<Arc<dyn StoreFeed>>,
}

impl LauncherArtService {
    pub fn new(
        pool: SqlitePool,
        cache: ArtworkCache,
        epic_catalog: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
        gog_webcache: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
        use_network: bool,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            cache,
            epic_catalog,
            gog_webcache,
            use_network,
            clock,
            steam: None,
        }
    }

    /// Lets the service ask Steam's public store for the pictures of Steam games (B4).
    pub fn with_steam(mut self, feed: Arc<dyn StoreFeed>) -> Self {
        self.steam = Some(feed);
        self
    }

    /// Epic and GOG games missing any kind of art and not tried lately:
    /// (game id, "epic" or "gog", the source's external id).
    pub async fn pending(&self) -> Result<Vec<(String, String, String)>, String> {
        let since = (self.clock)() - RETRY_MS;
        sqlx::query_as(
            "SELECT g.id, si.source_type_id, gs.external_id \
             FROM games g \
             JOIN game_sources gs ON gs.game_id=g.id \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE ( \
               (si.source_type_id IN ('epic','gog') \
                AND (SELECT COUNT(DISTINCT a.kind) FROM artwork_assets a WHERE a.game_id=g.id AND a.selected=1 \
                     AND a.kind IN ('cover','hero','logo','icon')) < 4 \
                AND NOT EXISTS (SELECT 1 FROM artwork_attempts t WHERE t.game_id=g.id AND t.provider_id=si.source_type_id AND t.attempted_at > ?1)) \
               OR \
               (si.source_type_id='steam' AND gs.external_id NOT GLOB '*[^0-9]*' \
                AND NOT EXISTS (SELECT 1 FROM artwork_assets a WHERE a.game_id=g.id AND a.selected=1 AND a.kind='cover') \
                AND NOT EXISTS (SELECT 1 FROM artwork_attempts t WHERE t.game_id=g.id AND t.provider_id='steam-store' AND t.attempted_at > ?1)) \
             ) \
             GROUP BY g.id \
             ORDER BY g.created_at DESC, g.id LIMIT ?2",
        )
        .bind(since)
        .bind(BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Games missing art could not be read.".to_owned())
    }

    /// Fills each missing kind for one game from its launcher and records the attempt. Returns
    /// how many kinds were filled.
    pub async fn fill(
        &self,
        game_id: &str,
        launcher: &str,
        external_id: &str,
    ) -> Result<usize, String> {
        let mut filled = 0;
        if launcher == "steam" {
            return self.fill_steam(game_id, external_id).await;
        }
        let epic: Vec<EpicImage> = if launcher == "epic" {
            let catalog = (self.epic_catalog)()
                .and_then(|path| read_local(&path))
                .zip(epic_catalog_item(external_id));
            catalog
                .map(|(bytes, id)| epic_images(&bytes, &id))
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let gog: Vec<(&'static str, PathBuf)> = if launcher == "gog" {
            (self.gog_webcache)()
                .map(|root| gog_images(&root, external_id))
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        for kind in KINDS {
            if self.taken(game_id, kind).await? {
                continue;
            }
            let (source, relative) = match launcher {
                "epic" => {
                    let Some(image) = epic.iter().find(|image| image.kind == kind) else {
                        continue;
                    };
                    if !self.use_network {
                        continue;
                    }
                    match self.cache.download(&image.url).await {
                        Ok(relative) => (image.url.clone(), relative),
                        Err(_) => continue,
                    }
                }
                _ => {
                    let Some((_, path)) = gog.iter().find(|(k, _)| *k == kind) else {
                        continue;
                    };
                    let Some(bytes) = read_local(path) else {
                        continue;
                    };
                    match self.cache.store_bytes(&bytes) {
                        Ok(relative) => (format!("local://gog/{external_id}/{kind}"), relative),
                        Err(_) => continue,
                    }
                }
            };
            if self
                .select(game_id, launcher, kind, &source, &relative)
                .await?
            {
                filled += 1;
            }
        }
        sqlx::query(
            "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES(?,?,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET attempted_at=excluded.attempted_at",
        )
        .bind(game_id)
        .bind(launcher)
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "Artwork progress could not be saved.")?;
        Ok(filled)
    }

    /// A Steam game's cover and background from Steam's public store, for the kinds it lacks.
    async fn fill_steam(&self, game_id: &str, app_id: &str) -> Result<usize, String> {
        let mut filled = 0;
        if let (true, Some(feed)) = (self.use_network, self.steam.as_ref()) {
            let ids = [app_id.to_owned()];
            // A failed question is not recorded as an attempt: it is asked again on the next pass.
            let found = match feed.assets(&ids).await {
                Ok(found) => found,
                Err(_) => return Ok(0),
            };
            let own = found.get(app_id).cloned().unwrap_or_default();
            for (kind, url) in [("cover", own.portrait), ("hero", own.hero)] {
                let Some(url) = url else { continue };
                if self.taken(game_id, kind).await? {
                    continue;
                }
                let Ok(relative) = self.cache.download(&url).await else {
                    continue;
                };
                if self
                    .select(game_id, "steam-store", kind, &url, &relative)
                    .await?
                {
                    filled += 1;
                }
            }
        }
        sqlx::query(
            "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES(?,?,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET attempted_at=excluded.attempted_at",
        )
        .bind(game_id)
        .bind("steam-store")
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "Artwork progress could not be saved.")?;
        Ok(filled)
    }

    async fn taken(&self, game_id: &str, kind: &str) -> Result<bool, String> {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
        )
        .bind(game_id)
        .bind(kind)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "Artwork could not be read.".to_owned())
    }

    async fn select(
        &self,
        game_id: &str,
        launcher: &str,
        kind: &str,
        url: &str,
        relative: &str,
    ) -> Result<bool, String> {
        let db = |_| "Artwork could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
        )
        .bind(game_id)
        .bind(kind)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?;
        if taken {
            return Ok(false);
        }
        let attribution = match launcher {
            "epic" => "Epic Games Launcher",
            "steam-store" => "Steam store",
            _ => "GOG Galaxy",
        };
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,?,?,?,?,?,1,0,?) \
             ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path,selected=1,updated_at=excluded.updated_at",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(game_id)
        .bind(launcher)
        .bind(kind)
        .bind(url)
        .bind(relative)
        .bind(attribution)
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
        )
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(true)
    }

    /// One pass over every pending game; returns kinds filled. Skipped while a game runs.
    pub async fn run_once(&self, playing: bool) -> Result<usize, String> {
        if playing {
            return Ok(0);
        }
        let mut filled = 0;
        for (game, launcher, external_id) in self.pending().await? {
            filled += self.fill(&game, &launcher, &external_id).await?;
            tokio::task::yield_now().await;
        }
        if filled > 0 {
            crate::events::notify("artwork");
        }
        Ok(filled)
    }

    /// The background worker: a first pass shortly after start, then a look every 30 s for games
    /// a scan has added (a game already tried is left alone for a week).
    pub async fn run(
        self,
        launches: crate::application::launch_service::LaunchService,
        stopping: Arc<AtomicBool>,
    ) {
        tokio::time::sleep(Duration::from_secs(4)).await;
        while !stopping.load(Ordering::Acquire) {
            let playing = launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            if let Err(error) = self.run_once(playing).await {
                tracing::warn!(event = "launcher_art_pass_failed", message = %error, "Launcher art pass skipped");
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    }
}

/// Where Epic's catalog cache lives on this PC.
pub fn native_epic_catalog() -> Option<PathBuf> {
    std::env::var_os("ProgramData").map(|base| {
        PathBuf::from(base)
            .join("Epic")
            .join("EpicGamesLauncher")
            .join("Data")
            .join("Catalog")
            .join("catcache.bin")
    })
}

/// Where GOG Galaxy's web cache lives on this PC.
pub fn native_gog_webcache() -> Option<PathBuf> {
    std::env::var_os("ProgramData").map(|base| {
        PathBuf::from(base)
            .join("GOG.com")
            .join("Galaxy")
            .join("webcache")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog(items: serde_json::Value) -> Vec<u8> {
        base64::engine::general_purpose::STANDARD
            .encode(serde_json::to_vec(&items).unwrap())
            .into_bytes()
    }

    #[test]
    fn reads_the_box_art_epic_lists_for_one_item_on_epics_own_host() {
        let bytes = catalog(serde_json::json!([
            {"id": "other", "keyImages": [
                {"type": "DieselGameBoxTall", "url": "https://cdn1.epicgames.com/other-tall"}]},
            {"id": "mine", "keyImages": [
                {"type": "DieselGameBoxTall", "url": "https://cdn1.epicgames.com/offer/tall.jpg"},
                {"type": "DieselGameBox", "url": "https://cdn1.epicgames.com/offer/wide.jpg"},
                {"type": "DieselGameBoxLogo", "url": "https://elsewhere.example/logo.png"},
                {"type": "Thumbnail", "url": "https://cdn1.epicgames.com/offer/thumb.jpg"},
                {"type": "DieselGameBoxTall", "url": "https://cdn1.epicgames.com/offer/second.jpg"}]}
        ]));
        let images = epic_images(&bytes, "mine");
        assert_eq!(
            images,
            vec![
                EpicImage {
                    kind: "cover",
                    url: "https://cdn1.epicgames.com/offer/tall.jpg".into()
                },
                EpicImage {
                    kind: "hero",
                    url: "https://cdn1.epicgames.com/offer/wide.jpg".into()
                },
            ]
        );
        assert!(epic_images(&bytes, "unknown").is_empty());
        assert!(epic_images(b"not base64 at all!", "mine").is_empty());
        assert!(epic_images(&catalog(serde_json::json!({"id": "mine"})), "mine").is_empty());
        // Plain http, other ports and other hosts are never taken.
        let odd = catalog(serde_json::json!([{"id": "x", "keyImages": [
            {"type": "DieselGameBoxTall", "url": "http://cdn1.epicgames.com/a.jpg"}]}]));
        assert!(epic_images(&odd, "x").is_empty());
    }

    #[test]
    fn the_epic_launchers_own_description_and_developer_fill_a_games_information() {
        let bytes = catalog(serde_json::json!([
            {"id": "a", "title": "A", "description": "  A short\nline. ", "longDescription": "Long", "developer": "Studio A"},
            {"id": "b", "title": "B", "description": "", "longDescription": "Only the long one", "developer": ""},
            {"id": "c", "title": "C", "description": "", "longDescription": "", "developer": ""}
        ]));
        let a = epic_game_info(&bytes, "a").unwrap();
        assert_eq!(a.description.as_deref(), Some("A short line."));
        assert_eq!(a.developers, ["Studio A"]);
        let b = epic_game_info(&bytes, "b").unwrap();
        assert_eq!(b.description.as_deref(), Some("Only the long one"));
        assert!(b.developers.is_empty());
        // Nothing to say, no such item, or a broken file: no information.
        assert!(epic_game_info(&bytes, "c").is_none());
        assert!(epic_game_info(&bytes, "zzz").is_none());
        assert!(epic_game_info(b"not base64 at all", "a").is_none());
    }

    #[test]
    fn the_epic_external_id_names_the_catalog_item() {
        assert_eq!(
            epic_catalog_item(r#"["ns","5e66a92c","App"]"#).as_deref(),
            Some("5e66a92c")
        );
        assert_eq!(epic_catalog_item("not json"), None);
        assert_eq!(epic_catalog_item(r#"["ns","","App"]"#), None);
    }

    fn picture(path: &Path, width: u32, height: u32, format: image::ImageFormat) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let image = image::RgbImage::from_pixel(width, height, image::Rgb([10, 80, 160]));
        image.save_with_format(path, format).unwrap();
    }

    #[test]
    fn tells_galaxys_cached_images_apart_by_shape() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir
            .path()
            .join("webcache")
            .join("12345")
            .join("gog")
            .join("1207658924");
        picture(&folder.join("a.png"), 600, 900, image::ImageFormat::Png);
        picture(&folder.join("b.jpg"), 300, 450, image::ImageFormat::Jpeg);
        picture(&folder.join("c.webp"), 1920, 1080, image::ImageFormat::WebP);
        picture(&folder.join("d.png"), 128, 128, image::ImageFormat::Png);
        picture(&folder.join("odd.png"), 500, 500, image::ImageFormat::Png);
        std::fs::write(folder.join("note.txt"), "not an image").unwrap();
        // Another product's folder is never read.
        picture(
            &dir.path()
                .join("webcache")
                .join("12345")
                .join("gog")
                .join("999")
                .join("x.png"),
            600,
            900,
            image::ImageFormat::Png,
        );
        let found = gog_images(&dir.path().join("webcache"), "1207658924");
        let kinds: Vec<&str> = found.iter().map(|(kind, _)| *kind).collect();
        assert_eq!(kinds, ["cover", "hero", "icon"]);
        // The larger of two tall images wins.
        assert!(found[0].1.ends_with("a.png"));
        assert!(gog_images(&dir.path().join("webcache"), "../999").is_empty());
        assert!(gog_images(&dir.path().join("missing"), "1207658924").is_empty());
    }
}
