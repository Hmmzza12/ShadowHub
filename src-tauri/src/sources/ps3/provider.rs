//! RPCS3's trophies as a game's own achievement list, read-only from RPCS3's folders.
//!
//! The trophy set is found by title id first: the game folder's `TROPDIR` names the set it carries
//! (`NPWRxxxxx_00`), from RPCS3's game list or the game's copy in a PS3 ROM folder. Only when no folder
//! names one is the set's game title compared with the library title (one exact match only). The person
//! can always pick the set, or "none", by hand; their pick wins.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};

use async_trait::async_trait;
use sqlx::SqlitePool;

use crate::{
    domain::{
        AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementRefreshContext, AchievementRefreshResult, AchievementSnapshot,
        AchievementUnlockState, Availability, GameIdentity, ProviderError, ProviderId,
    },
    plugins::AchievementProvider,
};

use super::{rpcs3, trophies, TITLE_ID_NAMESPACE};

pub const PROVIDER_ID: &str = "rpcs3-trophies";

pub struct Rpcs3TrophyProvider {
    id: ProviderId,
    pool: SqlitePool,
    /// Each read game's trophy folder, for its pictures.
    folders: Mutex<HashMap<String, PathBuf>>,
}

/// How a game's trophy set was found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MatchMethod {
    TitleId,
    Name,
    User,
}

impl MatchMethod {
    fn text(&self) -> &'static str {
        match self {
            Self::TitleId => "title_id",
            Self::Name => "name",
            Self::User => "user",
        }
    }
}

/// A trophy set RPCS3 has, for the "Choose trophy list…" picker.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrophySetChoice {
    pub id: String,
    pub title: Option<String>,
}

/// A game's trophy match as the page shows it.
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrophyMatch {
    pub np_comm_id: Option<String>,
    /// "title_id", "name", "user", "none" (the person said it has none), or None (not matched yet).
    pub method: Option<String>,
}

fn db_error(_: sqlx::Error) -> String {
    "RPCS3's trophy match could not be read or saved.".into()
}

