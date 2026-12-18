//! Steam achievements without a key, from this PC: what the achievements are comes from Steam's own
//! `UserGameStatsSchema_<appid>.bin`, which are unlocked (and when) from `UserGameStats_<account>_<appid>.bin`
//! (both read only, see `sources::steam::stats`), the icons from Steam's public image host through the
//! checked image fetch, and "how many players have it" from Steam's public
//! `GetGlobalAchievementPercentagesForApp` (no key), kept seven days. The public figure is never asked
//! while a game runs; the local files are only read.

use std::{collections::BTreeMap, future::Future, pin::Pin, sync::Arc};

use async_trait::async_trait;
use sqlx::SqlitePool;

use crate::{
    domain::{
        Achievement, AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult,
        AchievementSnapshot, AchievementUnlockState, Availability, GameIdentity, ProviderError,
        ProviderId,
    },
    plugins::AchievementProvider,
    sources::steam::{
        stats::{parse_schema, parse_user_stats},
        LocalSteamScanner,
    },
};

use super::{
    failure,
    http::ProviderHttp,
    steam_achievements::{global_percentages_at, steam_app_id},
};

pub const PROVIDER_ID: &str = "steam-local-achievements";
const GLOBAL_ENDPOINT: &str =
    "https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/";
const ICON_BASE: &str = "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps";
pub const RARITY_TTL_MS: i64 = 7 * 24 * 3_600_000;
const NO_FILES: &str = "Steam has not listed this game's achievements on this PC yet. Start the game once from Steam, then refresh.";
const NO_ACHIEVEMENTS: &str = "This game has no achievements on Steam.";
/// Steam's file is there but could not be read (damaged, or a format this version does not know).
pub const UNREADABLE: &str = "Couldn't read Steam's achievement file for this game.";

/// Whether a game is running right now (asked before the public figures are fetched).
pub type GameRunning = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

pub struct SteamLocalAchievementProvider {
    id: ProviderId,
    scanner: LocalSteamScanner,
    pool: SqlitePool,
    http: ProviderHttp,
    rarity_endpoint: String,
    language: String,
    running: GameRunning,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// With a Steam key, the account whose SteamID matches it is read.
    settings: Option<crate::application::SteamSettingsService>,
}

