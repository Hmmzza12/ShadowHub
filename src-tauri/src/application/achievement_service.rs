use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tokio::sync::{Mutex, Semaphore};

use crate::{
    domain::{
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult, Availability,
        GameIdentity, ProviderError, ProviderId,
    },
    infrastructure::artwork::ArtworkCache,
    persistence::{
        achievement_tracking::{
            AchievementTracking, CustomAchievement, CustomInput, SummarySource, TickSource,
        },
        achievements::{AchievementItemView, AchievementStore, AchievementSyncView},
    },
    plugins::{AchievementProvider, AchievementProviderRegistry},
    providers::{steam_achievements, steam_local_achievements, steam_public_list},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AchievementProviderOption {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub availability: String,
    pub message: String,
    pub cached: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AchievementDetails {
    pub game_id: String,
    pub selection_mode: String,
    pub provider_id: Option<String>,
    pub provider_name: Option<String>,
    pub provider_kind: Option<String>,
    pub providers: Vec<AchievementProviderOption>,
    pub sync: Option<AchievementSyncView>,
    pub total: usize,
    pub unlocked: usize,
    pub completion_percent: Option<f64>,
    pub items: Vec<AchievementItemView>,
    pub message: String,
    /// "provider" (a library game's own list), "synced" (a Store match whose unlocks come from Steam),
    /// "manual" (an official list the person ticks), "custom" (their own achievements) or "none".
    pub mode: String,
    /// The Steam app the game is, and whether it is in a Steam library (else a Store match).
    pub steam_app_id: Option<u32>,
    pub in_steam_library: bool,
    /// A Steam key and SteamID are set.
    pub steam_key: bool,
    /// The person may tick achievements here (manual or custom mode).
    pub can_tick: bool,
    /// The person's own achievements, in their order (custom mode), for the editor.
    pub customs: Vec<CustomAchievement>,
}

/// One unlock announced with a toast (official evidence only: manual ticks are announced by the page).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockedAchievement {
    pub id: String,
    pub name: String,
    pub global_percent: Option<f64>,
    pub icon_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockNotice {
    pub game_id: String,
    pub game_title: String,
    pub items: Vec<UnlockedAchievement>,
}

/// What one background pass of the key-based Steam provider did.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KeyedPass {
    /// A game was read; the next comes shortly.
    Worked,
    /// Nothing is due, or no key is set.
    Idle,
    /// Steam asked to slow down: wait longer before the next.
    RateLimited,
}

/// Makes sure it is known whether a Steam app is a DLC, and of which game.
pub type LearnFullGame = Arc<
    dyn Fn(u32) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> + Send + Sync,
>;

type RefreshKey = (String, String);
type RefreshJobs = BTreeMap<RefreshKey, Arc<AtomicBool>>;

#[derive(Clone)]
pub struct AchievementService {
    store: AchievementStore,
    tracking: AchievementTracking,
    cache: ArtworkCache,
    registry: Arc<AchievementProviderRegistry>,
    jobs: Arc<Mutex<RefreshJobs>>,
    slots: Arc<Semaphore>,
    /// Asked before each icon is fetched: icons wait while a game runs.
    playing: Option<crate::providers::steam_local_achievements::GameRunning>,
    /// Asked before a matched game is read, so a DLC gets its full game's achievements.
    full_game: Option<LearnFullGame>,
    /// Unlocks found by a refresh, waiting for the page to show them.
    unlocks: Arc<std::sync::Mutex<Vec<UnlockNotice>>>,
}

struct ProviderState {
    provider: Arc<dyn AchievementProvider>,
    option: AchievementProviderOption,
    available: bool,
}

/// A provider and what it has for the game, for choosing which list to show.
struct Candidate<'a> {
    state: &'a ProviderState,
    items: Vec<AchievementItemView>,
    sync: Option<AchievementSyncView>,
}

const NOT_STORED: &str =
    "The achievement list was received but could not be saved. Try again later.";
const KEYED: &str = steam_achievements::PROVIDER_ID;
/// An unlock older than this is not news: it is recorded without a toast.
const ANNOUNCE_WITHIN_MS: i64 = 7 * 24 * 3_600_000;
const LOCAL_STEAM: &str = steam_local_achievements::PROVIDER_ID;
/// Steam's public list through SHADOW HUB's Cloud: what can be unlocked, never what is.
const PUBLIC_STEAM: &str = steam_public_list::PROVIDER_ID;

impl AchievementService {
    pub async fn new(
        store: AchievementStore,
        cache: ArtworkCache,
        registry: Arc<AchievementProviderRegistry>,
    ) -> Result<Self, String> {
        let now = now_ms()?;
        for provider in registry.list() {
            store
                .register_provider(
                    provider.id().as_str(),
                    provider.display_name(),
                    provider.kind(),
                    now,
                )
                .await?;
        }
        Ok(Self {
            tracking: AchievementTracking::new(store.pool().clone()),
            store,
            cache,
            registry,
            jobs: Arc::new(Mutex::new(BTreeMap::new())),
            slots: Arc::new(Semaphore::new(2)),
            playing: None,
            full_game: None,
            unlocks: Arc::new(std::sync::Mutex::new(Vec::new())),
        })
    }

    /// Lets a game matched to a DLC find its full game.
    pub fn with_full_game(mut self, learn: LearnFullGame) -> Self {
        self.full_game = Some(learn);
        self
    }

