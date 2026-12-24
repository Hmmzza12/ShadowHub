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
    /// The tag the shown list's rows carry (STEAM, RA, RPCS3); rows ticked by hand say BY YOU instead.
    pub provider_badge: Option<String>,
    /// Ticks the person made on another list of this game, kept and not counted here.
    pub other_ticks: Vec<OtherTicks>,
    /// Rows may be corrected to locked or unlocked (a rule pack's list); hand ticks are used elsewhere.
    pub can_correct: bool,
}

/// Ticks kept on a list the game doesn't show now (it moved from the Steam list to its own, say).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherTicks {
    /// The list's name ("Steam", "RetroAchievements").
    pub name: String,
    pub count: usize,
    /// A provider that shows that list for this game now, for "View that list"; None when none can.
    pub provider_id: Option<String>,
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
    /// Achievement pictures on their way.
    pictures: Arc<std::sync::Mutex<Pictures>>,
}

#[derive(Default)]
struct Pictures {
    /// Games whose pictures are being fetched now, and by how many passes.
    busy: BTreeMap<String, usize>,
    /// Addresses that gave no picture, and when: not asked again for a while.
    failed: BTreeMap<String, std::time::Instant>,
}

/// Marks a game's pictures as being fetched for as long as it lives.
struct FetchingPictures(Arc<std::sync::Mutex<Pictures>>, String);

impl FetchingPictures {
    fn start(pictures: &Arc<std::sync::Mutex<Pictures>>, game_id: &str) -> Self {
        if let Ok(mut all) = pictures.lock() {
            *all.busy.entry(game_id.to_owned()).or_default() += 1;
        }
        Self(pictures.clone(), game_id.to_owned())
    }
}

impl Drop for FetchingPictures {
    fn drop(&mut self) {
        if let Ok(mut all) = self.0.lock() {
            if let Some(passes) = all.busy.get_mut(&self.1) {
                *passes -= 1;
                if *passes == 0 {
                    all.busy.remove(&self.1);
                }
            }
        }
    }
}

struct ProviderState {
    provider: Arc<dyn AchievementProvider>,
    option: AchievementProviderOption,
    available: bool,
}

/// A provider and what it has for the game, for choosing which list to show.
struct Candidate<'a> {
    state: &'a ProviderState,
    /// The game's own list (its emulator's, its RetroAchievements set), shown before a matched one.
    own: bool,
    items: Vec<AchievementItemView>,
    sync: Option<AchievementSyncView>,
}

const NOT_STORED: &str =
    "The achievement list was received but could not be saved. Try again later.";