fn normalized(title: &str) -> String {
    title
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub async fn trophy_match(pool: &SqlitePool, game_id: &str) -> Result<TrophyMatch, String> {
    let row = sqlx::query_as::<_, (Option<String>, String)>(
        "SELECT np_comm_id,method FROM rpcs3_trophy_matches WHERE game_id=?",
    )
    .bind(game_id)
    .fetch_optional(pool)
    .await
    .map_err(db_error)?;
    Ok(row
        .map(|(np_comm_id, method)| TrophyMatch {
            np_comm_id,
            method: Some(method),
        })
        .unwrap_or_default())
}

/// The person's pick: a set, "none" (no trophies), or back to finding it on its own.
pub async fn set_trophy_match(
    pool: &SqlitePool,
    game_id: &str,
    pick: Option<&str>,
    automatic: bool,
    now: i64,
) -> Result<(), String> {
    if automatic {
        sqlx::query("DELETE FROM rpcs3_trophy_matches WHERE game_id=?")
            .bind(game_id)
            .execute(pool)
            .await
            .map_err(db_error)?;
        return Ok(());
    }
    if let Some(id) = pick {
        if !super::valid_trophy_set(id) {
            return Err("That is not a trophy list.".into());
        }
    }
    sqlx::query(
        "INSERT INTO rpcs3_trophy_matches(game_id,np_comm_id,method,matched_at) VALUES(?,?,?,?) \
         ON CONFLICT(game_id) DO UPDATE SET np_comm_id=excluded.np_comm_id,method=excluded.method,matched_at=excluded.matched_at",
    )
    .bind(game_id)
    .bind(pick)
    .bind(if pick.is_some() { "user" } else { "none" })
    .bind(now)
    .execute(pool)
    .await
    .map_err(db_error)?;
    Ok(())
}

/// The trophy sets RPCS3 has on this PC.
pub async fn trophy_sets(pool: &SqlitePool) -> Vec<TrophySetChoice> {
    let Some(folder) = super::settings::folder(pool, crate::extensions::service::now()).await
    else {
        return Vec::new();
    };
    tokio::task::spawn_blocking(move || {
        rpcs3::trophy_sets(&folder)
            .into_iter()
            .map(|set| TrophySetChoice {
                id: set.id,
                title: set.title,
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

impl Rpcs3TrophyProvider {
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            id: ProviderId::new(PROVIDER_ID),
            pool,
            folders: Mutex::new(HashMap::new()),
        }
    }

    /// The game folders the library knows for this game in PS3 ROM folders (their EBOOT.BIN's game).
    async fn rom_folder_copies(&self, game_id: &str) -> Vec<PathBuf> {
        sqlx::query_as::<_, (String, String)>(
            "SELECT rs.directory_path,f.relative_path FROM game_sources gs \
             JOIN rom_groups g ON g.id=gs.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id \
             JOIN rom_files f ON f.rom_group_id=g.id \
             WHERE gs.game_id=? AND gs.source_instance_id=? AND rs.platform=? LIMIT 16",
        )
        .bind(game_id)
        .bind(crate::sources::emulation::SOURCE_INSTANCE_ID)
        .bind(super::PLATFORM)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(directory, relative)| {
            // …\USRDIR\EBOOT.BIN: the game's folder is two up (PS3_GAME, or the installed game).
            let eboot = Path::new(&directory).join(relative);
            eboot.parent()?.parent().map(Path::to_path_buf)
        })
        .collect()
    }

    async fn game_title(&self, game_id: &str) -> Option<String> {
        sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await
            .ok()
            .flatten()
    }

    async fn read(&self, game: &GameIdentity) -> Result<AchievementRefreshResult, ProviderError> {
        let game_id = game.canonical_id.as_str().to_owned();
        let settings =
            super::settings::load(&self.pool)
                .await
                .map_err(|_| ProviderError::Safe {
                    code: "invalid_response",
                })?;
        if !settings.enabled {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: "RPCS3 trophies are turned off in Settings › Connected accounts.".into(),
            });
        }
        let now = crate::extensions::service::now();
        let Some(folder) = super::settings::folder(&self.pool, now).await else {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: "RPCS3 wasn't found on this PC. Choose its folder in Settings › Connected accounts.".into(),
            });
        };
        let chosen = trophy_match(&self.pool, &game_id)
            .await
            .map_err(|_| ProviderError::Safe {
                code: "invalid_response",
            })?;
        if chosen.method.as_deref() == Some("none") {
            // The person said this game has no trophies.
            return Ok(AchievementRefreshResult::Complete(AchievementSnapshot {
                definitions: Vec::new(),
                observations: Vec::new(),
                observed_at: now,
            }));
        }
        let title_ids: Vec<String> = game
            .identifier_values(TITLE_ID_NAMESPACE)
            .map(str::to_owned)
            .collect();
        let copies = self.rom_folder_copies(&game_id).await;
        let title = self.game_title(&game_id).await;
        let user_pick = (chosen.method.as_deref() == Some("user"))
            .then_some(chosen.np_comm_id)
            .flatten();
        let found = tokio::task::spawn_blocking(move || {
            let sets = rpcs3::trophy_sets(&folder);
            if let Some(pick) = user_pick {
                return sets
                    .into_iter()
                    .find(|set| set.id == pick)
                    .map(|set| (set, MatchMethod::User));
            }
            // The sets this game's own folders name (RPCS3's list, then its ROM-folder copies).
            let mut named: Vec<String> = rpcs3::games(&folder)
                .into_iter()
                .filter(|known| title_ids.contains(&known.title_id))
                .flat_map(|known| known.trophy_sets)
                .collect();
            for copy in copies {
                if let Some(game) =
                    super::game_folder(&copy).or_else(|| copy.parent().and_then(super::game_folder))
                {
                    if title_ids.is_empty() || title_ids.contains(&game.title_id) {
                        named.extend(game.trophy_sets);
                    }
                }
            }
            if let Some(set) = named
                .iter()
                .find_map(|id| sets.iter().find(|set| &set.id == id))
            {
                return Some((set.clone(), MatchMethod::TitleId));
            }
            // Last resort: exactly one set with the same game title.
            let title = normalized(title.as_deref()?);
            let mut same = sets.into_iter().filter(|set| {
                set.title.as_deref().map(normalized).as_deref() == Some(title.as_str())
            });
            let first = same.next()?;
            same.next().is_none().then_some((first, MatchMethod::Name))
        })
        .await
        .map_err(|_| ProviderError::Safe {
            code: "invalid_response",
        })?;
        let Some((set, method)) = found else {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: "RPCS3 has no trophies for this game yet. Play it once in RPCS3, or choose its trophy list.".into(),
            });
        };
        if method != MatchMethod::User {
            let _ = sqlx::query(
                "INSERT INTO rpcs3_trophy_matches(game_id,np_comm_id,method,matched_at) VALUES(?,?,?,?) \
                 ON CONFLICT(game_id) DO UPDATE SET np_comm_id=excluded.np_comm_id,method=excluded.method,matched_at=excluded.matched_at \
                 WHERE rpcs3_trophy_matches.method NOT IN ('user','none')",
            )
            .bind(&game_id)
            .bind(&set.id)
            .bind(method.text())
            .bind(now)
            .execute(&self.pool)
            .await;
        }
        let set_folder = set.folder.clone();
        let (list, states) = tokio::task::spawn_blocking(move || {
            (
                trophies::read_list(&set_folder),
                trophies::read_states(&set_folder),
            )
        })
        .await
        .map_err(|_| ProviderError::Safe {
            code: "invalid_response",
        })?;
        let Some(list) = list else {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: "RPCS3's trophy list for this game couldn't be read.".into(),
            });
        };
        if let Ok(mut folders) = self.folders.lock() {
            folders.insert(game_id.clone(), set.folder.clone());
        }
        self.keep_grades(&game_id, &list, now).await;
        let snapshot = AchievementSnapshot {
            definitions: list
                .trophies
                .iter()
                .map(|trophy| AchievementDefinition {
                    id: trophy.id.to_string(),
                    display_name: trophy.name.clone(),
                    description: trophy.detail.clone(),
                    hidden: trophy.hidden,
                    icon_url: None,
                    icon_locked_url: None,
                    global_percent: None,
                })
                .collect(),
            observations: list
                .trophies
                .iter()
                .map(|trophy| {
                    let state = states.get(&trophy.id).copied();
                    AchievementObservation {
                        id: trophy.id.to_string(),
                        state: if state.is_some_and(|state| state.unlocked) {
                            AchievementUnlockState::Unlocked
                        } else {
                            AchievementUnlockState::Locked
                        },
                        unlocked_at: state.and_then(|state| state.unlocked_at),
                        progress: None,
                    }
                })
                .collect(),
            observed_at: now,
        };
        Ok(AchievementRefreshResult::Complete(snapshot))
    }

    /// Each trophy's grade, beside the list (this provider's rows only).
    async fn keep_grades(&self, game_id: &str, list: &trophies::TrophyList, now: i64) {
        let Ok(mut tx) = self.pool.begin().await else {
            return;
        };
        let _ =
            sqlx::query("DELETE FROM achievement_item_extras WHERE game_id=? AND provider_id=?")
                .bind(game_id)
                .bind(PROVIDER_ID)
                .execute(&mut *tx)
                .await;
        for trophy in &list.trophies {
            let Some(grade) = trophy.grade else {
                continue;
            };
            let _ = sqlx::query(
                "INSERT INTO achievement_item_extras(game_id,provider_id,achievement_id,grade,points,hardcore_unlocked_at,observed_at) VALUES(?,?,?,?,NULL,NULL,?)",
            )
            .bind(game_id)
            .bind(PROVIDER_ID)
            .bind(trophy.id.to_string())
            .bind(grade.as_str())
            .bind(now)
            .execute(&mut *tx)
            .await;
        }
        let _ = tx.commit().await;
    }
}

