//! RetroAchievements as an emulator game's own achievement list, read with the person's own username and
//! web API key (kept in Windows Credential Manager only).
//!
//! A game is matched once and remembered: by ROM hash for cartridge systems with a plain rule, else by
//! name and system against RetroAchievements' cached game list (one exact match only). The person's own
//! pick ("Change match…") always wins. Progress is read one game at a time, gently.
pub mod api;
pub mod hash;

use std::{path::Path, sync::Arc};

use async_trait::async_trait;
use sqlx::SqlitePool;

use crate::{
    domain::{
        AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementRefreshContext, AchievementRefreshResult, AchievementSnapshot,
        AchievementUnlockState, Availability, GameIdentity, ProviderError, ProviderId,
        EMULATION_PLATFORM,
    },
    plugins::AchievementProvider,
    providers::{failure, settings::ProviderSettings},
};

use crate::infrastructure::artwork::ArtworkCache;
use api::{RaApi, RaListGame};
use hash::Method;

pub const PROVIDER_ID: &str = "retro-achievements";
/// The credential's name in Windows Credential Manager (username + web API key).
pub const CREDENTIAL: &str = "retroachievements";
/// A system's game list is asked for again after a week.
const LIST_MAX_AGE_MS: i64 = 7 * 24 * 3_600_000;

pub struct RetroAchievementsProvider {
    id: ProviderId,
    pool: SqlitePool,
    settings: ProviderSettings,
    api: Arc<RaApi>,
    /// Where a matched game's RetroAchievements pictures are kept; None leaves art alone.
    artwork: Option<ArtworkCache>,
}

/// The provider id of the pictures and game facts taken from RetroAchievements.
const ART_PROVIDER: &str = "retroachievements";
const MEDIA_HOST: &str = "https://media.retroachievements.org";

/// The facts RetroAchievements gives for a game, in the form the game page reads: names as lists, the
/// release as Unix seconds (only when the day is known).
fn info_fields(progress: &api::RaProgress) -> Vec<(&'static str, String)> {
    // Genres are listed with commas between them; a company's name can have a comma of its own
    // ("…, Inc."), so a developer or publisher is kept whole.
    let names = |text: &Option<String>, list: bool| -> Option<String> {
        let text = text.as_deref()?;
        let parts: Vec<&str> = if list {
            text.split(',').collect()
        } else {
            vec![text]
        };
        let names: Vec<&str> = parts
            .into_iter()
            .map(str::trim)
            .filter(|name| !name.is_empty() && name.chars().count() <= 128)
            .take(8)
            .collect();
        (!names.is_empty()).then(|| serde_json::json!(names).to_string())
    };
    let mut fields = Vec::new();
    for (field, text, list) in [
        ("genres", &progress.genre, true),
        ("developers", &progress.developer, false),
        ("publishers", &progress.publisher, false),
    ] {
        if let Some(value) = names(text, list) {
            fields.push((field, value));
        }
    }
    let day_known = progress
        .released_granularity
        .as_deref()
        .is_none_or(|granularity| granularity.eq_ignore_ascii_case("day"));
    if let Some(released) = progress.released.as_deref().filter(|_| day_known) {
        let date = released.trim().get(..10).unwrap_or_default();
        if let Some(ms) = api::parse_date(&format!("{date} 00:00:00")) {
            fields.push(("release_date", (ms / 1000).to_string()));
        }
    }
    fields
}

/// A picture path as RetroAchievements gives it ("/Images/012345.png"), as an address on its media host.
fn media_url(path: Option<&str>) -> Option<String> {
    let name = path?.strip_prefix("/Images/")?;
    let (stem, extension) = name.rsplit_once('.')?;
    let ok = (1..=64).contains(&stem.len())
        && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && matches!(extension, "png" | "jpg" | "jpeg");
    ok.then(|| format!("{MEDIA_HOST}/Images/{name}"))
}

/// A game's match, as the page shows it.
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RaMatch {
    pub ra_game_id: Option<i64>,
    pub ra_title: Option<String>,
    /// "hash", "name", "user", "none" (nothing, or the person said none), or None (not matched yet).
    pub method: Option<String>,
}

/// One game in "Change match…".
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RaCandidate {
    pub id: i64,
    pub title: String,
    pub achievements: i64,
}

fn db_error(_: sqlx::Error) -> ProviderError {
    failure("invalid_response")
}