    /// Icons are only fetched while no game runs.
    pub fn with_game_running(
        mut self,
        playing: crate::providers::steam_local_achievements::GameRunning,
    ) -> Self {
        self.playing = Some(playing);
        self
    }

    pub fn tracking(&self) -> &AchievementTracking {
        &self.tracking
    }

    pub async fn details(&self, game_id: &str) -> Result<AchievementDetails, String> {
        let identity = self.store.game_identity(game_id).await?;
        let preference = self.store.preference(game_id).await?;
        let states = self.provider_states(&identity).await?;
        let steam_key = states
            .iter()
            .any(|state| state.provider.id().as_str() == KEYED && state.available);
        let steam_app_id = identity.steam_app.map(|app| app.app_id);
        let in_steam_library = identity.steam_app.is_some_and(|app| app.in_library);
        let providers: Vec<_> = states.iter().map(|state| state.option.clone()).collect();

        // The person's own achievements win: they chose to make them for this game.
        let customs = self.tracking.customs(game_id).await?;
        if !customs.is_empty() {
            let items: Vec<_> = customs.iter().map(custom_item).collect();
            let unlocked = items.iter().filter(|item| item.state == "unlocked").count();
            self.tracking
                .set_summary(
                    game_id,
                    SummarySource::Custom,
                    items.len(),
                    unlocked,
                    now_ms()?,
                )
                .await?;
            return Ok(AchievementDetails {
                game_id: game_id.into(),
                selection_mode: "auto".into(),
                provider_id: None,
                provider_name: Some("Custom".into()),
                provider_kind: None,
                providers,
                sync: None,
                total: items.len(),
                unlocked,
                completion_percent: percent(unlocked, items.len()),
                items,
                message: "Your own achievements. Tick one when you get it.".into(),
                mode: "custom".into(),
                steam_app_id,
                in_steam_library,
                steam_key,
                can_tick: true,
                customs,
            });
        }

        let explicit = preference.is_some();
        let candidates = self.candidates(game_id, &states).await?;
        let chosen = choose(&candidates, preference.as_deref());
        let Some(chosen) = chosen else {
            self.tracking.clear_summary(game_id).await?;
            let message = if steam_app_id.is_some() && !in_steam_library && !steam_key {
                "Add your Steam API key in Settings to load this game's official achievement list."
            } else {
                "Achievements are not available for this game's sources."
            };
            return Ok(AchievementDetails {
                game_id: game_id.into(),
                selection_mode: if explicit { "explicit" } else { "auto" }.into(),
                provider_id: None,
                provider_name: None,
                provider_kind: None,
                providers,
                sync: None,
                total: 0,
                unlocked: 0,
                completion_percent: None,
                items: Vec::new(),
                message: message.into(),
                mode: "none".into(),
                steam_app_id,
                in_steam_library,
                steam_key,
                can_tick: false,
                customs: Vec::new(),
            });
        };
        let state = chosen.state;
        let id = state.provider.id().as_str();
        let mut items = chosen.items.clone();
        // The key-based list is the main one; the local files fill in unlock times it lacks, and an
        // unlock Steam's own files already show (the Web API is a little behind) counts too.
        if id == KEYED {
            if let Some(local) = candidates
                .iter()
                .find(|c| c.state.provider.id().as_str() == LOCAL_STEAM)
            {
                merge_local(&mut items, &local.items);
            }
        }
        // A game matched to Steam is synced only when the person's key reads it on their account and finds unlocks
        // there. Steam's files on this PC prove nothing: Steam keeps them for games that are not in the library
        // too, and counting those as synced left nothing to tick. What they do have unlocked stays official.
        let on_account = id == KEYED
            && chosen
                .sync
                .as_ref()
                .is_some_and(|sync| sync.completeness == "complete")
            && chosen.items.iter().any(|item| item.state == "unlocked");
        let mode = match identity.steam_app {
            Some(app) if !app.in_library && is_steam(id) => {
                if on_account {
                    "synced"
                } else {
                    "manual"
                }
            }
            _ => "provider",
        };
        // Ticks the person made count in every mode, next to Steam's own unlocks: the first unlock Steam
        // reports, or a merge with the game's Steam copy, must never take one away. Where Steam has the
        // same achievement its unlock is shown; the tick is kept, and gives the date when Steam has none.
        let ticks = if is_steam(id) {
            self.tracking.unlocks(game_id, TickSource::Manual).await?
        } else {
            BTreeMap::new()
        };
        for item in &mut items {
            let tick = ticks.get(&item.id).copied();
            if item.state == "unlocked" {
                if mode != "manual" && item.unlocked_at.is_none() {
                    item.unlocked_at = tick;
                }
            } else if let Some(at) = tick {
                item.state = "unlocked".into();
                item.evidence_kind = "manual".into();
                item.unlocked_at = Some(at);
            } else if mode == "manual" {
                item.state = "locked".into();
            }
        }
        // A game matched to Steam can always be ticked. One in the Steam library only where the person
        // already ticked something (before a merge), so it can be corrected.
        let can_tick = is_steam(id)
            && !items.is_empty()
            && (identity.steam_app.is_some_and(|app| !app.in_library)
                || items.iter().any(|item| item.evidence_kind == "manual"));
        let message = if !state.available && items.is_empty() {
            state.option.message.clone()
        } else if !state.available {
            format!("{} Showing the last cached result.", state.option.message)
        } else if items.is_empty() {
            "No cached achievements yet. Refresh to check this provider.".into()
        } else if mode == "manual" {
            if steam_key {
                "Steam doesn't list this game on your account, so tick the achievements you have yourself."
                    .into()
            } else {
                "Tick the achievements you have yourself. With your Steam key in Settings they can sync when you own the game on Steam."
                    .into()
            }
        } else if can_tick {
            "Steam's unlocks are added on their own. What you ticked yourself stays, and you can tick what Steam doesn't show."
                .into()
        } else {
            "Cached achievements are available offline.".into()
        };
        let total = items.len();
        let unlocked = items.iter().filter(|item| item.state == "unlocked").count();
        if total > 0 {
            // Marked "Manual" as soon as a tick counts, or while there is nothing from Steam itself.
            let by_hand = items.iter().any(|item| item.evidence_kind == "manual");
            let source = if by_hand || (mode == "manual" && unlocked == 0) {
                SummarySource::Manual
            } else if state.provider.kind() == AchievementProviderKind::Local {
                SummarySource::Local
            } else {
                SummarySource::Official
            };
            self.tracking
                .set_summary(game_id, source, total, unlocked, now_ms()?)
                .await?;
        } else {
            self.tracking.clear_summary(game_id).await?;
        }
        Ok(AchievementDetails {
            game_id: game_id.into(),
            selection_mode: if explicit { "explicit" } else { "auto" }.into(),
            provider_id: Some(id.to_owned()),
            provider_name: Some(state.provider.display_name().to_owned()),
            provider_kind: Some(kind_text(state.provider.kind()).to_owned()),
            providers,
            sync: chosen.sync.clone(),
            total,
            unlocked,
            completion_percent: percent(unlocked, total),
            items,
            message,
            mode: mode.into(),
            steam_app_id,
            in_steam_library,
            steam_key,
            can_tick,
            customs: Vec::new(),
        })
    }

