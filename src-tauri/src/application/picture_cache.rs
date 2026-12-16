//! The picture cache as the person sees it (Settings › Disk space) and its upkeep.
//!
//! A picture is stored under the hash of its bytes, so it cannot be repaired in place: a bad one is
//! let go and fetched again by the pipeline that made it. What may be let go is decided for each file
//! in one place (`Class`): a file that any of the person's own choices names is never touched, and a
//! file that nothing names is left alone by the one-time tidy. Everything else is "fetched again by
//! itself": art that an automatic worker fills (Steam, Epic, GOG) has its row removed so the worker
//! fills it, art from a metadata provider keeps its row and is downloaded again by `repair`, and an
//! achievement picture has its path cleared so the next refresh of its game fetches it.

use crate::{
    application::steam_art::SteamArtService,
    infrastructure::artwork::ArtworkCache,
    persistence::metadata_snapshot::{valid_image_path, validate_artwork_url},
};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use tokio::sync::Notify;

/// The one-time tidy of pictures the old cache enlarged.
pub const TIDY_TASK: &str = "enlarged-pictures-1";
/// The old cache scaled every picture to fit this box, small ones UP: each one has this longest side.
const OLD_BOX: u32 = 1600;
/// Art that an automatic worker supplies for any kind that has none selected.
const AUTOMATIC: [&str; 4] = ["steam", "steam-store", "epic", "gog"];
/// Pictures fetched again in one pass of `repair`.
const REPAIR_BATCH: i64 = 24;

/// The cache's size, and how much of it clearing leaves alone.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub pictures: u64,
    pub bytes: u64,
    /// The person's own images (and anything else that cannot be fetched again): never cleared.
    pub kept_pictures: u64,
    pub kept_bytes: u64,
}

/// What a clean-up let go.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dropped {
    pub pictures: u64,
    pub bytes: u64,
}

#[derive(Clone, Debug, FromRow)]
struct ArtRow {
    id: String,
    game_id: String,
    provider_id: String,
    source_url: String,
    manual: bool,
}

#[derive(Clone, Debug, FromRow)]
struct IconRow {
    game_id: String,
    provider_id: String,
    achievement_id: String,
    icon_url: Option<String>,
    icon_locked_url: Option<String>,
    icon_path: Option<String>,
    icon_locked_path: Option<String>,
}

/// What names one stored picture.
#[derive(Debug, Default)]
struct Names {
    art: Vec<ArtRow>,
    /// Achievement pictures: the row and whether the picture is its grey (locked) one.
    icons: Vec<(IconRow, bool)>,
    /// Another part of the app keeps it for the person (their profile pictures, an undo record).
    kept: bool,
}

#[derive(Debug, Eq, PartialEq)]
enum Class {
    /// Nothing names it.
    Unnamed,
    /// The person's own, or not fetchable again: never touched.
    Kept,
    /// Named only by things that fetch it again by themselves.
    Fetchable,
}

impl Names {
    fn class(&self) -> Class {
        if self.art.is_empty() && self.icons.is_empty() && !self.kept {
            return Class::Unnamed;
        }
        let fetchable = !self.kept
            && self.art.iter().all(|row| {
                !row.manual
                    && row.provider_id != "manual"
                    && (AUTOMATIC.contains(&row.provider_id.as_str())
                        || validate_artwork_url(&row.source_url).is_ok())
            })
            && self.icons.iter().all(|(row, locked)| {
                let url = if *locked {
                    &row.icon_locked_url
                } else {
                    &row.icon_url
                };
                url.as_deref()
                    .is_some_and(|url| validate_artwork_url(url).is_ok())
            });
        if fetchable {
            Class::Fetchable
        } else {
            Class::Kept
        }
    }
}

/// `images/<64 hex>.png` references written inside a text (the undo records keep them).
fn image_references(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find("images/") {
        let candidate = &rest[at..];
        let end = candidate.find(".png").map(|i| i + 4).unwrap_or(0);
        if end > 0 && valid_image_path(&candidate[..end]) {
            found.push(candidate[..end].to_owned());
        }
        rest = &rest["images/".len() + at..];
    }
    found
}

#[derive(Clone)]
pub struct PictureCache {
    pool: SqlitePool,
    cache: ArtworkCache,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    steam_art: Option<SteamArtService>,
    /// Wakes the worker that refreshes Steam achievements, so their pictures come back at once.
    achievements: Option<Arc<Notify>>,
    /// False in tests: nothing is downloaded.
    downloads: bool,
}