pub fn now() -> i64 {
    crate::extensions::service::now()
}

/// The person's username and key, when saved.
pub fn credentials(settings: &ProviderSettings) -> Result<(String, String), ProviderError> {
    let credential = settings.load(CREDENTIAL)?;
    Ok((
        credential.username().to_owned(),
        credential.secret().to_owned(),
    ))
}

/// The game's system, when RetroAchievements has it.
fn platform(game: &GameIdentity) -> Option<(&str, &'static [i64], Method)> {
    game.identifier_values(EMULATION_PLATFORM)
        .find_map(|platform| hash::system(platform).map(|(ids, method)| (platform, ids, method)))
}

pub async fn current_match(pool: &SqlitePool, game_id: &str) -> Result<RaMatch, String> {
    let row = sqlx::query_as::<_, (Option<i64>, Option<String>, String)>(
        "SELECT ra_game_id,ra_title,method FROM retro_achievements_matches WHERE game_id=?",
    )
    .bind(game_id)
    .fetch_optional(pool)
    .await
    .map_err(|_| "The RetroAchievements match could not be read.".to_owned())?;
    Ok(row
        .map(|(ra_game_id, ra_title, method)| RaMatch {
            ra_game_id,
            ra_title,
            method: Some(method),
        })
        .unwrap_or_default())
}

async fn save_match(
    pool: &SqlitePool,
    game_id: &str,
    game: Option<&RaListGame>,
    method: &str,
    keep_person_pick: bool,
) -> Result<(), ProviderError> {
    // An automatic match never replaces the person's own pick or their "none".
    let sql = if keep_person_pick {
        "INSERT INTO retro_achievements_matches(game_id,ra_game_id,ra_title,console_id,method,matched_at) VALUES(?,?,?,?,?,?) \
         ON CONFLICT(game_id) DO UPDATE SET ra_game_id=excluded.ra_game_id,ra_title=excluded.ra_title,console_id=excluded.console_id,method=excluded.method,matched_at=excluded.matched_at \
         WHERE retro_achievements_matches.method NOT IN ('user','none')"
    } else {
        "INSERT INTO retro_achievements_matches(game_id,ra_game_id,ra_title,console_id,method,matched_at) VALUES(?,?,?,?,?,?) \
         ON CONFLICT(game_id) DO UPDATE SET ra_game_id=excluded.ra_game_id,ra_title=excluded.ra_title,console_id=excluded.console_id,method=excluded.method,matched_at=excluded.matched_at"
    };
    sqlx::query(sql)
        .bind(game_id)
        .bind(game.map(|game| game.id))
        .bind(game.map(|game| game.title.chars().take(512).collect::<String>()))
        .bind(game.map(|game| game.console_id).filter(|id| *id > 0))
        .bind(method)
        .bind(now())
        .execute(pool)
        .await
        .map_err(db_error)?;
    Ok(())
}

impl RetroAchievementsProvider {
    pub fn new(pool: SqlitePool, settings: ProviderSettings, api: Arc<RaApi>) -> Self {
        Self {
            id: ProviderId::new(PROVIDER_ID),
            pool,
            settings,
            api,
            artwork: None,
        }
    }

    /// Fills a matched game's empty cover, icon and background from RetroAchievements' own pictures.
    pub fn with_artwork(mut self, artwork: ArtworkCache) -> Self {
        self.artwork = Some(artwork);
        self
    }

