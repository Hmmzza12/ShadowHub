//! Local achievement files (rule 27): the achievement files Steam emulators and similar tools keep on this
//! PC, read read-only. A game's file is found by its Steam app number (in the shared folders, or in the
//! game's own install folder) and only says which achievements are unlocked and when; names, descriptions
//! and icons come from Steam's public list, the same one the Steam lists use.
//!
//! The list this provider keeps is not shown in place of a game's Steam list: it adds the unlocks it knows
//! to the list a game shows (each such row tagged LOCAL), and is shown on its own only for a game no other
//! list has anything for. Nothing here writes, moves or deletes those files.
//!
//! Self-contained: core code knows it only through [`AchievementProvider`], so it could move to an
//! extension later.
pub mod formats;
pub mod places;
pub mod settings;

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, RwLock,
    },
};

use async_trait::async_trait;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::{
    domain::{
        Achievement, AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult,
        AchievementSnapshot, AchievementUnlockState, Availability, GameIdentity, ProviderError,
        ProviderId,
    },
    persistence::achievements::AchievementStore,
    plugins::AchievementProvider,
};

use super::{
    failure, steam_achievements::steam_app_id, steam_public_list::SteamPublicListProvider,
};
use places::{Found, Roots};

pub const PROVIDER_ID: &str = "achievement-files";
const TURNED_OFF: &str = "Local achievement files are turned off in Settings.";
const NO_NAMES: &str =
    "Local achievement files were found, but the achievement names could not be loaded. Check your connection and refresh.";
/// Lists whose definitions a game may already have, used when the public list can't be reached.
const STEAM_LISTS: [&str; 3] = [
    "steam-achievements",
    "steam-local-achievements",
    "steam-public-list",
];

/// One unlock after every file of a game was read: unlocked when any file says so, at the earliest
/// believable time any of them gives.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Merged {
    unlocked_at: Option<i64>,
}

fn merge(lists: Vec<Vec<formats::FileUnlock>>) -> BTreeMap<String, Merged> {
    let mut out: BTreeMap<String, Merged> = BTreeMap::new();
    for unlock in lists.into_iter().flatten() {
        let key = unlock.name.trim().to_lowercase();
        if key.is_empty() {
            continue;
        }
        let entry = out.entry(key).or_insert(Merged { unlocked_at: None });
        entry.unlocked_at = match (entry.unlocked_at, unlock.unlocked_at) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
    }
    out
}

/// What Settings shows.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    pub label: String,
    pub path: String,
    pub apps: usize,
    /// A folder the person added (it can be removed).
    pub added: bool,
    /// False when an added folder can't be reached now: its unlocks are kept.
    pub available: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesSettingsView {
    pub enabled: bool,
    pub folders: Vec<FolderView>,
    pub last_read_at: Option<i64>,
}

pub struct AchievementFilesProvider {
    id: ProviderId,
    pool: SqlitePool,
    public: Option<Arc<SteamPublicListProvider>>,
    roots: Option<Roots>,
    enabled: AtomicBool,
    /// Games that are not a Steam app but whose install folder names one (steam_appid.txt, steam_settings,
    /// an emulator's settings file): game id to app number. Filled by [`Self::games_with_files`].
    folder_apps: RwLock<HashMap<String, u32>>,
    /// Games with unlocks from an earlier read. One whose folder can't be reached now (so its app number is
    /// not known) still shows them.
    read_before: RwLock<HashSet<String>>,
}

impl AchievementFilesProvider {
    pub async fn new(
        pool: SqlitePool,
        public: Option<Arc<SteamPublicListProvider>>,
    ) -> Result<Self, String> {
        Self::with_roots(pool, public, Roots::this_pc()).await
    }

    /// The same, looking under other folders than this PC's own (tests).
    pub async fn with_roots(
        pool: SqlitePool,
        public: Option<Arc<SteamPublicListProvider>>,
        roots: Option<Roots>,
    ) -> Result<Self, String> {
        let stored = settings::load(&pool).await?;
        let provider = Self {
            id: PROVIDER_ID.into(),
            pool,
            public,
            roots,
            enabled: AtomicBool::new(stored.enabled),
            folder_apps: RwLock::new(HashMap::new()),
            read_before: RwLock::new(HashSet::new()),
        };
        provider.games_with_unlocks().await;
        Ok(provider)
    }

    fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    fn folder_app(&self, game_id: &str) -> Option<u32> {
        self.folder_apps
            .read()
            .ok()
            .and_then(|map| map.get(game_id).copied())
    }

    fn app_id(&self, game: &GameIdentity) -> Option<u32> {
        steam_app_id(game).or_else(|| self.folder_app(game.canonical_id.as_str()))
    }