impl PictureCache {
    pub fn new(
        pool: SqlitePool,
        cache: ArtworkCache,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            cache,
            clock,
            steam_art: None,
            achievements: None,
            downloads: true,
        }
    }

    /// Tests only: `repair` puts rows right but downloads nothing.
    pub fn without_downloads(mut self) -> Self {
        self.downloads = false;
        self
    }

    /// The Steam art worker, told to read Steam's own cache again for the games whose art was let go.
    pub fn with_steam_art(mut self, steam_art: SteamArtService) -> Self {
        self.steam_art = Some(steam_art);
        self
    }

    pub fn with_achievements(mut self, wake: Arc<Notify>) -> Self {
        self.achievements = Some(wake);
        self
    }

    /// Every stored picture and what names it.
    async fn names(&self) -> Result<BTreeMap<String, Names>, String> {
        let db = |_| "The picture cache could not be read.".to_owned();
        let mut names: BTreeMap<String, Names> = BTreeMap::new();
        let art: Vec<(String, ArtRow)> = {
            #[derive(FromRow)]
            struct Row {
                relative_path: String,
                #[sqlx(flatten)]
                row: ArtRow,
            }
            sqlx::query_as::<_, Row>(
                "SELECT id, game_id, provider_id, source_url, manual, relative_path \
                 FROM artwork_assets WHERE relative_path IS NOT NULL",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(db)?
            .into_iter()
            .map(|r| (r.relative_path, r.row))
            .collect()
        };
        for (path, row) in art {
            names.entry(path).or_default().art.push(row);
        }
        let icons: Vec<IconRow> = sqlx::query_as(
            "SELECT game_id, provider_id, achievement_id, icon_url, icon_locked_url, icon_path, icon_locked_path \
             FROM achievement_definitions WHERE icon_path IS NOT NULL OR icon_locked_path IS NOT NULL",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        for row in icons {
            if let Some(path) = row.icon_path.clone() {
                names
                    .entry(path)
                    .or_default()
                    .icons
                    .push((row.clone(), false));
            }
            if let Some(path) = row.icon_locked_path.clone() {
                names.entry(path).or_default().icons.push((row, true));
            }
        }
        for path in self.kept_elsewhere().await? {
            names.entry(path).or_default().kept = true;
        }
        Ok(names)
    }

    /// Pictures kept for the person by parts of the app that are not art rows.
    async fn kept_elsewhere(&self) -> Result<BTreeSet<String>, String> {
        let db = |_| "The picture cache could not be read.".to_owned();
        let mut kept = BTreeSet::new();
        let audits: Vec<String> = sqlx::query_scalar(
            "SELECT payload_json FROM metadata_audit WHERE payload_json LIKE '%images/%'",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        for text in audits {
            kept.extend(image_references(&text));
        }
        // The picture and the banner the person chose from a file are theirs: never cleared.
        let own: Vec<(Option<String>, Option<String>)> =
            sqlx::query_as("SELECT avatar_image, banner_image FROM user_profile")
                .fetch_all(&self.pool)
                .await
                .map_err(db)?;
        for (avatar, banner) in own {
            kept.extend(avatar);
            kept.extend(banner);
        }
        // So are the pictures of their own custom achievements.
        let icons: Vec<String> = sqlx::query_scalar(
            "SELECT icon_ref FROM achievement_custom_definitions WHERE icon_kind='file' AND icon_ref IS NOT NULL",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        kept.extend(icons);
        // Wide and Square picks are the person's own: never cleared.
        let variants: Vec<String> =
            sqlx::query_scalar("SELECT relative_path FROM artwork_variants")
                .fetch_all(&self.pool)
                .await
                .map_err(db)?;
        kept.extend(variants);
        Ok(kept)
    }

    pub async fn usage(&self) -> Result<Usage, String> {
        let names = self.names().await?;
        let stored = self.cache.stored()?;
        let mut usage = Usage::default();
        for (path, bytes) in stored {
            usage.pictures += 1;
            usage.bytes += bytes;
            if names.get(&path).is_some_and(|n| n.class() == Class::Kept) {
                usage.kept_pictures += 1;
                usage.kept_bytes += bytes;
            }
        }
        Ok(usage)
    }

    /// "Clear picture cache": everything that is fetched again by itself. The person's own images stay.
    pub async fn clear(&self) -> Result<Dropped, String> {
        let names = self.names().await?;
        let paths: Vec<String> = self
            .cache
            .stored()?
            .into_iter()
            .map(|(path, _)| path)
            .filter(|path| {
                // Files nothing names are the cache's own leftovers: they go with a clear.
                names
                    .get(path)
                    .is_none_or(|n| matches!(n.class(), Class::Fetchable | Class::Unnamed))
            })
            .collect();
        self.drop_paths(paths).await
    }

    /// The one-time tidy: pictures the old cache enlarged are let go, so the pipeline fetches them
    /// again at their real size. Only files with the old cache's longest side are looked at (their
    /// header, nothing decoded). Returns None when it already ran; marked done only when it finished.
    pub async fn tidy_enlarged(&self) -> Result<Option<Dropped>, String> {
        if self.done(TIDY_TASK).await? {
            return Ok(None);
        }
        let names = self.names().await?;
        let cache = self.cache.clone();
        let stored = cache.stored()?;
        let paths = tokio::task::spawn_blocking(move || {
            stored
                .into_iter()
                .map(|(path, _)| path)
                .filter(|path| {
                    names
                        .get(path)
                        .is_some_and(|n| n.class() == Class::Fetchable)
                })
                .filter(|path| {
                    cache
                        .dimensions(path)
                        .is_some_and(|(width, height)| width.max(height) == OLD_BOX)
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|_| "The picture cache could not be read.".to_owned())?;
        let dropped = self.drop_paths(paths).await?;
        self.mark_done(TIDY_TASK).await?;
        Ok(Some(dropped))
    }

    async fn done(&self, task: &str) -> Result<bool, String> {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM maintenance_done WHERE task=?)")
            .bind(task)
            .fetch_one(&self.pool)
            .await
            .map_err(|_| "The picture cache could not be read.".to_owned())
    }

    async fn mark_done(&self, task: &str) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO maintenance_done(task, done_at) VALUES(?, ?) \
             ON CONFLICT(task) DO UPDATE SET done_at=excluded.done_at",
        )
        .bind(task)
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "The picture cache could not be saved.".to_owned())?;
        Ok(())
    }

    /// Lets go of these pictures: first the rows that name them (decided again, inside the one
    /// transaction, from the rows as they are now), then the files, then the workers are told.
    async fn drop_paths(&self, paths: Vec<String>) -> Result<Dropped, String> {
        if paths.is_empty() {
            return Ok(Dropped::default());
        }
        let db = |_| "The picture cache could not be cleaned.".to_owned();
        let kept = self.kept_elsewhere().await?;
        let mut tx = self.pool.begin().await.map_err(db)?;
        let mut removable = Vec::new();
        let mut games = BTreeSet::new();
        let mut achievements: BTreeSet<(String, String)> = BTreeSet::new();
        for path in paths {
            let art: Vec<ArtRow> = sqlx::query_as(
                "SELECT id, game_id, provider_id, source_url, manual FROM artwork_assets WHERE relative_path=?",
            )
            .bind(&path)
            .fetch_all(&mut *tx)
            .await
            .map_err(db)?;
            let icons: Vec<IconRow> = sqlx::query_as(
                "SELECT game_id, provider_id, achievement_id, icon_url, icon_locked_url, icon_path, icon_locked_path \
                 FROM achievement_definitions WHERE icon_path=?1 OR icon_locked_path=?1",
            )
            .bind(&path)
            .fetch_all(&mut *tx)
            .await
            .map_err(db)?;
            let names = Names {
                icons: icons
                    .into_iter()
                    .map(|row| {
                        let locked = row.icon_locked_path.as_deref() == Some(path.as_str());
                        (row, locked)
                    })
                    .collect(),
                art,
                kept: kept.contains(&path),
            };
            // A file nothing names goes only when the whole cache is being cleared (the caller chose it);
            // anything the person keeps, or cannot be fetched again, is never touched.
            if names.class() == Class::Kept {
                continue;
            }
            for row in &names.art {
                if AUTOMATIC.contains(&row.provider_id.as_str()) {
                    sqlx::query("DELETE FROM artwork_assets WHERE id=?")
                        .bind(&row.id)
                        .execute(&mut *tx)
                        .await
                        .map_err(db)?;
                } else {
                    sqlx::query("UPDATE artwork_assets SET relative_path=NULL WHERE id=?")
                        .bind(&row.id)
                        .execute(&mut *tx)
                        .await
                        .map_err(db)?;
                }
                games.insert(row.game_id.clone());
            }
            for (row, locked) in &names.icons {
                let column = if *locked {
                    "icon_locked_path"
                } else {
                    "icon_path"
                };
                sqlx::query(sqlx::AssertSqlSafe(format!(
                    "UPDATE achievement_definitions SET {column}=NULL \
                     WHERE game_id=? AND provider_id=? AND achievement_id=?"
                )))
                .bind(&row.game_id)
                .bind(&row.provider_id)
                .bind(&row.achievement_id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
                achievements.insert((row.game_id.clone(), row.provider_id.clone()));
            }
            removable.push(path);
        }
        // The workers count any selected row as "taken" and ask again only after a week: both are reset
        // for the games that lost art, so their pictures come back now.
        for game in &games {
            sqlx::query("DELETE FROM artwork_attempts WHERE game_id=?")
                .bind(game)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        for (game, provider) in &achievements {
            sqlx::query(
                "UPDATE achievement_sync_state SET last_attempt_at=0 WHERE game_id=? AND provider_id=?",
            )
            .bind(game)
            .bind(provider)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        }
        sqlx::query(
            "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
        )
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        let (pictures, bytes) = self.cache.remove(&removable);
        if let Some(steam) = &self.steam_art {
            steam.forget_local(&games.iter().cloned().collect::<Vec<_>>());
        }
        if !achievements.is_empty() {
            if let Some(wake) = &self.achievements {
                wake.notify_one();
            }
        }
        crate::events::notify("artwork");
        Ok(Dropped { pictures, bytes })
    }

    /// Puts back what went missing: a selected picture whose file is gone is filled again by its worker
    /// (Steam, Epic, GOG) or downloaded again from where it came from (a metadata provider), a few at a
    /// time. Returns how many pictures were downloaded. The person's own images are never touched.
    pub async fn repair(&self) -> Result<u64, String> {
        let db = |_| "The picture cache could not be repaired.".to_owned();
        #[derive(FromRow)]
        struct Row {
            relative_path: String,
            #[sqlx(flatten)]
            row: ArtRow,
        }
        let named: Vec<Row> = sqlx::query_as(
            "SELECT id, game_id, provider_id, source_url, manual, relative_path FROM artwork_assets \
             WHERE selected=1 AND manual=0 AND provider_id!='manual' AND relative_path IS NOT NULL",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        let missing: Vec<&Row> = named
            .iter()
            .filter(|r| !self.cache.exists(&r.relative_path))
            .collect();
        if !missing.is_empty() {
            let mut games = BTreeSet::new();
            let mut tx = self.pool.begin().await.map_err(db)?;
            for r in missing {
                if AUTOMATIC.contains(&r.row.provider_id.as_str()) {
                    sqlx::query("DELETE FROM artwork_assets WHERE id=?")
                        .bind(&r.row.id)
                        .execute(&mut *tx)
                        .await
                        .map_err(db)?;
                } else if validate_artwork_url(&r.row.source_url).is_ok() {
                    sqlx::query("UPDATE artwork_assets SET relative_path=NULL WHERE id=?")
                        .bind(&r.row.id)
                        .execute(&mut *tx)
                        .await
                        .map_err(db)?;
                }
                games.insert(r.row.game_id.clone());
            }
            for game in &games {
                sqlx::query("DELETE FROM artwork_attempts WHERE game_id=?")
                    .bind(game)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
            }
            sqlx::query(
                "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
            )
            .execute(&mut *tx)
            .await
            .map_err(db)?;
            tx.commit().await.map_err(db)?;
            if let Some(steam) = &self.steam_art {
                steam.forget_local(&games.iter().cloned().collect::<Vec<_>>());
            }
        }
        if !self.downloads {
            return Ok(0);
        }
        let wanted: Vec<(String, String)> = sqlx::query_as(
            "SELECT id, source_url FROM artwork_assets \
             WHERE selected=1 AND manual=0 AND provider_id NOT IN ('manual','steam','steam-store','epic','gog') \
               AND relative_path IS NULL AND source_url LIKE 'https://%' ORDER BY updated_at DESC, id LIMIT ?",
        )
        .bind(REPAIR_BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        let mut restored = 0;
        for (id, url) in wanted {
            let Ok(path) = self.cache.download(&url).await else {
                continue;
            };
            let changed = sqlx::query(
                "UPDATE artwork_assets SET relative_path=? WHERE id=? AND relative_path IS NULL AND selected=1",
            )
            .bind(&path)
            .bind(&id)
            .execute(&self.pool)
            .await
            .map_err(db)?
            .rows_affected();
            restored += changed;
        }
        if restored > 0 {
            sqlx::query(
                "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
            )
            .execute(&self.pool)
            .await
            .map_err(db)?;
            crate::events::notify("artwork");
        }
        Ok(restored)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picture_references_are_found_inside_a_record() {
        let hash = "a".repeat(64);
        let text = format!(
            r#"{{"relative_path":"images/{hash}.png","other":"images/short.png","again":"images/{hash}.png"}}"#
        );
        assert_eq!(
            image_references(&text),
            vec![format!("images/{hash}.png"); 2]
        );
        assert!(image_references("nothing here, images/ alone").is_empty());
    }
}