    async fn candidates<'a>(
        &self,
        game_id: &str,
        states: &'a [ProviderState],
    ) -> Result<Vec<Candidate<'a>>, String> {
        let mut out = Vec::with_capacity(states.len());
        for state in states {
            let id = state.provider.id().as_str();
            out.push(Candidate {
                state,
                items: self.store.items(game_id, id).await?,
                sync: self.store.sync_view(game_id, id).await?,
            });
        }
        Ok(out)
    }

    pub async fn set_preference(
        &self,
        game_id: &str,
        provider_id: Option<&str>,
    ) -> Result<AchievementDetails, String> {
        let identity = self.store.game_identity(game_id).await?;
        if let Some(provider_id) = provider_id {
            let provider = self
                .registry
                .get(&ProviderId::new(provider_id))
                .ok_or("Achievement provider is unavailable.")?;
            if !provider.supports(&identity) {
                return Err("That provider does not support this game.".into());
            }
        }
        self.store
            .set_preference(game_id, provider_id, now_ms()?)
            .await?;
        self.details(game_id).await
    }

    /// Reads a game's achievements again. With no provider named: the Steam key's list when a key is
    /// set (falling back to Steam's own files on this PC when Steam would not answer for this account),
    /// else the provider the game shows.
    pub async fn refresh(
        &self,
        game_id: &str,
        requested_provider: Option<&str>,
    ) -> Result<AchievementDetails, String> {
        let mut identity = self.store.game_identity(game_id).await?;
        if let (Some(learn), Some(false)) = (
            &self.full_game,
            identity.steam_app.as_ref().map(|app| app.in_library),
        ) {
            if let Some(app_id) = self.store.matched_app(game_id).await? {
                learn(app_id).await;
                identity = self.store.game_identity(game_id).await?;
            }
        }
        let states = self.provider_states(&identity).await?;
        if let Some(id) = requested_provider {
            let state = states
                .iter()
                .find(|state| state.provider.id().as_str() == id)
                .ok_or("That provider does not support this game.")?;
            self.refresh_one(game_id, identity, state).await?;
            return self.details(game_id).await;
        }
        let preference = self.store.preference(game_id).await?;
        if let Some(id) = preference.as_deref() {
            let state = states
                .iter()
                .find(|state| state.provider.id().as_str() == id)
                .ok_or("No achievement provider supports this game.")?;
            self.refresh_one(game_id, identity, state).await?;
            return self.details(game_id).await;
        }
        let keyed = states
            .iter()
            .find(|state| state.provider.id().as_str() == KEYED && state.available);
        let local = states
            .iter()
            .find(|state| state.provider.id().as_str() == LOCAL_STEAM && state.available);
        let public = states
            .iter()
            .find(|state| state.provider.id().as_str() == PUBLIC_STEAM && state.available);
        if let Some(keyed) = keyed {
            let result = self.refresh_one(game_id, identity.clone(), keyed).await;
            let complete = self
                .store
                .sync_view(game_id, KEYED)
                .await?
                .is_some_and(|sync| sync.completeness == "complete");
            // A private profile, a game not on the account, no network or a rate limit: Steam's own
            // files on this PC are read too, and shown when they have more.
            if !complete {
                let mut read = result.is_ok();
                if let Some(local) = local {
                    read |= self
                        .refresh_one(game_id, identity.clone(), local)
                        .await
                        .is_ok();
                }
                // Neither has a list (a rejected key, Steam unreachable): the public one still may.
                if let Some(public) = public {
                    if !self.has_list(game_id, &[KEYED, LOCAL_STEAM]).await? {
                        read |= self.refresh_one(game_id, identity, public).await.is_ok();
                    }
                }
                if !read {
                    result?;
                }
                return self.details(game_id).await;
            }
            result?;
            return self.details(game_id).await;
        }
        // No key. Steam's own files on this PC know the person's unlocks, so they come first; a game
        // they have nothing for gets Steam's public list.
        if let Some(public) = public {
            if let Some(local) = local {
                let read = self.refresh_one(game_id, identity.clone(), local).await;
                if self.has_list(game_id, &[LOCAL_STEAM]).await? {
                    read?;
                    return self.details(game_id).await;
                }
            }
            self.refresh_one(game_id, identity, public).await?;
            return self.details(game_id).await;
        }
        let candidates = self.candidates(game_id, &states).await?;
        let target = choose(&candidates, None)
            .map(|chosen| chosen.state)
            .ok_or("No achievement provider supports this game.")?;
        self.refresh_one(game_id, identity, target).await?;
        self.details(game_id).await
    }

    /// Whether any of these providers has achievements for the game.
    async fn has_list(&self, game_id: &str, providers: &[&str]) -> Result<bool, String> {
        for provider in providers {
            if !self.store.items(game_id, provider).await?.is_empty() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    async fn refresh_one(
        &self,
        game_id: &str,
        identity: GameIdentity,
        state: &ProviderState,
    ) -> Result<(), String> {
        let provider = state.provider.clone();
        let provider_id = provider.id().as_str().to_owned();
        let key = (game_id.to_owned(), provider_id.clone());
        let cancellation = Arc::new(AtomicBool::new(false));
        {
            let mut jobs = self.jobs.lock().await;
            if jobs.insert(key.clone(), cancellation.clone()).is_some() {
                return Err("This achievement refresh is already running.".into());
            }
        }
        let result = self
            .run_refresh(game_id, identity, provider, state.available, cancellation)
            .await;
        self.jobs.lock().await.remove(&key);
        result
    }

    /// Unlocks found since the page last asked (each announced once).
    pub fn take_unlocks(&self) -> Vec<UnlockNotice> {
        self.unlocks
            .lock()
            .map(|mut pending| std::mem::take(&mut *pending))
            .unwrap_or_default()
    }

    /// After a snapshot is stored: unlocks never announced before are queued for a toast. A game read
    /// for the first time only records what it has (no toast flood for old unlocks).
    async fn announce(
        &self,
        game_id: &str,
        provider_id: &str,
        seen_before: bool,
        snapshot: &crate::domain::AchievementSnapshot,
    ) -> Result<(), String> {
        let unlocked: Vec<String> = snapshot
            .observations
            .iter()
            .filter(|o| o.state == crate::domain::AchievementUnlockState::Unlocked)
            .map(|o| o.id.clone())
            .collect();
        if unlocked.is_empty() {
            return Ok(());
        }
        let fresh = self
            .tracking
            .record_notices(game_id, &unlocked, now_ms()?)
            .await?;
        if !seen_before || fresh.is_empty() {
            return Ok(());
        }
        let fresh: BTreeSet<_> = fresh.into_iter().collect();
        // Only news is announced: not an unlock from long ago that this PC sees for the first time
        // (another account, a game that starts to sync), nor one the person already ticked.
        let ticked = self.tracking.unlocks(game_id, TickSource::Manual).await?;
        let recent = now_ms()?.saturating_sub(ANNOUNCE_WITHIN_MS);
        let stored = self.store.items(game_id, provider_id).await?;
        let items: Vec<_> = stored
            .into_iter()
            .filter(|item| {
                fresh.contains(&item.id)
                    && !ticked.contains_key(&item.id)
                    && item.unlocked_at.is_none_or(|at| at >= recent)
            })
            .map(|item| UnlockedAchievement {
                id: item.id,
                name: item.name,
                global_percent: item.global_percent,
                icon_path: item.icon_path,
            })
            .collect();
        if items.is_empty() {
            return Ok(());
        }
        let game_title = self.store.game_title(game_id).await?;
        if let Ok(mut pending) = self.unlocks.lock() {
            if pending.len() < 200 {
                pending.push(UnlockNotice {
                    game_id: game_id.to_owned(),
                    game_title,
                    items,
                });
            }
        }
        crate::events::notify("achievements");
        Ok(())
    }

    /// Ticks or unticks one achievement by hand (where `can_tick` says so), with an optional date.
    pub async fn tick(
        &self,
        game_id: &str,
        achievement_id: &str,
        unlocked: bool,
        at: Option<i64>,
    ) -> Result<AchievementDetails, String> {
        let details = self.details(game_id).await?;
        let source = match details.mode.as_str() {
            "custom" => TickSource::Custom,
            _ if details.can_tick => {
                match details.items.iter().find(|item| item.id == achievement_id) {
                    None => return Err("That achievement was not found.".into()),
                    Some(item) if item.state == "unlocked" && item.evidence_kind != "manual" => {
                        return Err("Steam already lists that one as unlocked.".into())
                    }
                    Some(_) => {}
                }
                TickSource::Manual
            }
            _ => {
                return Err(
                    "These achievements come from Steam and can't be ticked by hand.".into(),
                )
            }
        };
        self.tracking
            .set_unlock(game_id, source, achievement_id, unlocked, at, now_ms()?)
            .await?;
        self.details(game_id).await
    }

    pub async fn create_custom(
        &self,
        game_id: &str,
        input: CustomInput,
    ) -> Result<AchievementDetails, String> {
        self.check_icon(&input)?;
        self.tracking
            .create_custom(game_id, &input, now_ms()?)
            .await?;
        self.details(game_id).await
    }

    pub async fn update_custom(
        &self,
        game_id: &str,
        achievement_id: &str,
        input: CustomInput,
    ) -> Result<AchievementDetails, String> {
        self.check_icon(&input)?;
        self.tracking
            .update_custom(game_id, achievement_id, &input, now_ms()?)
            .await?;
        self.details(game_id).await
    }

    pub async fn delete_custom(
        &self,
        game_id: &str,
        achievement_id: &str,
    ) -> Result<AchievementDetails, String> {
        self.tracking.delete_custom(game_id, achievement_id).await?;
        self.details(game_id).await
    }

    pub async fn reorder_custom(
        &self,
        game_id: &str,
        order: &[String],
    ) -> Result<AchievementDetails, String> {
        self.tracking
            .reorder_custom(game_id, order, now_ms()?)
            .await?;
        self.details(game_id).await
    }

    /// A picture file the person chose for a custom achievement: checked, converted and kept in the
    /// picture cache. Returns its reference for `icon_ref`.
    pub async fn store_custom_icon(&self, path: &std::path::Path) -> Result<String, String> {
        let file = path.to_path_buf();
        let bytes = tokio::task::spawn_blocking(move || {
            crate::application::manual_games::read_cover(&file)
        })
        .await
        .map_err(|_| "This image could not be opened.".to_owned())??;
        self.cache.store_converted(bytes)
    }

    fn check_icon(&self, input: &CustomInput) -> Result<(), String> {
        if input.icon_kind == "file"
            && !input
                .icon_ref
                .as_deref()
                .is_some_and(|path| self.cache.exists(path))
        {
            return Err("That picture could not be used.".into());
        }
        Ok(())
    }

    async fn run_refresh(
        &self,
        game_id: &str,
        identity: GameIdentity,
        provider: Arc<dyn AchievementProvider>,
        available: bool,
        cancellation: Arc<AtomicBool>,
    ) -> Result<(), String> {
        let provider_id = provider.id().as_str();
        if !available {
            self.store
                .finish_without_snapshot(
                    game_id,
                    provider_id,
                    "unavailable",
                    Some("provider_unavailable"),
                    Some("The selected provider is unavailable or requires configuration."),
                    now_ms()?,
                )
                .await?;
            return Err("The selected provider is unavailable or requires configuration.".into());
        }
        let permit = self.slots.clone().acquire_owned();
        tokio::pin!(permit);
        let _permit = tokio::select! {
            permit = &mut permit => permit.map_err(|_| "Achievement refresh is shutting down.")?,
            () = wait_for_cancellation(cancellation.clone()) => {
                self.store
                    .finish_without_snapshot(
                        game_id,
                        provider_id,
                        "cancelled",
                        None,
                        Some("Achievement refresh cancelled."),
                        now_ms()?,
                    )
                    .await?;
                return Err("Achievement refresh cancelled.".into());
            }
        };
        if cancellation.load(Ordering::Acquire) {
            self.store
                .finish_without_snapshot(
                    game_id,
                    provider_id,
                    "cancelled",
                    None,
                    Some("Achievement refresh cancelled."),
                    now_ms()?,
                )
                .await?;
            return Err("Achievement refresh cancelled.".into());
        }
        self.store
            .begin_sync(game_id, provider_id, now_ms()?)
            .await?;
        let context = AchievementRefreshContext::new(cancellation.clone());
        let refresh = provider.refresh(&identity, &context);
        tokio::pin!(refresh);
        let result = tokio::select! {
            result = &mut refresh => Some(result),
            () = wait_for_cancellation(cancellation.clone()) => None,
        };
        let Some(result) = result else {
            self.store
                .finish_without_snapshot(
                    game_id,
                    provider_id,
                    "cancelled",
                    None,
                    Some("Achievement refresh cancelled."),
                    now_ms()?,
                )
                .await?;
            return Err("Achievement refresh cancelled.".into());
        };
        if cancellation.load(Ordering::Acquire) {
            self.store
                .finish_without_snapshot(
                    game_id,
                    provider_id,
                    "cancelled",
                    None,
                    Some("Achievement refresh cancelled."),
                    now_ms()?,
                )
                .await?;
            return Err("Achievement refresh cancelled.".into());
        }
        // Whether this game had any achievements before: a first read only records what is unlocked.
        let seen_before = self.store.has_definitions(game_id).await?;
        match result {
            Ok(AchievementRefreshResult::Complete(snapshot)) => {
                self.keep(game_id, provider.as_ref(), &snapshot, true, None)
                    .await?;
                self.announce(game_id, provider_id, seen_before, &snapshot)
                    .await?;
                self.cache_icons_later(game_id, provider_id, &snapshot, &cancellation);
                Ok(())
            }
            Ok(AchievementRefreshResult::Incomplete { snapshot, reason }) => {
                self.keep(game_id, provider.as_ref(), &snapshot, false, Some(&reason))
                    .await?;
                self.announce(game_id, provider_id, seen_before, &snapshot)
                    .await?;
                self.cache_icons_later(game_id, provider_id, &snapshot, &cancellation);
                Ok(())
            }
            Ok(AchievementRefreshResult::Unavailable { reason }) => {
                self.store
                    .finish_without_snapshot(
                        game_id,
                        provider_id,
                        "unavailable",
                        Some("provider_unavailable"),
                        Some(&reason),
                        now_ms()?,
                    )
                    .await?;
                Err(reason)
            }
            Ok(AchievementRefreshResult::Unsupported) => {
                self.store
                    .finish_without_snapshot(
                        game_id,
                        provider_id,
                        "failed",
                        Some("unsupported_game"),
                        Some("The selected provider does not support this game."),
                        now_ms()?,
                    )
                    .await?;
                Err("The selected provider does not support this game.".into())
            }
            Err(error) => {
                let (code, message) = provider_error(&error);
                self.store
                    .finish_without_snapshot(
                        game_id,
                        provider_id,
                        "failed",
                        Some(code),
                        Some(message),
                        now_ms()?,
                    )
                    .await?;
                Err(message.into())
            }
        }
    }

    /// Stores what a provider read. A list the library refuses is written down as a failed read: it never
    /// stays "running", and the page says so.
    async fn keep(
        &self,
        game_id: &str,
        provider: &dyn AchievementProvider,
        snapshot: &crate::domain::AchievementSnapshot,
        complete: bool,
        message: Option<&str>,
    ) -> Result<(), String> {
        let provider_id = provider.id().as_str();
        let Err(reason) = self
            .store
            .apply(
                game_id,
                provider_id,
                provider.kind(),
                snapshot,
                complete,
                message,
            )
            .await
        else {
            return Ok(());
        };
        // The store's own fixed wording: no names, no addresses.
        tracing::warn!(
            event = "achievement_list_not_stored",
            provider_id,
            reason = reason.as_str(),
            "An achievement list could not be stored"
        );
        self.store
            .finish_without_snapshot(
                game_id,
                provider_id,
                "failed",
                Some("not_stored"),
                Some(NOT_STORED),
                now_ms()?,
            )
            .await?;
        Err(NOT_STORED.into())
    }

    fn cache_icons_later(
        &self,
        game_id: &str,
        provider_id: &str,
        snapshot: &crate::domain::AchievementSnapshot,
        cancellation: &Arc<AtomicBool>,
    ) {
        let service = self.clone();
        let (game_id, provider_id) = (game_id.to_owned(), provider_id.to_owned());
        let (snapshot, cancellation) = (snapshot.clone(), cancellation.clone());
        tokio::spawn(async move {
            service
                .cache_icons(&game_id, &provider_id, &snapshot, &cancellation)
                .await;
        });
    }

    /// The picture each achievement shows now (the colour icon when unlocked, the grey one when locked),
    /// when it has none stored yet; never while a game runs.
    async fn cache_icons(
        &self,
        game_id: &str,
        provider_id: &str,
        snapshot: &crate::domain::AchievementSnapshot,
        cancellation: &AtomicBool,
    ) {
        let stored = self
            .store
            .items(game_id, provider_id)
            .await
            .unwrap_or_default();
        let have: BTreeMap<&str, (bool, bool)> = stored
            .iter()
            .map(|item| {
                (
                    item.id.as_str(),
                    (item.icon_path.is_some(), item.icon_locked_path.is_some()),
                )
            })
            .collect();
        let unlocked: std::collections::BTreeSet<&str> = snapshot
            .observations
            .iter()
            .filter(|o| o.state == crate::domain::AchievementUnlockState::Unlocked)
            .map(|o| o.id.as_str())
            .collect();
        let (mut fetched, mut failed) = (0_u32, 0_u32);
        let mut first_error = None;
        for definition in &snapshot.definitions {
            let (has_colour, has_grey) = have
                .get(definition.id.as_str())
                .copied()
                .unwrap_or_default();
            let wanted = if unlocked.contains(definition.id.as_str()) {
                (!has_colour).then_some((false, definition.icon_url.as_deref()))
            } else if definition.icon_locked_url.is_some() {
                (!has_grey).then_some((true, definition.icon_locked_url.as_deref()))
            } else {
                (!has_colour).then_some((false, definition.icon_url.as_deref()))
            };
            let Some((locked, Some(url))) = wanted else {
                continue;
            };
            while let Some(playing) = &self.playing {
                if cancellation.load(Ordering::Acquire) {
                    return;
                }
                if !playing().await {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
            if cancellation.load(Ordering::Acquire) {
                return;
            }
            match self.cache.download(url).await {
                Ok(path) => {
                    let _ = self
                        .store
                        .set_icon_path(game_id, provider_id, &definition.id, locked, &path)
                        .await;
                    fetched += 1;
                }
                Err(error) => {
                    failed += 1;
                    first_error.get_or_insert(error);
                }
            }
        }
        // Counts and the cache's own fixed wording only: no names, no addresses.
        tracing::info!(
            event = "achievement_icons_cached",
            fetched,
            failed,
            first_error = first_error.as_deref().unwrap_or(""),
            "Achievement pictures fetched"
        );
    }

    pub async fn cancel(&self, game_id: &str, provider_id: &str) -> Result<(), String> {
        let jobs = self.jobs.lock().await;
        let cancellation = jobs
            .get(&(game_id.to_owned(), provider_id.to_owned()))
            .ok_or("No matching achievement refresh is running.")?;
        cancellation.store(true, Ordering::Release);
        Ok(())
    }

    pub async fn cancel_all(&self) {
        for cancellation in self.jobs.lock().await.values() {
            cancellation.store(true, Ordering::Release);
        }
    }

    pub async fn correct(
        &self,
        game_id: &str,
        provider_id: &str,
        achievement_id: &str,
        unlocked: bool,
        reason: &str,
    ) -> Result<AchievementDetails, String> {
        self.store
            .correct(
                game_id,
                provider_id,
                achievement_id,
                unlocked,
                reason,
                now_ms()?,
            )
            .await?;
        self.details(game_id).await
    }

    pub fn icon_bytes(&self, relative_path: &str) -> Result<Vec<u8>, String> {
        self.cache.read(relative_path)
    }

    /// Reads Steam's own achievement files for the next Steam game (in a Steam library or matched to a
    /// Steam app) that has not been looked at within `max_age_ms`, so the library shows progress without
    /// every game's page being opened. One game per call; true when one was done, false when none is due.
    /// The provider reads local files only, and asks for public figures only when no game runs.
    pub async fn refresh_next_steam_game(
        &self,
        pool: &sqlx::SqlitePool,
        provider_id: &str,
        max_age_ms: i64,
    ) -> bool {
        let now = now_ms().unwrap_or(0);
        for game_id in steam_game_ids(pool).await {
            if self.due(&game_id, provider_id, now, max_age_ms).await {
                let _ = self.refresh(&game_id, Some(provider_id)).await;
                return true;
            }
        }
        false
    }

    /// One background pass of the key-based Steam provider: the next Steam game not read with the key
    /// within `max_age_ms` (a day). Idle without a key; reports a rate limit so the caller backs off.
    pub async fn refresh_next_keyed(&self, pool: &sqlx::SqlitePool, max_age_ms: i64) -> KeyedPass {
        let Some(provider) = self.registry.get(&ProviderId::new(KEYED)) else {
            return KeyedPass::Idle;
        };
        if !matches!(provider.availability().await, Ok(Availability::Available)) {
            return KeyedPass::Idle;
        }
        let now = now_ms().unwrap_or(0);
        for game_id in steam_game_ids(pool).await {
            if !self.due(&game_id, KEYED, now, max_age_ms).await {
                continue;
            }
            let _ = self.refresh(&game_id, Some(KEYED)).await;
            let limited = self
                .store
                .sync_view(&game_id, KEYED)
                .await
                .ok()
                .flatten()
                .and_then(|sync| sync.error_code)
                .is_some_and(|code| code == "rate_limited");
            return if limited {
                KeyedPass::RateLimited
            } else {
                KeyedPass::Worked
            };
        }
        KeyedPass::Idle
    }

    async fn due(&self, game_id: &str, provider_id: &str, now: i64, max_age_ms: i64) -> bool {
        match self.store.sync_view(game_id, provider_id).await {
            Ok(Some(sync)) => sync
                .last_attempt_at
                .is_none_or(|at| now.saturating_sub(at) > max_age_ms),
            Ok(None) => true,
            Err(_) => false,
        }
    }

    pub fn schedule_refresh(&self, game_id: String) {
        let service = self.clone();
        tokio::spawn(async move {
            // Steam saves its own record of a session a little after the game closes, so the check is
            // made again once it has had time to.
            for wait in [0, 45] {
                tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
                if let Err(error) = service.refresh(&game_id, None).await {
                    tracing::info!(event="achievement_exit_refresh_skipped",game_id=%game_id,message=%error,"Post-session achievement refresh did not complete");
                }
            }
        });
    }

    async fn provider_states(&self, game: &GameIdentity) -> Result<Vec<ProviderState>, String> {
        let mut states = Vec::new();
        for provider in self
            .registry
            .list()
            .filter(|provider| provider.supports(game))
        {
            let availability = provider.availability().await;
            let (available, status, message) = match availability {
                Ok(Availability::Available) => (true, "available", "Available".into()),
                Ok(Availability::Degraded { reason }) => (true, "degraded", reason),
                Ok(Availability::RequiresConfiguration { missing_fields }) => (
                    false,
                    "requires_configuration",
                    format!("Configure {} to refresh.", missing_fields.join(" and ")),
                ),
                Ok(Availability::Unavailable { reason }) => (false, "unavailable", reason),
                Err(_) => (
                    false,
                    "unavailable",
                    "Provider availability could not be checked.".into(),
                ),
            };
            let cached = !self
                .store
                .items(game.canonical_id.as_str(), provider.id().as_str())
                .await?
                .is_empty();
            states.push(ProviderState {
                option: AchievementProviderOption {
                    id: provider.id().as_str().into(),
                    name: provider.display_name().into(),
                    kind: kind_text(provider.kind()).into(),
                    availability: status.into(),
                    message,
                    cached,
                },
                provider: provider.clone(),
                available,
            });
        }
        Ok(states)
    }
}

/// Which list a game shows, deliberately (Round 3A): a provider the person picked; else the Steam key's
/// list when it read this account completely; else any list read completely (Steam's own files on this
/// PC before others); else any list at all; else a provider that can read one. Never alphabetical luck.
fn choose<'a, 'b>(
    candidates: &'b [Candidate<'a>],
    explicit: Option<&str>,
) -> Option<&'b Candidate<'a>> {
    if let Some(explicit) = explicit {
        return candidates
            .iter()
            .find(|candidate| candidate.state.provider.id().as_str() == explicit);
    }
    candidates
        .iter()
        .filter(|candidate| rank(candidate) < 9)
        .min_by_key(|candidate| {
            (
                rank(candidate),
                kind_priority(candidate.state.provider.kind()),
                steam_order(candidate.state.provider.id().as_str()),
                candidate.state.provider.id().as_str().to_owned(),
            )
        })
}

fn rank(candidate: &Candidate<'_>) -> u8 {
    let id = candidate.state.provider.id().as_str();
    let has_items = !candidate.items.is_empty();
    let complete = candidate
        .sync
        .as_ref()
        .is_some_and(|sync| sync.completeness == "complete");
    if id == KEYED && candidate.state.available && has_items && complete {
        0
    } else if has_items && complete {
        1
    } else if has_items {
        2
    } else if candidate.state.available {
        // Nothing to show yet. The public list was asked last, so its reason is the one that counts.
        if id == PUBLIC_STEAM && candidate.sync.is_some() {
            3
        } else {
            4
        }
    } else {
        9
    }
}

fn steam_order(id: &str) -> u8 {
    match id {
        KEYED => 0,
        LOCAL_STEAM => 1,
        PUBLIC_STEAM => 2,
        _ => 3,
    }
}

fn is_steam(id: &str) -> bool {
    id == KEYED || id == LOCAL_STEAM || id == PUBLIC_STEAM
}

/// The key-based list with Steam's own files beside it: an unlock time the Web API lacks comes from the
/// files, and an unlock the files already have (the Web API lags a little) counts, with its time.
fn merge_local(items: &mut [AchievementItemView], local: &[AchievementItemView]) {
    let local: BTreeMap<&str, &AchievementItemView> =
        local.iter().map(|item| (item.id.as_str(), item)).collect();
    for item in items.iter_mut() {
        let Some(other) = local.get(item.id.as_str()) else {
            continue;
        };
        if other.state != "unlocked" {
            continue;
        }
        if item.state == "unlocked" {
            if item.unlocked_at.is_none() {
                item.unlocked_at = other.unlocked_at;
            }
        } else if !item.user_corrected {
            item.state = "unlocked".into();
            item.unlocked_at = other.unlocked_at;
            item.progress_current = None;
            item.progress_target = None;
        }
    }
}

fn custom_item(custom: &CustomAchievement) -> AchievementItemView {
    AchievementItemView {
        id: custom.id.clone(),
        name: custom.name.clone(),
        description: custom.description.clone(),
        hidden: custom.hidden,
        state: if custom.unlocked_at.is_some() {
            "unlocked"
        } else {
            "locked"
        }
        .into(),
        evidence_kind: "custom".into(),
        user_corrected: false,
        unlocked_at: custom.unlocked_at,
        global_percent: None,
        progress_current: None,
        progress_target: None,
        icon_path: (custom.icon_kind == "file")
            .then(|| custom.icon_ref.clone())
            .flatten(),
        icon_locked_path: None,
        builtin_icon: (custom.icon_kind == "builtin")
            .then(|| custom.icon_ref.clone())
            .flatten(),
    }
}

fn percent(unlocked: usize, total: usize) -> Option<f64> {
    (total > 0).then_some(unlocked as f64 * 100.0 / total as f64)
}

/// Every game that is a Steam app: in a Steam library (any Steam source) or matched to one, without
/// custom achievements of its own. Ordered, so passes move through the library steadily.
async fn steam_game_ids(pool: &sqlx::SqlitePool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT game_id FROM ( \
           SELECT gs.game_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
           WHERE si.source_type_id='steam' \
           UNION SELECT game_id FROM art_matches WHERE linked=1 \
         ) WHERE game_id IN (SELECT id FROM games) \
           AND game_id NOT IN (SELECT game_id FROM achievement_custom_definitions) \
         ORDER BY game_id",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
}

fn kind_priority(kind: AchievementProviderKind) -> u8 {
    match kind {
        AchievementProviderKind::Official => 0,
        AchievementProviderKind::Local => 1,
    }
}

fn kind_text(kind: AchievementProviderKind) -> &'static str {
    match kind {
        AchievementProviderKind::Official => "official",
        AchievementProviderKind::Local => "local",
    }
}

fn provider_error(error: &ProviderError) -> (&'static str, &'static str) {
    match error {
        ProviderError::Safe { code } => (code, provider_message(code)),
        ProviderError::Unavailable { .. } => ("provider_unavailable", "Provider is unavailable."),
        ProviderError::RequestFailed { .. } => ("request_failed", "Provider request failed."),
    }
}

fn provider_message(code: &str) -> &'static str {
    match code {
        "cancelled" => "Achievement refresh cancelled.",
        "credentials_missing" => "Steam credentials are not configured.",
        "credential_store_unavailable" => "Windows Credential Manager is unavailable.",
        "credentials_rejected" => "Steam rejected the configured credentials.",
        "network_unavailable" => "The achievement provider is offline.",
        "rate_limited" => "The achievement provider rate-limited the request.",
        "invalid_response" => "The achievement provider returned invalid data.",
        "response_too_large" => "The achievement provider response exceeded safety limits.",
        _ => "Achievement refresh failed.",
    }
}

fn now_ms() -> Result<i64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .ok_or_else(|| "The system clock is invalid.".into())
}

async fn wait_for_cancellation(cancellation: Arc<AtomicBool>) {
    while !cancellation.load(Ordering::Acquire) {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}