    /// Genre, developer, publisher and release date from the game's RetroAchievements page, each only where
    /// the game has none yet: the person's own edits and every other source's facts are never replaced.
    async fn fill_info(&self, game_id: &str, progress: &api::RaProgress) {
        let fields = info_fields(progress);
        if fields.is_empty() {
            return;
        }
        let Ok(mut tx) = self.pool.begin().await else {
            return;
        };
        let now = now();
        let mut filled = false;
        for (field, value) in fields {
            let taken = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM field_provenance WHERE game_id=? AND field_name=? AND provenance_kind='user') \
                 OR EXISTS(SELECT 1 FROM metadata_values WHERE game_id=? AND field_name=? AND value_json IS NOT NULL)",
            )
            .bind(game_id)
            .bind(field)
            .bind(game_id)
            .bind(field)
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(true);
            if taken {
                continue;
            }
            if crate::persistence::metadata::set_field(
                &mut tx,
                game_id,
                field,
                Some(&value),
                Some(ART_PROVIDER),
                now,
            )
            .await
            .is_err()
            {
                return;
            }
            filled = true;
        }
        if !filled {
            return;
        }
        if sqlx::query(
            "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
        )
        .execute(&mut *tx)
        .await
        .is_ok()
            && tx.commit().await.is_ok()
        {
            crate::events::notify("metadata");
        }
    }

    /// Box art as the cover, the icon as the icon, the title (or in-game) screen as the background: only
    /// kinds with no selected picture, so the person's own picks and other sources' art are never replaced.
    async fn fill_art(&self, game_id: &str, pictures: [(&'static str, Option<String>); 3]) {
        let Some(cache) = &self.artwork else {
            return;
        };
        let mut filled = false;
        for (kind, url) in pictures {
            let Some(url) = url else { continue };
            let taken = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
            )
            .bind(game_id)
            .bind(kind)
            .fetch_one(&self.pool)
            .await
            .unwrap_or(true);
            if taken {
                continue;
            }
            let Ok(relative) = cache.download(&url).await else {
                continue;
            };
            let Ok(mut tx) = self.pool.begin().await else {
                break;
            };
            // Looked at again inside the write: a pick made meanwhile wins.
            let still_free = !sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
            )
            .bind(game_id)
            .bind(kind)
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(true);
            if !still_free {
                continue;
            }
            let written = sqlx::query(
                "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
                 VALUES(?,?,?,?,?,?,'RetroAchievements',1,0,?) \
                 ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path,selected=1,updated_at=excluded.updated_at",
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(game_id)
            .bind(ART_PROVIDER)
            .bind(kind)
            .bind(&url)
            .bind(&relative)
            .bind(now())
            .execute(&mut *tx)
            .await
            .is_ok()
                && sqlx::query(
                    "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
                )
                .execute(&mut *tx)
                .await
                .is_ok();
            if written && tx.commit().await.is_ok() {
                filled = true;
            }
        }
        if filled {
            // Tiles and the game page show the new pictures without a reload.
            crate::events::notify("artwork");
        }
    }

    pub fn api(&self) -> &Arc<RaApi> {
        &self.api
    }

    /// A system's games with achievements: the cached list while it is under a week old.
    pub async fn game_list(
        &self,
        console_id: i64,
        key: &str,
    ) -> Result<Vec<RaListGame>, ProviderError> {
        let cached = sqlx::query_as::<_, (String, i64)>(
            "SELECT games_json,fetched_at FROM retro_achievements_game_lists WHERE console_id=?",
        )
        .bind(console_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        if let Some((json, fetched_at)) = &cached {
            if now() - fetched_at < LIST_MAX_AGE_MS {
                return api::parse_list(json.as_bytes());
            }
        }
        let fresh = match self.api.game_list(console_id, key).await {
            Ok(bytes) => api::parse_list(&bytes)?,
            // RetroAchievements can't be reached: an older list is still good for matching.
            Err(error) => {
                return match cached {
                    Some((json, _)) => api::parse_list(json.as_bytes()),
                    None => Err(error),
                }
            }
        };
        // Kept small: only what matching needs.
        let json = serde_json::to_string(&fresh).map_err(|_| failure("invalid_response"))?;
        if json.len() <= api::MAX_LIST_BYTES {
            let _ = sqlx::query(
                "INSERT INTO retro_achievements_game_lists(console_id,games_json,fetched_at) VALUES(?,?,?) \
                 ON CONFLICT(console_id) DO UPDATE SET games_json=excluded.games_json,fetched_at=excluded.fetched_at",
            )
            .bind(console_id)
            .bind(&json)
            .bind(now())
            .execute(&self.pool)
            .await;
        }
        Ok(fresh)
    }

    /// The game's ROM files (a disc game's first file), for its hash.
    async fn rom_paths(&self, game_id: &str) -> Vec<std::path::PathBuf> {
        sqlx::query_as::<_, (String, String)>(
            "SELECT rs.directory_path,f.relative_path FROM game_sources gs \
             JOIN rom_groups g ON g.id=gs.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id \
             JOIN rom_files f ON f.rom_group_id=g.id \
             WHERE gs.game_id=? AND gs.source_instance_id=? AND f.available=1 AND f.is_playlist=0 \
             ORDER BY f.disc_number,f.normalized_relative_path LIMIT 4",
        )
        .bind(game_id)
        .bind(crate::sources::emulation::SOURCE_INSTANCE_ID)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|(directory, relative)| Path::new(&directory).join(relative))
        .collect()
    }

    /// A ROM's hash, worked out once per file version.
    async fn rom_hash(&self, path: &Path, method: Method) -> Option<String> {
        let metadata = std::fs::metadata(path).ok()?;
        let size = i64::try_from(metadata.len()).ok()?;
        let modified = metadata
            .modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .and_then(|at| i64::try_from(at.as_millis()).ok())?;
        let key = path.to_string_lossy().to_lowercase();
        let known: Option<String> = sqlx::query_scalar(
            "SELECT hash FROM retro_achievements_hashes WHERE path_key=? AND file_size=? AND modified_at=?",
        )
        .bind(&key)
        .bind(size)
        .bind(modified)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten();
        if known.is_some() {
            return known;
        }
        let owned = path.to_path_buf();
        let hashed = tokio::task::spawn_blocking(move || hash::hash_file(&owned, method))
            .await
            .ok()
            .flatten()?;
        let _ = sqlx::query(
            "INSERT INTO retro_achievements_hashes(path_key,file_size,modified_at,hash,hashed_at) VALUES(?,?,?,?,?) \
             ON CONFLICT(path_key) DO UPDATE SET file_size=excluded.file_size,modified_at=excluded.modified_at,hash=excluded.hash,hashed_at=excluded.hashed_at",
        )
        .bind(&key)
        .bind(size)
        .bind(modified)
        .bind(&hashed)
        .bind(now())
        .execute(&self.pool)
        .await;
        Some(hashed)
    }

    /// Finds the game: by hash where the system's rule is plain, else by name and system.
    async fn find(
        &self,
        game: &GameIdentity,
        consoles: &[i64],
        method: Method,
        key: &str,
    ) -> Result<Option<(RaListGame, &'static str)>, ProviderError> {
        let game_id = game.canonical_id.as_str();
        let mut lists = Vec::new();
        for console in consoles {
            lists.extend(self.game_list(*console, key).await?);
        }
        if method != Method::Name {
            for path in self.rom_paths(game_id).await {
                if let Some(rom) = self.rom_hash(&path, method).await {
                    if let Some(found) = lists.iter().find(|entry| {
                        entry
                            .hashes
                            .iter()
                            .any(|hash| hash.eq_ignore_ascii_case(&rom))
                    }) {
                        return Ok(Some((found.clone(), "hash")));
                    }
                }
            }
        }
        let title: Option<String> = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?;
        let Some(title) = title
            .map(|title| hash::compare_title(&title))
            .filter(|t| !t.is_empty())
        else {
            return Ok(None);
        };
        let mut same: Vec<&RaListGame> = lists
            .iter()
            .filter(|entry| {
                !hash::special_entry(&entry.title) && hash::compare_title(&entry.title) == title
            })
            .collect();
        same.dedup_by_key(|entry| entry.id);
        Ok((same.len() == 1).then(|| (same[0].clone(), "name")))
    }

    /// "Change match…": games of the game's system whose title has the words typed.
    pub async fn search(
        &self,
        game: &GameIdentity,
        query: &str,
    ) -> Result<Vec<RaCandidate>, ProviderError> {
        let (_, key) = credentials(&self.settings)?;
        let Some((_, consoles, _)) = platform(game) else {
            return Ok(Vec::new());
        };
        let words: Vec<String> = query
            .split_whitespace()
            .map(hash::compare_title)
            .filter(|word| !word.is_empty())
            .take(8)
            .collect();
        let mut out = Vec::new();
        for console in consoles {
            for entry in self.game_list(*console, &key).await? {
                let title = hash::compare_title(&entry.title);
                if words.iter().all(|word| title.contains(word.as_str())) {
                    out.push(RaCandidate {
                        id: entry.id,
                        title: entry.title,
                        achievements: entry.num_achievements,
                    });
                }
            }
        }
        out.sort_by(|a, b| a.title.cmp(&b.title));
        out.truncate(50);
        Ok(out)
    }

    /// The person's pick: a game from the system's list, "none", or back to matching on its own.
    pub async fn choose(&self, game: &GameIdentity, choice: &str) -> Result<(), ProviderError> {
        let game_id = game.canonical_id.as_str();
        match choice {
            "auto" => {
                sqlx::query("DELETE FROM retro_achievements_matches WHERE game_id=?")
                    .bind(game_id)
                    .execute(&self.pool)
                    .await
                    .map_err(db_error)?;
                Ok(())
            }
            "none" => save_match(&self.pool, game_id, None, "none", false).await,
            id => {
                let id: i64 = id.parse().map_err(|_| failure("invalid_identifier"))?;
                let (_, key) = credentials(&self.settings)?;
                let (_, consoles, _) = platform(game).ok_or(failure("unsupported_game"))?;
                let mut picked = None;
                for console in consoles {
                    picked = self
                        .game_list(*console, &key)
                        .await?
                        .into_iter()
                        .find(|entry| entry.id == id);
                    if picked.is_some() {
                        break;
                    }
                }
                let picked = picked.ok_or(failure("not_found"))?;
                save_match(&self.pool, game_id, Some(&picked), "user", false).await
            }
        }
    }

    async fn read(&self, game: &GameIdentity) -> Result<AchievementRefreshResult, ProviderError> {
        let game_id = game.canonical_id.as_str().to_owned();
        let Some((_, consoles, method)) = platform(game) else {
            return Ok(AchievementRefreshResult::Unsupported);
        };
        let (user, key) = match credentials(&self.settings) {
            Ok(found) => found,
            Err(_) => {
                return Ok(AchievementRefreshResult::Unavailable {
                    reason: NOT_CONNECTED.into(),
                })
            }
        };
        let current = current_match(&self.pool, &game_id)
            .await
            .map_err(|_| failure("invalid_response"))?;
        let ra_game = match (current.method.as_deref(), current.ra_game_id) {
            (Some("none"), _) => {
                return Ok(AchievementRefreshResult::Complete(AchievementSnapshot {
                    definitions: Vec::new(),
                    observations: Vec::new(),
                    observed_at: now(),
                }))
            }
            (Some(_), Some(id)) => id,
            _ => match self.find(game, consoles, method, &key).await? {
                Some((found, how)) => {
                    save_match(&self.pool, &game_id, Some(&found), how, true).await?;
                    found.id
                }
                // Not in RetroAchievements' list of games with achievements: no set yet. Nothing is saved, so
                // a set made later is found at a later read.
                None => {
                    return Ok(AchievementRefreshResult::Complete(AchievementSnapshot {
                        definitions: Vec::new(),
                        observations: Vec::new(),
                        observed_at: now(),
                    }))
                }
            },
        };
        let progress = self.api.progress(ra_game, &user, &key).await?;
        self.fill_art(
            &game_id,
            [
                ("cover", media_url(progress.image_box_art.as_deref())),
                ("icon", media_url(progress.image_icon.as_deref())),
                (
                    "hero",
                    media_url(progress.image_title.as_deref())
                        .or_else(|| media_url(progress.image_ingame.as_deref())),
                ),
            ],
        )
        .await;
        self.fill_info(&game_id, &progress).await;
        let players = progress
            .num_distinct_players
            .or(progress.num_distinct_players_casual)
            .filter(|players| *players > 0);
        let observed_at = now();
        let mut achievements: Vec<_> = progress.achievements.into_values().collect();
        achievements.sort_by_key(|achievement| achievement.id);
        let badge = |name: &Option<String>, locked: bool| {
            name.as_deref()
                .filter(|name| !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric()))
                .map(|name| {
                    format!(
                        "https://media.retroachievements.org/Badge/{name}{}.png",
                        if locked { "_lock" } else { "" }
                    )
                })
        };
        self.keep_extras(&game_id, &achievements, observed_at).await;
        let snapshot = AchievementSnapshot {
            definitions: achievements
                .iter()
                .map(|achievement| AchievementDefinition {
                    id: achievement.id.to_string(),
                    display_name: if achievement.title.trim().is_empty() {
                        format!("Achievement {}", achievement.id)
                    } else {
                        achievement.title.chars().take(512).collect()
                    },
                    description: achievement
                        .description
                        .clone()
                        .filter(|text| !text.trim().is_empty()),
                    hidden: false,
                    icon_url: badge(&achievement.badge_name, false),
                    icon_locked_url: badge(&achievement.badge_name, true),
                    global_percent: players.and_then(|players| {
                        achievement.num_awarded.map(|awarded| {
                            (awarded as f64 / players as f64 * 100.0).clamp(0.0, 100.0)
                        })
                    }),
                })
                .collect(),
            observations: achievements
                .iter()
                .map(|achievement| {
                    let earned = achievement
                        .date_earned
                        .as_deref()
                        .and_then(api::parse_date)
                        .or_else(|| {
                            achievement
                                .date_earned_hardcore
                                .as_deref()
                                .and_then(api::parse_date)
                        });
                    let unlocked = achievement.date_earned.is_some()
                        || achievement.date_earned_hardcore.is_some();
                    AchievementObservation {
                        id: achievement.id.to_string(),
                        state: if unlocked {
                            AchievementUnlockState::Unlocked
                        } else {
                            AchievementUnlockState::Locked
                        },
                        unlocked_at: earned,
                        progress: None,
                    }
                })
                .collect(),
            observed_at,
        };
        let _ = sqlx::query("UPDATE retro_achievements_account SET checked_at=? WHERE singleton=1")
            .bind(observed_at)
            .execute(&self.pool)
            .await;
        Ok(AchievementRefreshResult::Complete(snapshot))
    }

    /// Points and hardcore unlocks beside the list (this provider's rows only).
    async fn keep_extras(&self, game_id: &str, achievements: &[api::RaAchievement], now: i64) {
        let Ok(mut tx) = self.pool.begin().await else {
            return;
        };
        let _ =
            sqlx::query("DELETE FROM achievement_item_extras WHERE game_id=? AND provider_id=?")
                .bind(game_id)
                .bind(PROVIDER_ID)
                .execute(&mut *tx)
                .await;
        for achievement in achievements {
            let _ = sqlx::query(
                "INSERT INTO achievement_item_extras(game_id,provider_id,achievement_id,grade,points,hardcore_unlocked_at,observed_at) VALUES(?,?,?,NULL,?,?,?)",
            )
            .bind(game_id)
            .bind(PROVIDER_ID)
            .bind(achievement.id.to_string())
            .bind(achievement.points.filter(|points| (0..=100_000).contains(points)))
            .bind(achievement.date_earned_hardcore.as_deref().and_then(api::parse_date).filter(|at| *at >= 0))
            .bind(now)
            .execute(&mut *tx)
            .await;
        }
        let _ = tx.commit().await;
    }
}