impl SteamLocalAchievementProvider {
    pub fn new(
        pool: SqlitePool,
        scanner: LocalSteamScanner,
        language: &str,
        running: GameRunning,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Result<Self, ProviderError> {
        Self::with_endpoint(
            pool,
            scanner,
            language,
            running,
            now,
            GLOBAL_ENDPOINT.to_owned(),
        )
    }

    pub fn with_endpoint(
        pool: SqlitePool,
        scanner: LocalSteamScanner,
        language: &str,
        running: GameRunning,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
        rarity_endpoint: String,
    ) -> Result<Self, ProviderError> {
        Ok(Self {
            id: PROVIDER_ID.into(),
            scanner,
            pool,
            http: ProviderHttp::new()?,
            rarity_endpoint,
            language: language.to_owned(),
            running,
            now,
            settings: None,
        })
    }

    /// Reads the account that matches the Steam key, when one is set.
    pub fn with_steam_settings(
        mut self,
        settings: crate::application::SteamSettingsService,
    ) -> Self {
        self.settings = Some(settings);
        self
    }

    /// Whose files are read: the account of the Steam key, else the account chosen in Settings, else
    /// (none) the most recent login.
    async fn account(&self) -> Option<u64> {
        let keyed = self
            .settings
            .as_ref()
            .and_then(|settings| settings.credentials().ok().flatten())
            .and_then(|credentials| credentials.steam_id().trim().parse::<u64>().ok())
            .and_then(|id| id.checked_sub(crate::sources::steam::STEAM_ID64_BASE))
            .filter(|account| *account > 0);
        if keyed.is_some() {
            return keyed;
        }
        sqlx::query_scalar::<_, Option<i64>>(
            "SELECT steam_account_id FROM achievement_settings WHERE singleton=1",
        )
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten()
        .flatten()
        .and_then(|id| u64::try_from(id).ok())
    }

    /// Steam's public unlock percentages by achievement name: the kept copy while it is fresh, else the
    /// public page (never while a game runs), else whatever was kept before, else nothing.
    async fn rarity(&self, app_id: u32) -> BTreeMap<String, f64> {
        let key = app_id.to_string();
        let kept: Option<(String, i64)> = sqlx::query_as(
            "SELECT payload_json, fetched_at FROM achievement_rarity_cache WHERE app_id=?",
        )
        .bind(&key)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten();
        let parse = |payload: &str| {
            serde_json::from_str::<BTreeMap<String, f64>>(payload)
                .ok()
                .map(|map| {
                    map.into_iter()
                        .filter(|(_, p)| p.is_finite() && (0.0..=100.0).contains(p))
                        .collect::<BTreeMap<_, _>>()
                })
        };
        let now = (self.now)();
        if let Some((payload, fetched_at)) = &kept {
            if now.saturating_sub(*fetched_at) < RARITY_TTL_MS {
                if let Some(map) = parse(payload) {
                    return map;
                }
            }
        }
        let stale = || {
            kept.as_ref()
                .and_then(|(payload, _)| parse(payload))
                .unwrap_or_default()
        };
        if (self.running)().await {
            return stale();
        }
        let Ok(url) =
            reqwest::Url::parse_with_params(&self.rarity_endpoint, &[("gameid", key.as_str())])
        else {
            return stale();
        };
        let Ok(map) = global_percentages_at(&self.http, url).await else {
            return stale();
        };
        if let Ok(payload) = serde_json::to_string(&map) {
            let _ = sqlx::query(
                "INSERT INTO achievement_rarity_cache(app_id,payload_json,fetched_at) VALUES(?,?,?) \
                 ON CONFLICT(app_id) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at",
            )
            .bind(&key)
            .bind(payload)
            .bind(now)
            .execute(&self.pool)
            .await;
        }
        map
    }
}

#[async_trait]
impl AchievementProvider for SteamLocalAchievementProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "Steam (on this PC)"
    }

    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Official
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        let found = self
            .scanner
            .resolve_root()
            .is_ok_and(|root| root.join("appcache").join("stats").is_dir());
        Ok(if found {
            Availability::Available
        } else {
            Availability::Unavailable {
                reason: "Steam was not found on this PC.".into(),
            }
        })
    }

    fn tick_scope(&self) -> &str {
        ""
    }
    fn badge(&self) -> &str {
        "STEAM"
    }
    fn supports(&self, game: &GameIdentity) -> bool {
        steam_app_id(game).is_some()
    }

    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        let context = AchievementRefreshContext::new(Default::default());
        Ok(match self.refresh(game, &context).await? {
            AchievementRefreshResult::Complete(snapshot) => {
                AchievementFetchResult::Complete(legacy(snapshot))
            }
            AchievementRefreshResult::Incomplete { snapshot, reason } => {
                AchievementFetchResult::Incomplete {
                    achievements: legacy(snapshot),
                    reason,
                }
            }
            AchievementRefreshResult::Unavailable { reason } => {
                AchievementFetchResult::Unavailable { reason }
            }
            AchievementRefreshResult::Unsupported => AchievementFetchResult::Unsupported,
        })
    }

    async fn refresh(
        &self,
        game: &GameIdentity,
        context: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        let app_id = steam_app_id(game).ok_or(failure("unsupported_game"))?;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        let scanner = self.scanner.clone();
        let account = self.account().await;
        let (files, read_for) = tokio::task::spawn_blocking(move || {
            let read_for = account.or_else(|| {
                scanner
                    .login_accounts()
                    .first()
                    .map(|login| login.account_id)
            });
            (scanner.achievement_files_for(app_id, account), read_for)
        })
        .await
        .map_err(|_| failure("provider_unavailable"))?;
        let files = files.map_err(|_| failure("provider_unavailable"))?;
        // Another account than last time: what was read before is not this person's.
        if let Some(read_for) = read_for {
            crate::persistence::achievement_tracking::AchievementTracking::new(self.pool.clone())
                .note_files_account(PROVIDER_ID, read_for, (self.now)())
                .await
                .map_err(|_| failure("provider_unavailable"))?;
        }
        let Some(schema_bytes) = files.schema else {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: NO_FILES.into(),
            });
        };
        let schema = match parse_schema(&schema_bytes, &self.language) {
            Ok(schema) => schema,
            Err(error) => {
                tracing::warn!(event = "steam_achievement_file_unreadable", app_id, file = "schema", error = ?error, "Steam's achievement schema file could not be read");
                return Ok(AchievementRefreshResult::Unavailable {
                    reason: UNREADABLE.into(),
                });
            }
        };
        if schema.achievements.is_empty() {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: NO_ACHIEVEMENTS.into(),
            });
        }
        // A missing progress file is "nothing saved yet"; one that is there but unreadable is an error.
        let user = match files.user.as_deref().map(parse_user_stats) {
            None => None,
            Some(Ok(stats)) => Some(stats),
            Some(Err(error)) => {
                tracing::warn!(event = "steam_achievement_file_unreadable", app_id, file = "user_stats", error = ?error, "Steam's achievement progress file could not be read");
                return Ok(AchievementRefreshResult::Unavailable {
                    reason: UNREADABLE.into(),
                });
            }
        };
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        let rarity = self.rarity(app_id).await;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        let icon =
            |name: &Option<String>| name.as_ref().map(|n| format!("{ICON_BASE}/{app_id}/{n}"));
        let mut definitions = Vec::with_capacity(schema.achievements.len());
        let mut observations = Vec::with_capacity(schema.achievements.len());
        for achievement in &schema.achievements {
            definitions.push(AchievementDefinition {
                id: achievement.api_name.clone(),
                display_name: achievement.display_name.clone(),
                description: achievement.description.clone(),
                hidden: achievement.hidden,
                icon_url: icon(&achievement.icon),
                icon_locked_url: icon(&achievement.icon_gray),
                global_percent: rarity.get(&achievement.api_name).copied(),
            });
            let unlocked = user.as_ref().is_some_and(|stats| {
                stats
                    .values
                    .get(&achievement.stat_id)
                    .is_some_and(|data| (*data as u32) >> achievement.bit & 1 == 1)
            });
            let unlocked_at = unlocked
                .then(|| {
                    user.as_ref()?
                        .times
                        .get(&(achievement.stat_id, achievement.bit))
                        .copied()
                        .filter(|t| *t > 0)
                        .map(|t| i64::from(t) * 1000)
                })
                .flatten();
            let progress = (!unlocked)
                .then(|| {
                    let spec = achievement.progress.as_ref()?;
                    let stat_id = schema.stat_ids.get(&spec.stat_name)?;
                    let value = *user.as_ref()?.values.get(stat_id)? as f64;
                    let target = spec.max - spec.min;
                    let current = (value - spec.min).clamp(0.0, target);
                    (target > 0.0).then_some((current, target))
                })
                .flatten();
            observations.push(AchievementObservation {
                id: achievement.api_name.clone(),
                state: if unlocked {
                    AchievementUnlockState::Unlocked
                } else {
                    AchievementUnlockState::Locked
                },
                unlocked_at,
                progress,
            });
        }
        let snapshot = AchievementSnapshot {
            definitions,
            observations,
            observed_at: (self.now)(),
        };
        Ok(if user.is_some() {
            AchievementRefreshResult::Complete(snapshot)
        } else {
            AchievementRefreshResult::Incomplete {
                snapshot,
                reason: "Steam has not saved your progress for this game on this PC yet, so everything shows as locked.".into(),
            }
        })
    }
}

fn legacy(snapshot: AchievementSnapshot) -> Vec<Achievement> {
    let states: BTreeMap<_, _> = snapshot
        .observations
        .into_iter()
        .map(|observation| (observation.id, observation.state))
        .collect();
    snapshot
        .definitions
        .into_iter()
        .map(|definition| Achievement {
            unlocked: states.get(&definition.id) == Some(&AchievementUnlockState::Unlocked),
            provider_achievement_id: definition.id,
            name: definition.display_name,
        })
        .collect()
}