    pub async fn settings_view(&self) -> Result<FilesSettingsView, String> {
        let stored = settings::load(&self.pool).await?;
        let roots = self.roots.clone();
        let added = stored.folders.clone();
        let known = tokio::task::spawn_blocking(move || {
            roots
                .map(|roots| places::known_folders(&roots, &added))
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        Ok(FilesSettingsView {
            enabled: stored.enabled,
            folders: known
                .into_iter()
                .map(|folder| FolderView {
                    label: folder.kind.label().to_owned(),
                    path: folder.path.display().to_string(),
                    apps: folder.apps,
                    added: folder.kind == places::Kind::Added,
                    available: folder.available,
                })
                .collect(),
            last_read_at: stored.last_read_at,
        })
    }

    pub async fn set_enabled(&self, enabled: bool, now: i64) -> Result<(), String> {
        settings::set_enabled(&self.pool, enabled, now).await?;
        self.enabled.store(enabled, Ordering::Release);
        Ok(())
    }

    pub async fn add_folder(&self, path: &std::path::Path, now: i64) -> Result<(), String> {
        settings::add_folder(&self.pool, path, now).await
    }

    pub async fn remove_folder(&self, path: &str) -> Result<(), String> {
        settings::remove_folder(&self.pool, path).await
    }

    /// Whether this game's local setup saves the game but isn't recording its achievements (the note on its
    /// Achievements tab). Reads names and dates only; never while the switch is off.
    pub async fn not_recording(&self, game_id: &str) -> bool {
        let Some(roots) = self.roots.clone().filter(|_| self.is_enabled()) else {
            return false;
        };
        let app_id = AchievementStore::new(self.pool.clone())
            .steam_app(game_id)
            .await
            .ok()
            .flatten()
            .map(|app| app.app_id)
            .or_else(|| self.folder_app(game_id));
        let installs = install_folders(&self.pool, game_id).await;
        tokio::task::spawn_blocking(move || places::not_recording(&roots, &installs, app_id))
            .await
            .unwrap_or(false)
    }

    /// Games this list has read achievements for.
    pub async fn games_read(&self) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT DISTINCT game_id FROM achievement_definitions WHERE provider_id=? ORDER BY game_id",
        )
        .bind(PROVIDER_ID)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
    }

    /// Games that have unlocks from an earlier read of their files.
    async fn games_with_unlocks(&self) -> Vec<String> {
        let games: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT game_id FROM achievement_observations \
             WHERE provider_id=? AND unlock_state='unlocked' \
               AND game_id NOT IN (SELECT game_id FROM removed_games) ORDER BY game_id",
        )
        .bind(PROVIDER_ID)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default();
        if let Ok(mut known) = self.read_before.write() {
            *known = games.iter().cloned().collect();
        }
        games
    }

    /// Every game "Read now" looks at: the ones with a file, and the ones that had one before (its unlocks
    /// are cleared when the file is really gone).
    pub async fn games_to_read(&self) -> Vec<String> {
        if !self.is_enabled() {
            return Vec::new();
        }
        let mut games = self.games_with_files().await;
        for game in self.games_with_unlocks().await {
            if !games.contains(&game) {
                games.push(game);
            }
        }
        games
    }

    /// Every library game (not one removed from it) that has a local achievement file: a game whose Steam app has a folder in the
    /// shared or added folders, or (for games not in a Steam library) whose install folder holds one. Also
    /// learns the app number of games that are not a Steam app but whose folder names one.
    pub async fn games_with_files(&self) -> Vec<String> {
        if !self.is_enabled() {
            return Vec::new();
        }
        let Some(roots) = self.roots.clone() else {
            return Vec::new();
        };
        let added = settings::load(&self.pool)
            .await
            .map(|stored| stored.folders)
            .unwrap_or_default();
        let store = AchievementStore::new(self.pool.clone());
        let games: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM games WHERE id NOT IN (SELECT game_id FROM removed_games) ORDER BY id",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default();
        let mut apps: Vec<(String, Option<crate::domain::SteamApp>, Vec<PathBuf>)> = Vec::new();
        for game in games {
            let app = store.steam_app(&game).await.ok().flatten();
            let installs = if app.is_some_and(|app| app.in_library) {
                Vec::new()
            } else {
                install_folders(&self.pool, &game).await
            };
            apps.push((game, app, installs));
        }
        let (found, learned) = tokio::task::spawn_blocking(move || {
            let shared: std::collections::BTreeSet<u32> =
                places::shared_app_ids(&roots, &added).into_iter().collect();
            let mut found = Vec::new();
            let mut learned = HashMap::new();
            for (game, app, installs) in apps {
                let mut app_id = app.map(|app| app.app_id);
                let mut has = false;
                for install in &installs {
                    let folder = places::game_folder(install, app_id);
                    if app_id.is_none() {
                        if let Some(id) = folder.app_id {
                            app_id = Some(id);
                            learned.insert(game.clone(), id);
                        }
                    }
                    has |= !folder.files.is_empty();
                }
                if has || app_id.is_some_and(|id| shared.contains(&id)) {
                    found.push(game);
                }
            }
            (found, learned)
        })
        .await
        .unwrap_or_default();
        if let Ok(mut map) = self.folder_apps.write() {
            *map = learned;
        }
        found
    }

    /// Names, descriptions and icons for an app: Steam's public list, else what a Steam list of this game
    /// already has.
    async fn definitions(&self, game_id: &str, app_id: u32) -> Option<Vec<AchievementDefinition>> {
        if let Some(public) = &self.public {
            if let Ok(Some(list)) = public.definitions_for(app_id).await {
                if !list.is_empty() {
                    return Some(list);
                }
            }
        }
        for provider in STEAM_LISTS {
            let rows = sqlx::query_as::<
                _,
                (
                    String,
                    String,
                    Option<String>,
                    bool,
                    Option<String>,
                    Option<String>,
                    Option<f64>,
                ),
            >(
                "SELECT achievement_id,display_name,description,hidden,icon_url,icon_locked_url,global_percent \
                 FROM achievement_definitions WHERE game_id=? AND provider_id=? ORDER BY achievement_id",
            )
            .bind(game_id)
            .bind(provider)
            .fetch_all(&self.pool)
            .await
            .unwrap_or_default();
            if !rows.is_empty() {
                return Some(
                    rows.into_iter()
                        .map(|(id, name, description, hidden, icon, locked, percent)| {
                            AchievementDefinition {
                                id,
                                display_name: name,
                                description,
                                hidden,
                                icon_url: icon,
                                icon_locked_url: locked,
                                global_percent: percent,
                            }
                        })
                        .collect(),
                );
            }
        }
        None
    }
}