#[async_trait]
impl AchievementProvider for Rpcs3TrophyProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "RPCS3"
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        let settings =
            super::settings::load(&self.pool)
                .await
                .map_err(|_| ProviderError::Safe {
                    code: "invalid_response",
                })?;
        if !settings.enabled {
            return Ok(Availability::Unavailable {
                reason: "RPCS3 trophies are turned off in Settings › Connected accounts.".into(),
            });
        }
        Ok(
            match super::settings::folder(&self.pool, crate::extensions::service::now()).await {
                Some(_) => Availability::Available,
                None => Availability::Unavailable {
                    reason: "RPCS3 wasn't found on this PC. Choose its folder in Settings › Connected accounts.".into(),
                },
            },
        )
    }

    /// PS3 games: from RPCS3's own list, or a PS3 ROM folder (both report the title id).
    fn supports(&self, game: &GameIdentity) -> bool {
        game.identifier_values(TITLE_ID_NAMESPACE).next().is_some()
            || game.sources.iter().any(|source| {
                source.source_instance_id.as_str() == super::library::SOURCE_INSTANCE_ID
            })
    }

    fn own_source(&self, game: &GameIdentity) -> bool {
        self.supports(game)
    }

    fn badge(&self) -> &str {
        "RPCS3"
    }

    fn local_icon(&self, game_id: &str, achievement_id: &str) -> Option<PathBuf> {
        let id: u32 = achievement_id.parse().ok()?;
        let folder = self.folders.lock().ok()?.get(game_id)?.clone();
        Some(folder.join(format!("TROP{id:03}.PNG")))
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
