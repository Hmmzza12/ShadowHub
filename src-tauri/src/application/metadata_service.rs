//! A single bounded refresh worker; source scans and launch watching remain independent.
use super::ScanCoordinator;
use crate::{
    domain::{ExternalIdentifier, MetadataMatch, ProviderError, ProviderId},
    infrastructure::artwork::ArtworkCache,
    persistence::{
        metadata::{bump, db_error, now, MetadataStore},
        metadata_snapshot::{ArtworkAsset, ProviderMatch},
    },
    plugins::MetadataProviderRegistry,
};
use serde::Serialize;
use std::{collections::BTreeSet, sync::Arc, time::Duration};
use tokio::{
    sync::{watch, Mutex, Semaphore},
    task::JoinHandle,
};

#[derive(Clone)]
pub struct MetadataService {
    pub store: MetadataStore,
    pub cache: ArtworkCache,
    registry: Arc<MetadataProviderRegistry>,
    scans: ScanCoordinator,
    job: Arc<Mutex<Option<Job>>>,
    progress: Arc<Mutex<RefreshProgress>>,
    search_slots: Arc<Semaphore>,
}
struct Job {
    cancel: watch::Sender<bool>,
    handle: JoinHandle<()>,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshProgress {
    pub running: bool,
    pub cancelled: bool,
    pub total: usize,
    pub completed: usize,
    pub failed: usize,
    pub needs_match: usize,
    pub current_game: Option<String>,
    pub current_provider: Option<String>,
    pub error_code: Option<String>,
}
impl MetadataService {
    pub fn provider_choices(&self) -> Vec<(String, String)> {
        self.registry
            .list()
            .map(|p| (p.id().as_str().to_owned(), p.display_name().to_owned()))
            .collect()
    }
    pub async fn new(
        store: MetadataStore,
        cache: ArtworkCache,
        registry: Arc<MetadataProviderRegistry>,
        scans: ScanCoordinator,
    ) -> Result<Self, String> {
        sqlx::query("UPDATE metadata_refresh SET state='cancelled',error_code='interrupted' WHERE state='running'").execute(&store.0).await.map_err(db_error)?;
        Ok(Self {
            store,
            cache,
            registry,
            scans,
            job: Arc::new(Mutex::new(None)),
            progress: Arc::new(Mutex::new(RefreshProgress::default())),
            search_slots: Arc::new(Semaphore::new(2)),
        })
    }
    pub async fn status(&self) -> RefreshProgress {
        self.progress.lock().await.clone()
    }
    pub async fn search(
        &self,
        provider: &str,
        query: &str,
        platform: Option<&str>,
    ) -> Result<Vec<MetadataMatch>, String> {
        if platform.is_some_and(|value| {
            value.trim().is_empty() || value.len() > 128 || value.chars().any(char::is_control)
        }) {
            return Err("Invalid platform context.".into());
        }
        let _slot = self
            .search_slots
            .try_acquire()
            .map_err(|_| "Another catalogue request is in progress.")?;
        let provider = self
            .registry
            .get(&ProviderId::new(provider))
            .ok_or("Unknown provider.")?;
        let mut matches = tokio::time::timeout(Duration::from_secs(90), provider.search(query))
            .await
            .map_err(|_| "Provider search timed out.")?
            .map_err(|e| String::from(safe_error(&e)))?;
        if let Some(platform) = platform {
            rank_platform_matches(&mut matches, platform);
        }
        Ok(matches)
    }
    /// Remembers the person's match for a provider (the artwork picker's chosen SteamGridDB game) without
    /// fetching anything: the same manual match the metadata editor saves.
    pub async fn remember_match(&self, game: &str, provider: &str, id: &str) -> Result<(), String> {
        let _guard = self
            .scans
            .mutation_guard()
            .await
            .map_err(|_| "Restore pending; restart first.")?;
        self.store
            .choose_match(game, provider, Some(id), true, None)
            .await
            .map(|_| ())
    }
    pub async fn choose(
        &self,
        game: &str,
        provider: &str,
        id: Option<&str>,
        expected: i64,
        confirmed: bool,
    ) -> Result<(), String> {
        if !confirmed {
            return Err("Confirm the provider match before saving.".into());
        }
        let adapter = self
            .registry
            .get(&ProviderId::new(provider))
            .ok_or("Unknown provider.")?;
        // Verify IDs with the adapter; no arbitrary URLs are accepted from the UI.
        let patch = if let Some(id) = id {
            Some(
                tokio::time::timeout(Duration::from_secs(90), adapter.fetch(id))
                    .await
                    .map_err(|_| "Provider request timed out.")?
                    .map_err(|e| safe_error(&e))?,
            )
        } else {
            None
        };
        let _guard = self
            .scans
            .mutation_guard()
            .await
            .map_err(|_| "Restore pending; restart first.")?;
        let selected = self
            .store
            .choose_match(game, provider, id, true, Some(expected))
            .await?;
        if let Some(p) = patch {
            self.store.apply(&selected, p).await?;
        }
        Ok(())
    }
    pub async fn start(&self, games: Vec<String>) -> Result<(), String> {
        let mut job = self.job.lock().await;
        if job.as_ref().is_some_and(|j| !j.handle.is_finished()) {
            return Err("A metadata refresh is already running.".into());
        }
        let _guard = self
            .scans
            .mutation_guard()
            .await
            .map_err(|_| "Restore pending; restart first.")?;
        let games = if games.is_empty() {
            sqlx::query_scalar::<_, String>("SELECT id FROM games ORDER BY id LIMIT 100001")
                .fetch_all(&self.store.0)
                .await
                .map_err(db_error)?
        } else {
            games
        };
        if games.len() > 100_000 || games.iter().collect::<BTreeSet<_>>().len() != games.len() {
            return Err("Invalid refresh selection.".into());
        }
        *self.progress.lock().await = RefreshProgress {
            running: true,
            total: games.len() * self.registry.len(),
            ..Default::default()
        };
        let (cancel, mut cancellation) = watch::channel(false);
        let service = self.clone();
        let handle = tokio::spawn(async move {
            let mut blocked = BTreeSet::new();
            'games: for game in games {
                for provider in service.registry.list() {
                    if *cancellation.borrow() {
                        break 'games;
                    }
                    let id = provider.id().to_string();
                    {
                        let mut p = service.progress.lock().await;
                        p.current_game = Some(game.clone());
                        p.current_provider = Some(id.clone());
                    }
                    let result = if blocked.contains(&id) {
                        Err("credentials_rejected".to_owned())
                    } else {
                        tokio::select! {biased;_ = cancellation.changed()=>Err("cancelled".to_owned()), result=service.refresh_one(&game,&id)=>result}
                    };
                    let state = match &result {
                        Ok(true) => "completed",
                        Ok(false) => "needs_match",
                        Err(e) if e == "cancelled" => "cancelled",
                        Err(_) => "failed",
                    };
                    if result.as_ref().is_err_and(|e| {
                        matches!(
                            e.as_str(),
                            "credentials_rejected" | "credentials_missing" | "keychain_unavailable"
                        )
                    }) {
                        blocked.insert(id.clone());
                    }
                    // Durable final status is serialized with restore admission.
                    if let Ok(_guard) = service.scans.mutation_guard().await {
                        let _ = service
                            .store
                            .mark_refresh(
                                &game,
                                &id,
                                state,
                                result.as_ref().err().map(String::as_str),
                            )
                            .await;
                    }
                    let mut p = service.progress.lock().await;
                    p.completed += 1;
                    match result {
                        Ok(false) => p.needs_match += 1,
                        Err(e) => {
                            p.failed += 1;
                            p.error_code = Some(e);
                        }
                        _ => {}
                    }
                }
            }
            let mut p = service.progress.lock().await;
            p.running = false;
            p.cancelled = *cancellation.borrow();
            p.current_game = None;
            p.current_provider = None;
            crate::events::notify("metadata");
        });
        *job = Some(Job { cancel, handle });
        Ok(())
    }
    pub async fn cancel(&self) -> Result<(), String> {
        let mut job = self.job.lock().await;
        if let Some(job) = job.take() {
            let _ = job.cancel.send(true);
            job.handle
                .await
                .map_err(|_| "Metadata worker stopped unexpectedly.")?;
        }
        Ok(())
    }
    async fn refresh_one(&self, game: &str, id: &str) -> Result<bool, String> {
        let provider = self
            .registry
            .get(&ProviderId::new(id))
            .ok_or("unknown_provider")?;
        match provider.availability().await.map_err(|e| safe_error(&e))? {
            crate::domain::Availability::Available
            | crate::domain::Availability::Degraded { .. } => {}
            _ => return Err("credentials_missing".into()),
        }
        {
            let _guard = self
                .scans
                .mutation_guard()
                .await
                .map_err(|_| "restore_pending")?;
            self.store.mark_refresh(game, id, "running", None).await?;
        }
        let details = self.store.details(game).await?;
        let selected = if let Some(selected) =
            details.matches.into_iter().find(|m| m.provider_id == id)
        {
            if selected.disabled {
                return Ok(false);
            }
            selected
        } else {
            let ids=sqlx::query_as::<_,(String,String)>("SELECT i.namespace,i.value FROM source_identifiers i JOIN game_sources s ON s.id=i.game_source_id WHERE s.game_id=? UNION SELECT namespace,value FROM catalogue_identifiers WHERE game_id=?").bind(game).bind(game).fetch_all(&self.store.0).await.map_err(db_error)?.into_iter().map(|(namespace,value)|ExternalIdentifier{namespace,value}).collect::<Vec<_>>();
            let candidates = provider
                .search_identity(&details.title, &ids)
                .await
                .map_err(|e| safe_error(&e))?;
            let Some(candidate) = automatic_match(&details.title, &ids, &candidates) else {
                return Ok(false);
            };
            let _guard = self
                .scans
                .mutation_guard()
                .await
                .map_err(|_| "restore_pending")?;
            self.store
                .choose_match(game, id, Some(&candidate.provider_match_id), false, None)
                .await?
        };
        let patch = provider
            .fetch(selected.match_id.as_deref().ok_or("match_missing")?)
            .await
            .map_err(|e| safe_error(&e))?;
        {
            let _guard = self
                .scans
                .mutation_guard()
                .await
                .map_err(|_| "restore_pending")?;
            self.store.apply(&selected, patch).await?;
        }
        self.cache_selected(&selected).await?;
        Ok(true)
    }
    async fn cache_selected(&self, selected: &ProviderMatch) -> Result<(), String> {
        let details = self.store.details(&selected.game_id).await?;
        let mut kinds = BTreeSet::new();
        let mut screenshots = 0;
        for a in details.artwork {
            if a.provider_id != selected.provider_id {
                continue;
            }
            if a.kind == "screenshot" {
                if screenshots >= 4 {
                    continue;
                }
                screenshots += 1;
            } else if !kinds.insert(a.kind.clone()) {
                continue;
            }
            // Cached/manual selections survive both refresh and network failure.
            let existing: Option<ArtworkAsset> = sqlx::query_as(
                "SELECT * FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1 AND kind!='screenshot' LIMIT 1",
            )
            .bind(&a.game_id)
            .bind(&a.kind)
            .fetch_optional(&self.store.0)
            .await
            .map_err(db_error)?;
            let a = existing.unwrap_or(a);
            if a.relative_path
                .as_deref()
                .is_some_and(|p| self.cache.read(p).is_ok())
            {
                continue;
            }
            self.cache_asset(&a, false, Some(selected)).await?;
        }
        Ok(())
    }
    async fn cache_asset(
        &self,
        a: &ArtworkAsset,
        manual: bool,
        selected: Option<&ProviderMatch>,
    ) -> Result<(), String> {
        let relative = if let Some(path) = a
            .relative_path
            .as_ref()
            .filter(|p| self.cache.read(p).is_ok())
        {
            path.clone()
        } else {
            self.cache
                .download(&a.source_url)
                .await
                .map_err(|_| "artwork_unavailable")?
        };
        let _guard = self
            .scans
            .mutation_guard()
            .await
            .map_err(|_| "restore_pending")?;
        let mut tx = self.store.0.begin().await.map_err(db_error)?;
        sqlx::query("UPDATE library_meta SET library_revision=library_revision WHERE singleton=1")
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        if let Some(selected) = selected {
            let current: Option<ProviderMatch> =
                sqlx::query_as("SELECT * FROM provider_matches WHERE game_id=? AND provider_id=?")
                    .bind(&selected.game_id)
                    .bind(&selected.provider_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(db_error)?;
            if current.as_ref() != Some(selected) {
                return Err("Match changed; stale artwork discarded.".into());
            }
        }
        let current: Option<ArtworkAsset> =
            sqlx::query_as("SELECT * FROM artwork_assets WHERE id=? AND game_id=?")
                .bind(&a.id)
                .bind(&a.game_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_error)?;
        if current.is_none() {
            return Err("Artwork selection changed.".into());
        }
        if !manual {
            let protected:i64=sqlx::query_scalar("SELECT COUNT(*) FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1 AND manual=1 AND id!=?").bind(&a.game_id).bind(&a.kind).bind(&a.id).fetch_one(&mut *tx).await.map_err(db_error)?;
            if protected > 0 {
                return Ok(());
            }
        }
        if a.kind != "screenshot" {
            sqlx::query("UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind=?")
                .bind(&a.game_id)
                .bind(&a.kind)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        sqlx::query("UPDATE artwork_assets SET relative_path=?,selected=1,manual=MAX(manual,?),updated_at=? WHERE id=?").bind(relative).bind(manual).bind(now()?).bind(&a.id).execute(&mut *tx).await.map_err(db_error)?;
        bump(&mut tx, now()?).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }
    pub async fn select_artwork(&self, id: &str) -> Result<(), String> {
        let a: ArtworkAsset = sqlx::query_as("SELECT * FROM artwork_assets WHERE id=?")
            .bind(id)
            .fetch_one(&self.store.0)
            .await
            .map_err(db_error)?;
        self.cache_asset(&a, true, None).await
    }
    pub async fn artwork_bytes(&self, id: &str) -> Result<Vec<u8>, String> {
        let path: Option<String> =
            sqlx::query_scalar("SELECT relative_path FROM artwork_assets WHERE id=?")
                .bind(id)
                .fetch_one(&self.store.0)
                .await
                .map_err(db_error)?;
        let error = match self
            .cache
            .read(path.as_deref().ok_or("Artwork is not cached yet.")?)
        {
            Ok(bytes) => return Ok(bytes),
            Err(error) => error,
        };
        // The picture in use can't be read (its file was removed or damaged): the newest other picture of
        // the same kind for the game stands in, without changing the person's pick, so the pick shows
        // again if its file comes back. With none, the tile shows its calm placeholder.
        let others: Vec<String> = sqlx::query_scalar(
            "SELECT o.relative_path FROM artwork_assets a JOIN artwork_assets o \
             ON o.game_id=a.game_id AND o.kind=a.kind AND o.id<>a.id AND o.relative_path IS NOT NULL \
             WHERE a.id=? AND a.kind<>'screenshot' ORDER BY o.updated_at DESC, o.id DESC LIMIT 8",
        )
        .bind(id)
        .fetch_all(&self.store.0)
        .await
        .map_err(db_error)?;
        others
            .iter()
            .find_map(|relative| self.cache.read(relative).ok())
            .ok_or(error)
    }
}
pub fn safe_error(error: &ProviderError) -> &'static str {
    match error {
        ProviderError::Safe { code } => code,
        ProviderError::Unavailable { .. } => "provider_unavailable",
        ProviderError::RequestFailed { .. } => "request_failed",
    }
}
fn rank_platform_matches(matches: &mut [MetadataMatch], platform: &str) {
    let expected = platform_key(platform);
    matches.sort_by_key(|candidate| {
        !candidate
            .platforms
            .iter()
            .any(|candidate| platform_key(candidate) == expected)
    });
}

fn platform_key(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
pub fn automatic_match<'a>(
    title: &str,
    ids: &[ExternalIdentifier],
    candidates: &'a [MetadataMatch],
) -> Option<&'a MetadataMatch> {
    let matching: Vec<_> = candidates
        .iter()
        .filter(|c| {
            let shared = c.identifiers.iter().any(|i| ids.contains(i));
            let conflict = c.identifiers.iter().any(|i| {
                ids.iter()
                    .any(|j| i.namespace == j.namespace && i.value != j.value)
            });
            shared
                && !conflict
                && crate::persistence::identity::matching_key(title)
                    == crate::persistence::identity::matching_key(&c.display_name)
        })
        .collect();
    if matching.len() == 1 {
        Some(matching[0])
    } else {
        None
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn title_only_ambiguous_and_editions_never_auto_select() {
        let id = ExternalIdentifier {
            namespace: "steam:appid".into(),
            value: "1".into(),
        };
        let c = MetadataMatch {
            display_name: "Game".into(),
            provider_match_id: "1".into(),
            identifiers: vec![id.clone()],
            ..Default::default()
        };
        assert!(automatic_match("Game", &[], std::slice::from_ref(&c)).is_none());
        assert!(automatic_match(
            "Game Remastered",
            std::slice::from_ref(&id),
            std::slice::from_ref(&c)
        )
        .is_none());
        assert!(
            automatic_match("Game", std::slice::from_ref(&id), &[c.clone(), c.clone()]).is_none()
        );
        assert!(automatic_match("Game", &[id], &[c]).is_some());
    }
    #[test]
    fn manual_search_ranks_platform_context_without_hiding_other_candidates() {
        let mut candidates = vec![
            MetadataMatch {
                provider_match_id: "windows".into(),
                display_name: "Game".into(),
                platforms: vec!["Windows".into()],
                ..Default::default()
            },
            MetadataMatch {
                provider_match_id: "ps2".into(),
                display_name: "Game".into(),
                platforms: vec!["PlayStation 2".into()],
                ..Default::default()
            },
        ];
        rank_platform_matches(&mut candidates, "playstation-2");
        assert_eq!(candidates[0].provider_match_id, "ps2");
        assert_eq!(candidates.len(), 2);
    }
}
