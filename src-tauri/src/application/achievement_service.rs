use std::{
    collections::BTreeMap,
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
    persistence::achievements::{AchievementItemView, AchievementStore, AchievementSyncView},
    plugins::{AchievementProvider, AchievementProviderRegistry},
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
}

type RefreshKey = (String, String);
type RefreshJobs = BTreeMap<RefreshKey, Arc<AtomicBool>>;

#[derive(Clone)]
pub struct AchievementService {
    store: AchievementStore,
    cache: ArtworkCache,
    registry: Arc<AchievementProviderRegistry>,
    jobs: Arc<Mutex<RefreshJobs>>,
    slots: Arc<Semaphore>,
    /// Asked before each icon is fetched: icons wait while a game runs.
    playing: Option<crate::providers::steam_local_achievements::GameRunning>,
}

struct ProviderState {
    provider: Arc<dyn AchievementProvider>,
    option: AchievementProviderOption,
    available: bool,
}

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
            store,
            cache,
            registry,
            jobs: Arc::new(Mutex::new(BTreeMap::new())),
            slots: Arc::new(Semaphore::new(2)),
            playing: None,
        })
    }

    /// Icons are only fetched while no game runs.
    pub fn with_game_running(
        mut self,
        playing: crate::providers::steam_local_achievements::GameRunning,
    ) -> Self {
        self.playing = Some(playing);
        self
    }

    pub async fn details(&self, game_id: &str) -> Result<AchievementDetails, String> {
        let identity = self.store.game_identity(game_id).await?;
        let preference = self.store.preference(game_id).await?;
        let states = self.provider_states(&identity).await?;
        let selected = choose_provider(&states, preference.as_deref());
        let explicit = preference.is_some();
        let (provider_id, provider_name, provider_kind, sync, items, message) =
            if let Some(state) = selected {
                let id = state.provider.id().as_str();
                let items = self.store.items(game_id, id).await?;
                let sync = self.store.sync_view(game_id, id).await?;
                let message = if state.available {
                    if items.is_empty() {
                        "No cached achievements yet. Refresh to check this provider.".into()
                    } else {
                        "Cached achievements are available offline.".into()
                    }
                } else if items.is_empty() {
                    state.option.message.clone()
                } else {
                    format!("{} Showing the last cached result.", state.option.message)
                };
                (
                    Some(id.to_owned()),
                    Some(state.provider.display_name().to_owned()),
                    Some(kind_text(state.provider.kind()).to_owned()),
                    sync,
                    items,
                    message,
                )
            } else {
                (
                    None,
                    None,
                    None,
                    None,
                    Vec::new(),
                    "Achievements are not available for this game's sources.".into(),
                )
            };
        let total = items.len();
        let unlocked = items.iter().filter(|item| item.state == "unlocked").count();
        let completion_percent = (total > 0).then_some(unlocked as f64 * 100.0 / total as f64);
        Ok(AchievementDetails {
            game_id: game_id.into(),
            selection_mode: if explicit { "explicit" } else { "auto" }.into(),
            provider_id,
            provider_name,
            provider_kind,
            providers: states.into_iter().map(|state| state.option).collect(),
            sync,
            total,
            unlocked,
            completion_percent,
            items,
            message,
        })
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

    pub async fn refresh(
        &self,
        game_id: &str,
        requested_provider: Option<&str>,
    ) -> Result<AchievementDetails, String> {
        let identity = self.store.game_identity(game_id).await?;
        let preference = self.store.preference(game_id).await?;
        let states = self.provider_states(&identity).await?;
        let selected = if let Some(id) = requested_provider {
            states
                .iter()
                .find(|state| state.provider.id().as_str() == id)
                .ok_or("That provider does not support this game.")?
        } else {
            choose_provider(&states, preference.as_deref())
                .ok_or("No achievement provider supports this game.")?
        };
        let provider = selected.provider.clone();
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
            .run_refresh(
                game_id,
                identity,
                provider,
                selected.available,
                cancellation,
            )
            .await;
        self.jobs.lock().await.remove(&key);
        result?;
        self.details(game_id).await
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
        match result {
            Ok(AchievementRefreshResult::Complete(snapshot)) => {
                self.store
                    .apply(game_id, provider_id, provider.kind(), &snapshot, true, None)
                    .await?;
                self.cache_icons_later(game_id, provider_id, &snapshot, &cancellation);
                Ok(())
            }
            Ok(AchievementRefreshResult::Incomplete { snapshot, reason }) => {
                self.store
                    .apply(
                        game_id,
                        provider_id,
                        provider.kind(),
                        &snapshot,
                        false,
                        Some(&reason),
                    )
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

    /// Reads Steam's own achievement files for the next Steam game in the library that has not been
    /// looked at within `max_age_ms` (so the library shows progress without every game's page being
    /// opened). One game per call; true when one was done, false when none is due. The provider reads
    /// local files only, and asks for public figures only when no game runs.
    pub async fn refresh_next_steam_game(
        &self,
        pool: &sqlx::SqlitePool,
        provider_id: &str,
        max_age_ms: i64,
    ) -> bool {
        let now = now_ms().unwrap_or(0);
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT gs.game_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE si.source_type_id='steam' ORDER BY gs.game_id",
        )
        .fetch_all(pool)
        .await
        .unwrap_or_default();
        for game_id in ids {
            let due = match self.store.sync_view(&game_id, provider_id).await {
                Ok(Some(sync)) => sync
                    .last_attempt_at
                    .is_none_or(|at| now.saturating_sub(at) > max_age_ms),
                Ok(None) => true,
                Err(_) => false,
            };
            if due {
                let _ = self.refresh(&game_id, Some(provider_id)).await;
                return true;
            }
        }
        false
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

fn choose_provider<'a>(
    states: &'a [ProviderState],
    explicit: Option<&str>,
) -> Option<&'a ProviderState> {
    if let Some(explicit) = explicit {
        return states
            .iter()
            .find(|state| state.provider.id().as_str() == explicit);
    }
    states
        .iter()
        .filter(|state| state.available)
        // Among equals, one that already has achievements to show comes first.
        .min_by_key(|state| (kind_priority(state.provider.kind()), !state.option.cached))
        .or_else(|| {
            states
                .iter()
                .filter(|state| state.option.cached)
                .min_by_key(|state| kind_priority(state.provider.kind()))
        })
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
