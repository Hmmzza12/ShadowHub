//! Steam's own art for Steam games, no key (artwork part 3), filled in automatically for games
//! that have none (part 2). Only kinds with no selected art are filled, so anything the user
//! picked, or art another provider already supplied, is never replaced.
//!
//! Review 1 (speed): first a local pass reads Steam's library cache for every Steam game at once
//! (no network). Then Steam's public image server fills the rest, several games at a time, games
//! on screen first, faster while many are missing. Everything pauses while a game runs, and the
//! library shows the progress ("Getting artwork · 42 of 180").
//!
//! Icons: Steam's high-resolution client icon first (an `.ico` with pictures up to 256 px, named by a
//! hash in Steam's app info cache, kept in Steam's own folder and on its CDN), and the 32 px library
//! icon only when there is none. A 32 px icon chosen earlier is replaced by the high-resolution one;
//! the person's own pick and other providers' icons never are.

use crate::infrastructure::{
    artwork::{convert_pick, ArtworkCache},
    launch::reparse,
};
use serde::Serialize;
use sqlx::SqlitePool;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime},
};

const PROVIDER: &str = "steam";
const KINDS: [&str; 4] = ["cover", "hero", "logo", "icon"];
const MAX_LOCAL: u64 = 8 * 1024 * 1024;
/// A game is looked at again after this long if art is still missing.
const RETRY_MS: i64 = 7 * 24 * 3_600_000;
/// The most games looked at in one query (the pass works through them in small groups).
const BATCH: i64 = 2_000;
/// Games fetched at the same time: more while many are missing (a first scan), fewer after.
const BUSY_CONCURRENCY: usize = 6;
const QUIET_CONCURRENCY: usize = 3;
const BUSY_THRESHOLD: usize = 50;
/// How many games on screen are remembered as "fetch first".
const MAX_PRIORITY: usize = 120;
/// Icons are kept at 256 px at most, the largest picture Steam's client icons hold.
const ICON_FIT: (u32, u32) = (256, 256);
/// Icons fetched from the network in one upgrade step, so the worker keeps checking for a running game.
const ICON_STEP: usize = 12;

/// What the library shows while artwork is being fetched.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtProgress {
    pub done: u64,
    pub total: u64,
    pub paused: bool,
}

#[derive(Default)]
struct Shared {
    progress: Mutex<ArtProgress>,
    /// Games on screen, fetched before the others.
    priority: Mutex<Vec<String>>,
    /// Games whose local cache was read this session (local reads don't count as attempts).
    local_read: Mutex<HashSet<String>>,
    /// Each app's client icon hash from Steam's app info cache: the Steam folder and the file's time
    /// when it was read, so a changed file is read again.
    client_icons: Mutex<Option<ClientIcons>>,
    /// Games whose 32 px icon was already tried for an upgrade this session (game, with the network).
    icon_checked: Mutex<HashSet<(String, bool)>>,
}

type ClientIcons = (PathBuf, Option<SystemTime>, Arc<HashMap<u32, String>>);

/// Steam's high-resolution client icon for an app, on its CDN.
pub fn client_icon_url(app_id: &str, hash: &str) -> String {
    format!(
        "https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/{app_id}/{hash}.ico"
    )
}

/// Steam's public image server, by art kind. Icons need a per-app hash, so they come from the
/// local cache only; the address below then just names the asset.
pub fn cdn_url(app_id: &str, kind: &str) -> Option<String> {
    let file = match kind {
        "cover" => "library_600x900_2x.jpg",
        "hero" => "library_hero.jpg",
        "logo" => "logo.png",
        "icon" => "icon.jpg",
        _ => return None,
    };
    Some(format!(
        "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/{app_id}/{file}"
    ))
}