/// A game RetroAchievements has no set for (not in its list of games with achievements, or the person said
/// so with Change match…).
pub const NO_SET: &str = "RetroAchievements has no achievements for this game yet. They'll appear here if a set is made.";

pub const NOT_CONNECTED: &str =
    "Connect RetroAchievements in Settings › Connected accounts to see this game's achievements.";

#[async_trait]
impl AchievementProvider for RetroAchievementsProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "RetroAchievements"
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(match credentials(&self.settings) {
            Ok(_) if self.api.is_busy() => Availability::Degraded {
                reason: "RetroAchievements asked for a pause. Lists read before are shown.".into(),
            },
            Ok(_) => Availability::Available,
            Err(ProviderError::Safe {
                code: "credentials_missing",
            }) => Availability::Unavailable {
                reason: NOT_CONNECTED.into(),
            },
            Err(_) => Availability::Unavailable {
                reason: "Windows Credential Manager can't be read right now.".into(),
            },
        })
    }

    /// Emulator games of a system RetroAchievements has.
    fn supports(&self, game: &GameIdentity) -> bool {
        platform(game).is_some()
    }

    fn own_source(&self, game: &GameIdentity) -> bool {
        self.supports(game)
    }

    fn badge(&self) -> &str {
        "RA"
    }

    fn empty_message(&self) -> Option<&str> {
        Some(NO_SET)
    }

    async fn fetch(&self, _game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        Ok(AchievementFetchResult::Unsupported)
    }

    async fn refresh(
        &self,
        game: &GameIdentity,
        context: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        if context.is_cancelled() {
            return Err(ProviderError::Safe { code: "cancelled" });
        }
        self.read(game).await
    }
}

#[cfg(test)]
mod tests {
    use super::media_url;

    #[test]
    fn only_picture_paths_on_retroachievements_media_host_are_used() {
        assert_eq!(
            media_url(Some("/Images/012345.png")).as_deref(),
            Some("https://media.retroachievements.org/Images/012345.png")
        );
        for refused in [
            None,
            Some(""),
            Some("/Images/../secret.png"),
            Some("https://elsewhere.example/Images/1.png"),
            Some("/Images/1.gif"),
            Some("/Badge/1.png"),
        ] {
            assert_eq!(media_url(refused), None, "{refused:?}");
        }
    }
}