const KEYED: &str = steam_achievements::PROVIDER_ID;
/// An unlock older than this is not news: it is recorded without a toast.
const ANNOUNCE_WITHIN_MS: i64 = 7 * 24 * 3_600_000;
const LOCAL_STEAM: &str = steam_local_achievements::PROVIDER_ID;
/// How long an address that gave no picture is left alone.
const PICTURE_AGAIN_AFTER: std::time::Duration = std::time::Duration::from_secs(600);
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
            pictures: Arc::default(),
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
                    // Custom achievements are only ever ticked by hand.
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
                provider_badge: None,
                other_ticks: Vec::new(),
                can_correct: false,
            });
        }

        let explicit = preference.is_some();
        let candidates = self.candidates(game_id, &identity, &states).await?;
        let chosen = choose(&candidates, preference.as_deref());
        let Some(chosen) = chosen else {
            self.tracking.clear_summary(game_id).await?;
            // The game's own source says why it has nothing (not set up, turned off).
            let own = candidates
                .iter()
                .find(|candidate| candidate.own && !candidate.state.available);
            let message = if let Some(own) = own {
                own.state.option.message.as_str()
            } else if steam_app_id.is_some() && !in_steam_library && !steam_key {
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
                provider_badge: None,
                other_ticks: Vec::new(),
                can_correct: false,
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
        // Lists that add to the one shown (local achievement files): what the shown list has locked and such a
        // list has unlocked counts, tagged with that list's badge; what the shown list has unlocked keeps its
        // own. Before hand ticks, so a tick only fills what is still locked and is never wiped.
        for overlay in candidates.iter().filter(|candidate| {
            candidate.state.provider.overlays_list()
                && !std::ptr::eq(candidate.state, state)
                && candidate.state.provider.tick_scope() == state.provider.tick_scope()
        }) {
            merge_overlay(&mut items, &overlay.items, overlay.state.provider.badge());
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
        let scope = state.provider.tick_scope();
        let all_ticks = self.tracking.unlocks(game_id, TickSource::Manual).await?;
        let ticks: BTreeMap<String, i64> = all_ticks
            .iter()
            .filter_map(|(key, at)| {
                let (tick_scope, achievement) = split_tick(key)?;
                (tick_scope == scope).then(|| (achievement.to_owned(), *at))
            })
            .collect();
        let other_ticks = other_ticks(&all_ticks, scope, &candidates);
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
        // The picture for the state each row ended up in, whatever unlocked it: one another list of the same
        // achievements already has, else fetched in the background.
        borrow_icons(
            &mut items,
            candidates
                .iter()
                .filter(|candidate| candidate.state.provider.tick_scope() == scope)
                .map(|candidate| candidate.items.as_slice()),
        );
        self.fetch_missing_icons_later(game_id, id, &items);
        // Every list can be ticked by hand (owner decision, Dec 2026): what its source already shows as
        // unlocked stays the source's, the rest can be ticked, and ticks are never wiped.
        let can_tick = !items.is_empty();
        // The game's own source was tried and had nothing: say so, and which list is shown instead.
        let fallback = candidates
            .iter()
            .filter(|candidate| candidate.own && !std::ptr::eq(candidate.state, state))
            .find_map(|candidate| {
                let name = candidate.state.provider.display_name();
                let sync = candidate.sync.as_ref()?;
                if let Some(error) = sync
                    .error_message
                    .as_deref()
                    .filter(|_| candidate.items.is_empty())
                {
                    Some(format!("{name} couldn't be read: {error}"))
                } else if candidate.items.is_empty() && sync.completeness == "complete" {
                    Some(format!("{name} has no achievements for this game."))
                } else {
                    None
                }
            })
            .map(|why| format!("{why} Showing {} instead.", state.provider.display_name()));
        let message = if !state.available && items.is_empty() {
            state.option.message.clone()
        } else if !state.available {
            format!("{} Showing what was found last time.", state.option.message)
        } else if items.is_empty() {
            // Read and empty: the source's own words for "none yet" (RetroAchievements: no set), or why it
            // couldn't be read. Never read: ask for a refresh.
            let name = state.provider.display_name();
            match chosen
                .sync
                .as_ref()
                .filter(|sync| sync.last_attempt_at.is_some() && sync.state != "running")
            {
                Some(sync) => match sync.error_message.as_deref() {
                    Some(error) => format!("{name} couldn't be read: {error}"),
                    None => state
                        .provider
                        .empty_message()
                        .map(str::to_owned)
                        .unwrap_or_else(|| {
                            format!("{name} has no achievements for this game yet.")
                        }),
                },
                None => "No achievements read yet. Choose Refresh to look for them.".into(),
            }
        } else if mode == "manual" {
            if steam_key {
                "Steam doesn't list this game on your account, so tick the achievements you have yourself."
                    .into()
            } else {
                "Tick the achievements you have yourself. With your Steam key in Settings they can sync when you own the game on Steam."
                    .into()
            }
        } else if is_steam(id) {
            "Steam's unlocks are added on their own. What you ticked yourself stays, and you can tick what Steam doesn't show."
                .into()
        } else {
            format!(
                "Cached on this PC, so it works offline. {}'s unlocks are added on their own; you can tick what it doesn't show.",
                state.provider.display_name()
            )
        };
        let message = match fallback {
            Some(fallback) => format!("{fallback} {message}"),
            None => message,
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
            // Ticks on the list shown, and not unlocked by that list itself (those are its own).
            let ticked = items
                .iter()
                .filter(|item| item.evidence_kind == "manual" && item.state == "unlocked")
                .count();
            self.tracking
                .set_summary(game_id, source, total, unlocked, ticked, now_ms()?)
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
            provider_badge: Some(state.provider.badge())
                .filter(|badge| !badge.is_empty())
                .map(str::to_owned),
            other_ticks,
            can_correct: state.provider.kind() == AchievementProviderKind::Local
                && !state.provider.overlays_list(),
        })
    }

    async fn candidates<'a>(
        &self,
        game_id: &str,
        identity: &GameIdentity,
        states: &'a [ProviderState],
    ) -> Result<Vec<Candidate<'a>>, String> {
        let mut out = Vec::with_capacity(states.len());
        for state in states {
            let id = state.provider.id().as_str();
            out.push(Candidate {
                state,
                own: state.provider.own_source(identity),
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
                .ok_or("That achievement list isn’t available.")?;
            if !provider.supports(&identity) {
                return Err("That achievement list doesn’t cover this game.".into());
            }
        }
        self.store
            .set_preference(game_id, provider_id, now_ms()?)
            .await?;
        self.details(game_id).await
    }

    /// The game page's "Refresh": the game's own sources only (its emulator's trophies, its
    /// RetroAchievements set), each read once through its own limits. Stores' lists are left to their
    /// own refreshes. Errors are kept on each source's sync state, as with the Achievements tab.
    pub async fn refresh_own(&self, game_id: &str) -> Result<(), String> {
        let identity = self.store.game_identity(game_id).await?;
        let states = self.provider_states(&identity).await?;
        self.refresh_overlays_in(game_id, &identity, &states).await;
        for state in states
            .iter()
            .filter(|state| state.available && state.provider.own_source(&identity))
        {
            let _ = self.refresh_one(game_id, identity.clone(), state).await;
        }
        Ok(())
    }

    /// Reads the lists that add to others (local achievement files) for one game, then works out what the
    /// game shows again, so its totals count them. Used once at start for the games that have such files.
    pub async fn refresh_overlays(&self, game_id: &str) -> Result<(), String> {
        let identity = self.store.game_identity(game_id).await?;
        let states = self.provider_states(&identity).await?;
        self.refresh_overlays_in(game_id, &identity, &states).await;
        self.details(game_id).await.map(|_| ())
    }

    /// Each list that adds to others, read once; a failure stays on its own sync state.
    async fn refresh_overlays_in(
        &self,
        game_id: &str,
        identity: &GameIdentity,
        states: &[ProviderState],
    ) {
        for state in states
            .iter()
            .filter(|state| state.available && state.provider.overlays_list())
        {
            let _ = self.refresh_one(game_id, identity.clone(), state).await;
        }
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
        // The lists that add to others are read with every refresh (Refresh, after a play session).
        let overlay_requested = requested_provider.is_some_and(|id| {
            states
                .iter()
                .any(|state| state.provider.id().as_str() == id && state.provider.overlays_list())
        });
        if !overlay_requested {
            self.refresh_overlays_in(game_id, &identity, &states).await;
        }
        if let Some(id) = requested_provider {
            let state = states
                .iter()
                .find(|state| state.provider.id().as_str() == id)
                .ok_or("That achievement list doesn’t cover this game.")?;
            self.refresh_one(game_id, identity, state).await?;
            return self.details(game_id).await;
        }
        let preference = self.store.preference(game_id).await?;
        if let Some(id) = preference.as_deref() {
            let state = states
                .iter()
                .find(|state| state.provider.id().as_str() == id)
                .ok_or("No achievement list covers this game.")?;
            self.refresh_one(game_id, identity, state).await?;
            return self.details(game_id).await;
        }
        // The game's own source first (its emulator's trophies, its RetroAchievements set). When it has
        // nothing, or can't be read, the lists the game was matched to are read as before.
        let own: Vec<_> = states
            .iter()
            .filter(|state| state.available && state.provider.own_source(&identity))
            .collect();
        let mut own_error = None;
        for state in &own {
            match self.refresh_one(game_id, identity.clone(), state).await {
                Ok(())
                    if self
                        .has_list(game_id, &[state.provider.id().as_str()])
                        .await? =>
                {
                    return self.details(game_id).await;
                }
                Ok(()) => {}
                Err(error) => {
                    own_error.get_or_insert(error);
                }
            }
        }
        let fallback_exists = states
            .iter()
            .any(|state| state.available && !state.provider.own_source(&identity));
        if !own.is_empty() && !fallback_exists {
            if let Some(error) = own_error {
                return Err(error);
            }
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
        // The lists that add to others were read above; the one to read now is the game's own list.
        let candidates: Vec<_> = self
            .candidates(game_id, &identity, &states)
            .await?
            .into_iter()
            .filter(|candidate| !candidate.state.provider.overlays_list())
            .collect();
        let Some(target) = choose(&candidates, None).map(|chosen| chosen.state) else {
            if states.iter().any(|state| state.provider.overlays_list()) {
                return self.details(game_id).await;
            }
            return Err("No achievement list covers this game.".into());
        };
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
        let (source, key) = match details.mode.as_str() {
            "custom" => (TickSource::Custom, achievement_id.to_owned()),
            _ if details.can_tick => {
                let name = details.provider_name.as_deref().unwrap_or("Its source");
                match details.items.iter().find(|item| item.id == achievement_id) {
                    None => return Err("That achievement was not found.".into()),
                    Some(item) if item.state == "unlocked" && item.evidence_kind != "manual" => {
                        return Err(format!("{name} already lists that one as unlocked."))
                    }
                    Some(_) => {}
                }
                let scope = details
                    .provider_id
                    .as_deref()
                    .and_then(|id| self.registry.get(&ProviderId::new(id)))
                    .map(|provider| provider.tick_scope().to_owned())
                    .unwrap_or_default();
                (TickSource::Manual, tick_key(&scope, achievement_id))
            }
            _ => return Err("This game has no achievement list to tick yet.".into()),
        };
        self.tracking
            .set_unlock(game_id, source, &key, unlocked, at, now_ms()?)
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
                    Some("The chosen achievement list isn’t available, or isn’t set up yet."),
                    now_ms()?,
                )
                .await?;
            return Err("The chosen achievement list isn’t available, or isn’t set up yet.".into());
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
                        Some("The chosen achievement list doesn’t cover this game."),
                        now_ms()?,
                    )
                    .await?;
                Err("The chosen achievement list doesn’t cover this game.".into())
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
        let fetching = FetchingPictures::start(&self.pictures, &game_id);
        tokio::spawn(async move {
            let _fetching = fetching;
            service
                .cache_icons(&game_id, &provider_id, &snapshot, &cancellation)
                .await;
        });
    }

    /// Pictures the page shows but no list has yet: for an unlock that came from somewhere other than the list
    /// itself (a local file, a hand tick), and for lists saved before their pictures arrived. Needs no refresh;
    /// nothing is asked while a game runs, while the game's pictures are already on their way, or again soon
    /// after an address gave none.
    fn fetch_missing_icons_later(
        &self,
        game_id: &str,
        provider_id: &str,
        items: &[AchievementItemView],
    ) {
        let missing: BTreeMap<String, bool> = items
            .iter()
            .filter_map(|item| {
                let unlocked = item.state == "unlocked";
                let shown =
                    item.icon_path.is_some() || (!unlocked && item.icon_locked_path.is_some());
                (!shown).then(|| (item.id.clone(), unlocked))
            })
            .collect();
        let busy = self
            .pictures
            .lock()
            .map_or(true, |all| all.busy.contains_key(game_id));
        if missing.is_empty() || busy {
            return;
        }
        let service = self.clone();
        let (game_id, provider_id) = (game_id.to_owned(), provider_id.to_owned());
        let fetching = FetchingPictures::start(&self.pictures, &game_id);
        tokio::spawn(async move {
            let _fetching = fetching;
            let addresses = service
                .store
                .icon_urls(&game_id, &provider_id)
                .await
                .unwrap_or_default();
            for (id, colour, grey) in addresses {
                let Some(unlocked) = missing.get(&id) else {
                    continue;
                };
                for (locked, url) in icon_choices(*unlocked, colour.as_deref(), grey.as_deref()) {
                    let rested = service.pictures.lock().is_ok_and(|all| {
                        all.failed
                            .get(url)
                            .is_none_or(|at| at.elapsed() >= PICTURE_AGAIN_AFTER)
                    });
                    if !rested {
                        continue;
                    }
                    // The page asks again once the game has ended.
                    if let Some(playing) = &service.playing {
                        if playing().await {
                            return;
                        }
                    }
                    if let Ok(path) = service.cache.download(url).await {
                        let _ = service
                            .store
                            .set_icon_path(&game_id, &provider_id, &id, locked, &path)
                            .await;
                        break;
                    }
                    if let Ok(mut all) = service.pictures.lock() {
                        all.failed.insert(url.to_owned(), std::time::Instant::now());
                    }
                }
            }
        });
    }

    /// The picture each achievement shows now (the colour icon when unlocked, the grey one when locked, or the
    /// colour one, which the page draws grey, when Steam has no grey one),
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
        let provider = self.registry.get(&ProviderId::new(provider_id));
        for definition in &snapshot.definitions {
            let (has_colour, has_grey) = have
                .get(definition.id.as_str())
                .copied()
                .unwrap_or_default();
            // A picture on this PC (an emulator's trophy icon): copied once into the cache, never fetched.
            if let Some(path) = provider
                .as_ref()
                .and_then(|provider| provider.local_icon(game_id, &definition.id))
            {
                if has_colour || cancellation.load(Ordering::Acquire) {
                    continue;
                }
                let cache = self.cache.clone();
                let stored = tokio::task::spawn_blocking(move || {
                    read_local_icon(&path).and_then(|bytes| cache.store_bytes(&bytes))
                })
                .await
                .unwrap_or_else(|_| Err("The picture could not be read.".into()));
                match stored {
                    Ok(path) => {
                        let _ = self
                            .store
                            .set_icon_path(game_id, provider_id, &definition.id, false, &path)
                            .await;
                        fetched += 1;
                    }
                    Err(error) => {
                        failed += 1;
                        first_error.get_or_insert(error);
                    }
                }
                continue;
            }
            for (locked, url) in icon_choices(
                unlocked.contains(definition.id.as_str()),
                definition.icon_url.as_deref(),
                definition.icon_locked_url.as_deref(),
            ) {
                let have = if locked { has_grey } else { has_colour };
                if have {
                    break;
                }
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
                        break;
                    }
                    Err(error) => {
                        failed += 1;
                        first_error.get_or_insert(error);
                    }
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
                if service.store.removed(&game_id).await {
                    return;
                }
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
    // A list that adds to others is shown on its own only when no other list has anything.
    let others_have_items = candidates
        .iter()
        .any(|candidate| !candidate.state.provider.overlays_list() && !candidate.items.is_empty());
    candidates
        .iter()
        .filter(|candidate| {
            !candidate.state.provider.overlays_list()
                || (!others_have_items && !candidate.items.is_empty())
        })
        .filter(|candidate| rank(candidate) < 9)
        .min_by_key(|candidate| {
            (
                rank(candidate),
                !candidate.own,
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
    if (id == KEYED && candidate.state.available && has_items && complete)
        || (candidate.own && has_items)
    {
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

/// Ticks on a list other than Steam's are kept as `list:<scope>:<id>`, apart from the Steam list's own
/// (kept as they always were) and from those put aside with an earlier Steam match (`app:<app>:<id>`).
fn tick_key(scope: &str, achievement_id: &str) -> String {
    if scope.is_empty() {
        achievement_id.to_owned()
    } else {
        format!("list:{scope}:{achievement_id}")
    }
}

/// A kept tick's list and achievement; None for one put aside with an earlier Steam match.
fn split_tick(key: &str) -> Option<(&str, &str)> {
    if let Some(rest) = key.strip_prefix("list:") {
        return rest.split_once(':');
    }
    if key.strip_prefix("app:").is_some_and(|rest| {
        rest.split_once(':')
            .is_some_and(|(app, _)| !app.is_empty() && app.bytes().all(|b| b.is_ascii_digit()))
    }) {
        return None;
    }
    Some(("", key))
}

/// The ticks kept on lists other than the one shown, per list, with a provider that shows it now.
fn other_ticks(
    all: &BTreeMap<String, i64>,
    shown_scope: &str,
    candidates: &[Candidate<'_>],
) -> Vec<OtherTicks> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for key in all.keys() {
        if let Some((scope, _)) = split_tick(key).filter(|(scope, _)| *scope != shown_scope) {
            *counts.entry(scope).or_default() += 1;
        }
    }
    counts
        .into_iter()
        .map(|(scope, count)| {
            let shows = candidates
                .iter()
                .filter(|candidate| candidate.state.provider.tick_scope() == scope)
                .min_by_key(|candidate| (candidate.items.is_empty(), rank(candidate)));
            let name = match shows {
                Some(candidate) if !scope.is_empty() => {
                    candidate.state.provider.display_name().to_owned()
                }
                _ if scope.is_empty() => "Steam".to_owned(),
                _ => "another".to_owned(),
            };
            OtherTicks {
                name,
                count,
                provider_id: shows
                    .map(|candidate| candidate.state.provider.id().as_str().to_owned()),
            }
        })
        .collect()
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

/// A list that adds to the one shown: an achievement the shown list has locked and it has unlocked becomes
/// unlocked with its time and its badge. One the shown list has unlocked keeps its own state and badge (only
/// a missing time is filled), and a row the person corrected is left alone.
fn merge_overlay(items: &mut [AchievementItemView], overlay: &[AchievementItemView], badge: &str) {
    let overlay: BTreeMap<&str, &AchievementItemView> = overlay
        .iter()
        .filter(|item| item.state == "unlocked")
        .map(|item| (item.id.as_str(), item))
        .collect();
    for item in items.iter_mut() {
        let Some(other) = overlay.get(item.id.as_str()) else {
            continue;
        };
        if item.state == "unlocked" {
            if item.unlocked_at.is_none() {
                item.unlocked_at = other.unlocked_at;
            }
        } else if !item.user_corrected {
            item.state = "unlocked".into();
            item.unlocked_at = other.unlocked_at;
            item.progress_current = None;
            item.progress_target = None;
            item.badge = Some(badge.to_owned()).filter(|badge| !badge.is_empty());
        }
    }
}

/// Fills the pictures the shown list has not stored with those other lists of the same achievements have.
fn borrow_icons<'a>(
    items: &mut [AchievementItemView],
    lists: impl Iterator<Item = &'a [AchievementItemView]>,
) {
    let mut known: BTreeMap<&str, (Option<&String>, Option<&String>)> = BTreeMap::new();
    for other in lists.flatten() {
        let (colour, grey) = known.entry(other.id.as_str()).or_default();
        *colour = colour.or(other.icon_path.as_ref());
        *grey = grey.or(other.icon_locked_path.as_ref());
    }
    for item in items {
        if let Some((colour, grey)) = known.get(item.id.as_str()) {
            item.icon_path = item.icon_path.take().or_else(|| colour.cloned());
            item.icon_locked_path = item.icon_locked_path.take().or_else(|| grey.cloned());
        }
    }
}

/// The pictures that fit an achievement's state, best first, each with whether it is the grey one. Locked: the
/// grey one, then the colour one. Steam's address for a picture the game never gave has no file name (saved
/// lists still hold some): that is no picture.
fn icon_choices<'a>(
    unlocked: bool,
    colour: Option<&'a str>,
    grey: Option<&'a str>,
) -> impl Iterator<Item = (bool, &'a str)> {
    grey.filter(|_| !unlocked)
        .map(|url| (true, url))
        .into_iter()
        .chain(colour.map(|url| (false, url)))
        .filter(|(_, url)| !url.ends_with('/'))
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
        grade: None,
        points: None,
        hardcore_unlocked_at: None,
        badge: None,
    }
}

fn percent(unlocked: usize, total: usize) -> Option<f64> {
    (total > 0).then_some(unlocked as f64 * 100.0 / total as f64)
}

/// Every game that is a Steam app: in a Steam library (any Steam source) or matched to one, without
/// custom achievements of its own. A game removed from the library is left alone. Ordered, so passes move through the library steadily.
async fn steam_game_ids(pool: &sqlx::SqlitePool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT game_id FROM ( \
           SELECT gs.game_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
           WHERE si.source_type_id='steam' \
           UNION SELECT game_id FROM art_matches WHERE linked=1 \
         ) WHERE game_id IN (SELECT id FROM games) \
           AND game_id NOT IN (SELECT game_id FROM achievement_custom_definitions) \
           AND game_id NOT IN (SELECT game_id FROM removed_games) \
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
        ProviderError::Unavailable { .. } => (
            "provider_unavailable",
            "That achievement list isn’t available.",
        ),
        ProviderError::RequestFailed { .. } => {
            ("request_failed", "The achievements could not be read.")
        }
    }
}

fn provider_message(code: &str) -> &'static str {
    match code {
        "cancelled" => "Achievement refresh cancelled.",
        "credentials_missing" => "The account for these achievements isn't set up.",
        "credential_store_unavailable" => "Windows Credential Manager is unavailable.",
        "credentials_rejected" => "The saved account or key was not accepted.",
        "not_found" => "The game wasn't found there.",
        "network_unavailable" => {
            "The achievements could not be reached. Check your internet connection."
        }
        "rate_limited" => "Too many requests just now. Try again in a few minutes.",
        "invalid_response" => "The answer could not be read. Try again later.",
        "response_too_large" => "The answer was too large, so it was not used.",
        _ => "Achievement refresh failed.",
    }
}

/// A small PNG on this PC, read without following links; the cache re-encodes it before keeping it.
fn read_local_icon(path: &std::path::Path) -> Result<Vec<u8>, String> {
    const MAX_ICON_BYTES: u64 = 1024 * 1024;
    let metadata = std::fs::symlink_metadata(path).map_err(|_| "The picture is missing.")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_ICON_BYTES {
        return Err("The picture is not a small file.".into());
    }
    let bytes = std::fs::read(path).map_err(|_| "The picture could not be read.")?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("The picture is not a PNG.".into());
    }
    Ok(bytes)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_locked_achievement_without_a_grey_picture_takes_the_colour_one() {
        let pick = |unlocked, colour, grey| icon_choices(unlocked, colour, grey).next();
        let (colour, grey) = ("https://p.example/1/c.jpg", "https://p.example/1/g.jpg");
        assert_eq!(pick(false, Some(colour), Some(grey)), Some((true, grey)));
        // Steam's address for a picture the game never gave: the folder, without a file name.
        let none = Some("https://p.example/1/");
        assert_eq!(pick(false, Some(colour), none), Some((false, colour)));
        assert_eq!(pick(false, Some(colour), None), Some((false, colour)));
        assert_eq!(pick(true, Some(colour), Some(grey)), Some((false, colour)));
        // No picture at all: the page keeps its trophy. An unlocked one is never shown grey.
        assert_eq!(pick(false, None, none), None);
        assert_eq!(pick(true, None, Some(grey)), None);
    }
}