/// Candidate files in Steam's local library cache, newest layout first.
pub fn local_candidates(steam_root: &Path, app_id: &str, kind: &str) -> Vec<PathBuf> {
    let cache = steam_root.join("appcache").join("librarycache");
    let folder = cache.join(app_id);
    let mut files = match kind {
        "cover" => vec![
            folder.join("library_600x900_2x.jpg"),
            folder.join("library_600x900.jpg"),
            cache.join(format!("{app_id}_library_600x900_2x.jpg")),
            cache.join(format!("{app_id}_library_600x900.jpg")),
        ],
        "hero" => vec![
            folder.join("library_hero.jpg"),
            cache.join(format!("{app_id}_library_hero.jpg")),
        ],
        "logo" => vec![
            folder.join("logo.png"),
            cache.join(format!("{app_id}_logo.png")),
        ],
        "icon" => vec![cache.join(format!("{app_id}_icon.jpg"))],
        _ => Vec::new(),
    };
    // Newest Steam keeps each asset in its own 40-character-hash folder inside the app's folder
    // (`librarycache/<app>/<hash>/library_600x900.jpg`): look one level down for the same names.
    if kind != "icon" {
        let names: Vec<String> = files
            .iter()
            .filter_map(|path| path.file_name().and_then(|n| n.to_str()))
            .filter(|name| !name.starts_with(&format!("{app_id}_")))
            .map(str::to_owned)
            .collect();
        files.extend(
            hashed_folders(&folder)
                .into_iter()
                .flat_map(|sub| names.iter().map(|name| sub.join(name)).collect::<Vec<_>>()),
        );
    }
    // Newer Steam keeps the icon in the app's folder under its 40-character hash.
    if kind == "icon" {
        if let Ok(entries) = std::fs::read_dir(&folder) {
            let mut hashed: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.extension().is_some_and(|e| e == "jpg")
                        && path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| {
                            s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                })
                .collect();
            hashed.sort();
            files.splice(0..0, hashed);
        }
    }
    files
}

/// The 40-character-hash folders inside one app's cache folder, in a stable order.
fn hashed_folders(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut folders: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_dir()
                && !reparse(path)
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.len() == 40 && n.bytes().all(|b| b.is_ascii_hexdigit()))
        })
        .collect();
    folders.sort();
    folders
}

fn read_local(path: &Path) -> Option<Vec<u8>> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_LOCAL || reparse(path) {
        return None;
    }
    std::fs::read(path).ok()
}

#[derive(Clone)]
pub struct SteamArtService {
    pool: SqlitePool,
    cache: ArtworkCache,
    steam_root: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    /// False in tests: only the local cache is used.
    use_cdn: bool,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    shared: Arc<Shared>,
}

