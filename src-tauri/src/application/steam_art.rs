//! Steam's own art for Steam games, no key (artwork part 3), filled in automatically for games
//! that have none (part 2). Steam's local library cache is read first; Steam's public image
//! server is the fallback. Only kinds with no selected art are filled, so anything the user
//! picked, or art another provider already supplied, is never replaced. The worker runs in the
//! background at low priority, one game at a time, and pauses while a game runs.

use crate::infrastructure::{artwork::ArtworkCache, launch::reparse};
use sqlx::SqlitePool;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

const PROVIDER: &str = "steam";
const KINDS: [&str; 4] = ["cover", "hero", "logo", "icon"];
const MAX_LOCAL: u64 = 8 * 1024 * 1024;
/// A game is looked at again after this long if art is still missing.
const RETRY_MS: i64 = 7 * 24 * 3_600_000;
const BATCH: i64 = 4;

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
        }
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
        .map(|rows: Vec<(String, String)>| {
            rows.into_iter()
                .filter(|(_, app)| (1..=16).contains(&app.len()) && app.bytes().all(|b| b.is_ascii_digit()))
                .collect()
        })
    }

    /// Fills each missing kind for one game; returns how many kinds were filled.
    pub async fn fill(&self, game_id: &str, app_id: &str) -> Result<usize, String> {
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
                None if self.use_cdn && kind != "icon" => self.cache.download(&url).await.ok(),
                None => None,
            };
            let Some(relative) = relative else {
                continue;
            };
            if self.select(game_id, kind, &url, &relative).await? {
                filled += 1;
            }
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

    /// One pass over a few games. Skipped entirely while a game runs.
    pub async fn run_once(&self, playing: bool) -> Result<usize, String> {
        if playing {
            return Ok(0);
        }
        let mut filled = 0;
        for (game, app) in self.pending().await? {
            filled += self.fill(&game, &app).await?;
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        Ok(filled)
    }

    /// The background worker: a short pass every 20 s, after a quiet start.
    pub async fn run(
        self,
        launches: crate::application::launch_service::LaunchService,
        stopping: Arc<AtomicBool>,
    ) {
        tokio::time::sleep(Duration::from_secs(15)).await;
        while !stopping.load(Ordering::Acquire) {
            let playing = launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            if let Err(error) = self.run_once(playing).await {
                tracing::warn!(event = "steam_art_pass_failed", message = %error, "Steam art pass skipped");
            }
            tokio::time::sleep(Duration::from_secs(20)).await;
        }
    }
}