/// A game's install folders the library knows, there or not; `None` is one whose place is not known any more.
async fn install_places(pool: &SqlitePool, game_id: &str) -> Vec<Option<PathBuf>> {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT DISTINCT i.install_path FROM installations i JOIN game_sources gs ON gs.id=i.game_source_id \
         WHERE gs.game_id=? ORDER BY i.install_path IS NULL,i.install_path LIMIT 8",
    )
    .bind(game_id)
    .fetch_all(pool)
    .await
    // Not readable now: one unknown place, so nothing is taken for gone.
    .unwrap_or_else(|_| vec![None])
    .into_iter()
    .map(|path| path.map(PathBuf::from))
    .collect()
}

fn on_this_pc(places: &[Option<PathBuf>]) -> Vec<PathBuf> {
    places
        .iter()
        .flatten()
        .filter(|path| path.is_dir())
        .cloned()
        .collect()
}

/// A game's install folders that are there now.
async fn install_folders(pool: &SqlitePool, game_id: &str) -> Vec<PathBuf> {
    on_this_pc(&install_places(pool, game_id).await)
}

fn now_ms() -> Result<i64, ProviderError> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .ok_or(failure("clock_invalid"))
}

#[async_trait]
impl AchievementProvider for AchievementFilesProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "Local achievement files"
    }

    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Local
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(if self.is_enabled() && self.roots.is_some() {
            Availability::Available
        } else {
            Availability::Unavailable {
                reason: TURNED_OFF.into(),
            }
        })
    }

    fn supports(&self, game: &GameIdentity) -> bool {
        self.is_enabled()
            && (self.app_id(game).is_some()
                || self
                    .read_before
                    .read()
                    .is_ok_and(|games| games.contains(game.canonical_id.as_str())))
    }

    /// The same achievement names as Steam's lists: ticks by hand stay one set.
    fn tick_scope(&self) -> &str {
        ""
    }

    fn badge(&self) -> &str {
        "LOCAL"
    }

    fn overlays_list(&self) -> bool {
        true
    }

    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        let context = AchievementRefreshContext::new(Default::default());
        let legacy = |snapshot: AchievementSnapshot| {
            let unlocked: std::collections::BTreeSet<String> = snapshot
                .observations
                .iter()
                .filter(|o| o.state == AchievementUnlockState::Unlocked)
                .map(|o| o.id.clone())
                .collect();
            snapshot
                .definitions
                .into_iter()
                .map(|definition| Achievement {
                    unlocked: unlocked.contains(&definition.id),
                    provider_achievement_id: definition.id,
                    name: definition.display_name,
                })
                .collect()
        };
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
        if !self.is_enabled() {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: TURNED_OFF.into(),
            });
        }
        let Some(roots) = self.roots.clone() else {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: TURNED_OFF.into(),
            });
        };
        let game_id = game.canonical_id.as_str().to_owned();
        let known_app = self.app_id(game);
        let stored = settings::load(&self.pool).await;
        let settings_read = stored.is_ok();
        let added = stored.map(|stored| stored.folders).unwrap_or_default();
        let install_places = install_places(&self.pool, &game_id).await;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        // Finding and reading the files is plain file work, kept off the async threads.
        let (app_id, unlocks, away) = tokio::task::spawn_blocking(move || {
            let installs = on_this_pc(&install_places);
            let mut app_id = known_app;
            let mut files: Vec<Found> = Vec::new();
            for install in &installs {
                let folder = places::game_folder(install, app_id);
                app_id = app_id.or(folder.app_id);
                files.extend(folder.files);
            }
            if let Some(id) = app_id {
                for found in places::shared_files(&roots, &added, id) {
                    if !files.iter().any(|f| f.path == found.path) {
                        files.push(found);
                    }
                }
            }
            let read: Vec<_> = files
                .iter()
                .map(|found| {
                    // The kind and the file's own name only: folder names can name the tool behind them.
                    let file = found
                        .path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or_default();
                    match formats::read_checked(&found.path, found.format) {
                        Ok(unlocks) => {
                            tracing::info!(event = "achievement_file_read", kind = found.kind.label(), app_id = ?app_id, file, unlocked = unlocks.len(), "Read a local achievement file");
                            unlocks
                        }
                        Err(reason) => {
                            tracing::warn!(event = "achievement_file_unreadable", kind = found.kind.label(), app_id = ?app_id, file, reason, "A local achievement file could not be read");
                            Vec::new()
                        }
                    }
                })
                .collect();
            let any_file = !files.is_empty();
            let away = !any_file
                && (!settings_read || places::any_away(&roots, &added, &install_places, app_id));
            (app_id, any_file.then(|| merge(read)), away)
        })
        .await
        .map_err(|_| failure("read_failed"))?;
        let observed_at = now_ms()?;
        let _ = settings::note_read(&self.pool, observed_at).await;
        let empty = AchievementSnapshot {
            definitions: Vec::new(),
            observations: Vec::new(),
            observed_at,
        };
        // No file is left for this game, and every place it could be was looked at: what the files unlocked is
        // cleared. While a drive or folder can't be reached, it is kept. Ticks by hand and Steam's own unlocks
        // are other records, never touched here.
        if unlocks.is_none() {
            if away {
                tracing::info!(event = "achievement_files_away", game_id = %game_id, "A folder can't be reached, so earlier local unlocks are kept");
            } else {
                let cleared = AchievementStore::new(self.pool.clone())
                    .clear_unlocks(&game_id, PROVIDER_ID, observed_at)
                    .await
                    .map_err(|_| failure("clear_failed"))?;
                if cleared > 0 {
                    tracing::info!(event = "achievement_files_gone", game_id = %game_id, cleared, "Local achievement files are gone, so their unlocks were cleared");
                }
            }
        }
        // No file for this game: an empty list (nothing to add, nothing to show).
        let (Some(app_id), Some(unlocks)) = (app_id, unlocks) else {
            return Ok(AchievementRefreshResult::Complete(empty));
        };
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        let Some(definitions) = self.definitions(&game_id, app_id).await else {
            tracing::warn!(event = "achievement_files_no_names", app_id, unlocked = unlocks.len(), "Local achievement files were found, but the game's achievement names are not on this PC");
            return Ok(AchievementRefreshResult::Unavailable {
                reason: NO_NAMES.into(),
            });
        };
        let known: std::collections::HashSet<String> = definitions
            .iter()
            .map(|definition| definition.id.to_lowercase())
            .collect();
        let unmatched = unlocks.keys().filter(|name| !known.contains(*name)).count();
        tracing::info!(
            event = "achievement_files_matched",
            app_id,
            unlocked = unlocks.len() - unmatched,
            unmatched,
            "Local achievement files matched to the game's list"
        );
        let observations = definitions
            .iter()
            .map(|definition| {
                let found = unlocks.get(&definition.id.to_lowercase());
                AchievementObservation {
                    id: definition.id.clone(),
                    state: if found.is_some() {
                        AchievementUnlockState::Unlocked
                    } else {
                        AchievementUnlockState::Locked
                    },
                    unlocked_at: found.and_then(|unlock| unlock.unlocked_at),
                    progress: None,
                }
            })
            .collect();
        Ok(AchievementRefreshResult::Complete(AchievementSnapshot {
            definitions,
            observations,
            observed_at,
        }))
    }
}