impl SteamArtService {
    pub fn new(
        pool: SqlitePool,
        cache: ArtworkCache,
        steam_root: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
        use_cdn: bool,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            cache,
            steam_root,
            use_cdn,
            clock,
            shared: Arc::default(),
        }
    }

    /// Progress of the current artwork wave (all zero when nothing is missing).
    pub fn progress(&self) -> ArtProgress {
        *self.shared.progress.lock().expect("art progress")
    }

    /// These games' art was let go (cleaned, cleared or lost): Steam's own cache is read for them again
    /// on the next pass instead of only once per session.
    pub fn forget_local(&self, game_ids: &[String]) {
        let mut read = self.shared.local_read.lock().expect("art local");
        for id in game_ids {
            read.remove(id);
        }
    }

    /// Games now on screen: fetched first on the next pass.
    pub fn prioritize(&self, game_ids: Vec<String>) {
        let mut priority = self.shared.priority.lock().expect("art priority");
        *priority = game_ids
            .into_iter()
            .filter(|id| !id.is_empty() && id.len() <= 128)
            .take(MAX_PRIORITY)
            .collect();
    }

    /// Steam games missing any kind of art, whether tried lately or not (for the local pass).
    async fn missing(&self) -> Result<Vec<(String, String)>, String> {
        sqlx::query_as(
            "SELECT g.id, (SELECT gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
                           WHERE gs.game_id=g.id AND si.source_type_id='steam' ORDER BY gs.id LIMIT 1) AS app_id \
             FROM games g \
             WHERE app_id IS NOT NULL \
               AND (SELECT COUNT(DISTINCT a.kind) FROM artwork_assets a WHERE a.game_id=g.id AND a.selected=1 \
                    AND a.kind IN ('cover','hero','logo','icon')) < 4 \
             ORDER BY g.created_at DESC, g.id LIMIT ?",
        )
        .bind(BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Games missing art could not be read.".to_owned())
        .map(|rows: Vec<(String, String)>| rows.into_iter().filter(|(_, app)| valid_app(app)).collect())
    }

    /// Reads Steam's local library cache for every Steam game still missing art. No network,
    /// no attempt recorded (the network pass still runs for what is left).
    pub async fn local_pass(&self) -> Result<usize, String> {
        let mut filled = 0;
        for (game, app) in self.missing().await? {
            if !self
                .shared
                .local_read
                .lock()
                .expect("art local")
                .insert(game.clone())
            {
                continue;
            }
            filled += self.fill_with(&game, &app, false, false).await?;
            tokio::task::yield_now().await;
        }
        filled += self.upgrade_icons(false).await?.0;
        Ok(filled)
    }

    /// The pending games, the ones on screen first.
    pub async fn ordered_pending(&self) -> Result<Vec<(String, String)>, String> {
        let mut pending = self.pending().await?;
        let priority = self.shared.priority.lock().expect("art priority").clone();
        pending.sort_by_key(|(game, _)| {
            priority
                .iter()
                .position(|id| id == game)
                .unwrap_or(usize::MAX)
        });
        Ok(pending)
    }

    /// One group of games from the network, several at a time. Returns kinds filled and how
    /// many games are still waiting after this group.
    pub async fn network_step(&self) -> Result<(usize, usize), String> {
        let pending = self.ordered_pending().await?;
        let remaining = pending.len();
        {
            let mut progress = self.shared.progress.lock().expect("art progress");
            progress.paused = false;
            if remaining == 0 {
                *progress = ArtProgress::default();
                return Ok((0, 0));
            }
            progress.total = progress.done + remaining as u64;
        }
        let width = if remaining > BUSY_THRESHOLD {
            BUSY_CONCURRENCY
        } else {
            QUIET_CONCURRENCY
        };
        let mut group = tokio::task::JoinSet::new();
        for (game, app) in pending.into_iter().take(width) {
            let service = self.clone();
            group.spawn(async move { service.fill(&game, &app).await });
        }
        let mut filled = 0;
        let mut first_error = None;
        while let Some(result) = group.join_next().await {
            match result {
                Ok(Ok(count)) => filled += count,
                Ok(Err(error)) => first_error = first_error.or(Some(error)),
                Err(_) => first_error = first_error.or(Some("Artwork worker stopped.".to_owned())),
            }
            self.shared.progress.lock().expect("art progress").done += 1;
        }
        crate::events::notify("artwork");
        if let Some(error) = first_error {
            return Err(error);
        }
        Ok((filled, remaining.saturating_sub(width)))
    }

    fn pause(&self) {
        self.shared.progress.lock().expect("art progress").paused = true;
    }

    /// Steam games still missing a selected cover, background, logo or icon, not tried lately.
    pub async fn pending(&self) -> Result<Vec<(String, String)>, String> {
        let since = (self.clock)() - RETRY_MS;
        sqlx::query_as(
            "SELECT g.id, (SELECT gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
                           WHERE gs.game_id=g.id AND si.source_type_id='steam' ORDER BY gs.id LIMIT 1) AS app_id \
             FROM games g \
             WHERE app_id IS NOT NULL \
               AND (SELECT COUNT(DISTINCT a.kind) FROM artwork_assets a WHERE a.game_id=g.id AND a.selected=1 \
                    AND a.kind IN ('cover','hero','logo','icon')) < 4 \
               AND NOT EXISTS (SELECT 1 FROM artwork_attempts t WHERE t.game_id=g.id AND t.provider_id='steam' AND t.attempted_at > ?) \
             ORDER BY g.created_at DESC, g.id LIMIT ?",
        )
        .bind(since)
        .bind(BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Games missing art could not be read.".to_owned())
        .map(|rows: Vec<(String, String)>| rows.into_iter().filter(|(_, app)| valid_app(app)).collect())
    }

    /// Fills each missing kind for one game (local cache, then the network) and records the
    /// attempt; returns how many kinds were filled.
    pub async fn fill(&self, game_id: &str, app_id: &str) -> Result<usize, String> {
        self.fill_with(game_id, app_id, self.use_cdn, true).await
    }

    async fn fill_with(
        &self,
        game_id: &str,
        app_id: &str,
        network: bool,
        record: bool,
    ) -> Result<usize, String> {
        let root = (self.steam_root)();
        let mut filled = 0;
        for kind in KINDS {
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
            )
            .bind(game_id)
            .bind(kind)
            .fetch_one(&self.pool)
            .await
            .map_err(|_| "Artwork could not be read.")?;
            if taken {
                continue;
            }
            if kind == "icon" {
                if let Some((url, relative)) =
                    self.hires_icon(root.as_deref(), app_id, network).await
                {
                    if self.select(game_id, kind, &url, &relative).await? {
                        filled += 1;
                    }
                    continue;
                }
            }
            let Some(url) = cdn_url(app_id, kind) else {
                continue;
            };
            let local = root.as_deref().and_then(|root| {
                local_candidates(root, app_id, kind)
                    .iter()
                    .find_map(|path| read_local(path))
            });
            let relative = match local {
                Some(bytes) => self.cache.store_bytes(&bytes).ok(),
                None if network && kind != "icon" => self.cache.download(&url).await.ok(),
                None => None,
            };
            let Some(relative) = relative else {
                continue;
            };
            if self.select(game_id, kind, &url, &relative).await? {
                filled += 1;
            }
        }
        if !record {
            return Ok(filled);
        }
        sqlx::query(
            "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES(?,?,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET attempted_at=excluded.attempted_at",
        )
        .bind(game_id)
        .bind(PROVIDER)
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "Artwork progress could not be saved.")?;
        Ok(filled)
    }

    /// The app's client icon hash, from Steam's app info cache (read again when the file changes).
    fn client_icon_hash(&self, root: &Path, app_id: &str) -> Option<String> {
        let app: u32 = app_id.parse().ok()?;
        let modified = std::fs::metadata(root.join("appcache").join("appinfo.vdf"))
            .and_then(|metadata| metadata.modified())
            .ok();
        let mut known = self.shared.client_icons.lock().expect("art icons");
        let fresh = known
            .as_ref()
            .is_some_and(|(folder, time, _)| folder == root && *time == modified);
        if !fresh {
            let icons = crate::sources::steam::appinfo::client_icons(root).unwrap_or_default();
            *known = Some((root.to_path_buf(), modified, Arc::new(icons)));
        }
        known.as_ref()?.2.get(&app).cloned()
    }

    /// Steam's high-resolution icon for an app: its `.ico` in Steam's own folder, else (with the
    /// network) from Steam's CDN. The largest picture inside is kept, as a PNG of 256 px at most.
    async fn hires_icon(
        &self,
        root: Option<&Path>,
        app_id: &str,
        network: bool,
    ) -> Option<(String, String)> {
        let root = root?;
        let hash = self.client_icon_hash(root, app_id)?;
        let url = client_icon_url(app_id, &hash);
        let local = read_local(&root.join("steam").join("games").join(format!("{hash}.ico")));
        let relative = match local {
            Some(bytes) => {
                let cache = self.cache.clone();
                tokio::task::spawn_blocking(move || {
                    cache.store_converted(convert_pick(&bytes, ICON_FIT)?)
                })
                .await
                .ok()?
                .ok()?
            }
            None if network => self.cache.download_pick(&url, ICON_FIT).await.ok()?,
            None => return None,
        };
        Some((url, relative))
    }

    /// Games still showing Steam's 32 px icon get Steam's high-resolution one. Only that automatic icon
    /// is replaced: the person's own pick and other providers' icons stay. Each game is tried once a
    /// session locally and once with the network (a few at a time). Returns how many were upgraded and
    /// whether games are left to try.
    pub async fn upgrade_icons(&self, network: bool) -> Result<(usize, bool), String> {
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT a.game_id, a.source_url, (SELECT gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
                    WHERE gs.game_id=a.game_id AND si.source_type_id='steam' ORDER BY gs.id LIMIT 1) AS app_id \
             FROM artwork_assets a \
             WHERE a.kind='icon' AND a.selected=1 AND a.manual=0 AND a.provider_id='steam' \
               AND a.source_url LIKE '%/icon.jpg' AND app_id IS NOT NULL \
             LIMIT ?",
        )
        .bind(BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Games' icons could not be read.".to_owned())?;
        let root = (self.steam_root)();
        let (mut upgraded, mut tried) = (0, 0);
        let mut more = false;
        for (game, old_url, app) in rows {
            if !valid_app(&app) {
                continue;
            }
            if network && tried >= ICON_STEP {
                more = true;
                break;
            }
            if !self
                .shared
                .icon_checked
                .lock()
                .expect("art icons")
                .insert((game.clone(), network))
            {
                continue;
            }
            tried += 1;
            if let Some((url, relative)) = self.hires_icon(root.as_deref(), &app, network).await {
                if self.replace_icon(&game, &old_url, &url, &relative).await? {
                    upgraded += 1;
                }
            }
            tokio::task::yield_now().await;
        }
        if upgraded > 0 {
            crate::events::notify("artwork");
        }
        Ok((upgraded, more))
    }

    /// Swaps a game's automatic 32 px Steam icon for the high-resolution one, unless something else
    /// was chosen for it in the meantime.
    async fn replace_icon(
        &self,
        game_id: &str,
        old_url: &str,
        url: &str,
        relative: &str,
    ) -> Result<bool, String> {
        let db = |_| "Artwork could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let still: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind='icon' AND selected=1 \
             AND manual=0 AND provider_id='steam' AND source_url=?)",
        )
        .bind(game_id)
        .bind(old_url)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?;
        if !still {
            return Ok(false);
        }
        sqlx::query(
            "UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind='icon' AND selected=1",
        )
        .bind(game_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,?,'icon',?,?,'Steam',1,0,?) \
             ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path,selected=1,updated_at=excluded.updated_at",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(game_id)
        .bind(PROVIDER)
        .bind(url)
        .bind(relative)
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

    /// Adds the asset and selects it only if nothing is selected for that kind by now.
    async fn select(
        &self,
        game_id: &str,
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
        let now = (self.clock)();
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,?,?,?,?,'Steam',1,0,?) \
             ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path,selected=1,updated_at=excluded.updated_at",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(game_id)
        .bind(PROVIDER)
        .bind(kind)
        .bind(url)
        .bind(relative)
        .bind(now)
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

    /// One pass: the local cache for everything, then one group from the network. Skipped
    /// entirely while a game runs.
    pub async fn run_once(&self, playing: bool) -> Result<usize, String> {
        if playing {
            self.pause();
            return Ok(0);
        }
        let local = self.local_pass().await?;
        let (network, _) = self.network_step().await?;
        Ok(local + network)
    }

    /// The background worker: starts after a short pause, keeps going quickly while art is
    /// missing, then checks every 20 s (new games from a scan are picked up then).
    pub async fn run(
        self,
        launches: crate::application::launch_service::LaunchService,
        stopping: Arc<AtomicBool>,
    ) {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut idle = 0;
        while !stopping.load(Ordering::Acquire) {
            let playing = launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            if playing {
                self.pause();
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            }
            // A new scan may have added games: read their local cache straight away.
            if idle == 0 {
                if let Err(error) = self.local_pass().await {
                    tracing::warn!(event = "steam_art_local_failed", message = %error, "Steam art local pass skipped");
                }
            }
            let waiting = match self.network_step().await {
                Ok((_, waiting)) => waiting,
                Err(error) => {
                    tracing::warn!(event = "steam_art_pass_failed", message = %error, "Steam art pass skipped");
                    0
                }
            };
            let upgrading = if waiting == 0 && self.use_cdn {
                match self.upgrade_icons(true).await {
                    Ok((_, more)) => more,
                    Err(error) => {
                        tracing::warn!(event = "steam_icon_upgrade_failed", message = %error, "Steam icon upgrade skipped");
                        false
                    }
                }
            } else {
                false
            };
            if waiting > 0 || upgrading {
                idle = 1;
                tokio::time::sleep(Duration::from_millis(150)).await;
            } else {
                idle = 0;
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
        }
    }
}

fn valid_app(app: &str) -> bool {
    (1..=16).contains(&app.len()) && app.bytes().all(|b| b.is_ascii_digit())
}
