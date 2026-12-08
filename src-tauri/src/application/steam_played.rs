//! Games played on Steam but not installed, added without anyone pressing refresh. Steam's own files
//! (`localconfig.vdf`) hold the play of every app a person has used; this looks for the ones that are not in
//! the library yet, asks Steam's public store (no key) which of them are games and what they are called,
//! and then starts the Steam scan through the scan coordinator, whose source lists them as "Not
//! installed" from the store's answers. The first look is a few seconds after start, then every ten minutes
//! and a minute after a game closes; nothing is asked or read while a game runs, and no scan is started for
//! a game list it already started one for within the hour.

use crate::{
    application::{launch_service::LaunchService, ScanCoordinator},
    domain::SourceInstanceId,
    sources::steam::{catalog::SteamCatalog, LocalPlay, LocalSteamScanner},
};
use sqlx::SqlitePool;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

type ReadPlay = Arc<dyn Fn() -> HashMap<u32, LocalPlay> + Send + Sync>;
const SCAN_AGAIN_MS: i64 = 3_600_000;

#[derive(Clone)]
pub struct SteamPlayedGames {
    pool: SqlitePool,
    read: ReadPlay,
    catalog: Arc<dyn SteamCatalog>,
    scans: ScanCoordinator,
    instance: SourceInstanceId,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// The games a scan was last started for, and when.
    last: Arc<Mutex<(BTreeSet<u32>, i64)>>,
}

impl SteamPlayedGames {
    pub fn new(
        pool: SqlitePool,
        catalog: Arc<dyn SteamCatalog>,
        scans: ScanCoordinator,
        instance: SourceInstanceId,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self::with_reader(
            pool,
            Arc::new(|| LocalSteamScanner::default().local_play()),
            catalog,
            scans,
            instance,
            now,
        )
    }

    pub fn with_reader(
        pool: SqlitePool,
        read: ReadPlay,
        catalog: Arc<dyn SteamCatalog>,
        scans: ScanCoordinator,
        instance: SourceInstanceId,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            read,
            catalog,
            scans,
            instance,
            now,
            last: Arc::default(),
        }
    }

    /// One look. Returns how many games a scan was started for (0 when there is nothing to add, the
    /// scan could not start now, or the store could not be asked).
    pub async fn look(&self) -> Result<usize, String> {
        let db = |_| "The Steam library could not be read.".to_owned();
        let enabled: Option<bool> =
            sqlx::query_scalar("SELECT enabled FROM source_instances WHERE id=?")
                .bind(self.instance.as_str())
                .fetch_optional(&self.pool)
                .await
                .map_err(db)?;
        if enabled == Some(false) {
            return Ok(0);
        }
        let read = self.read.clone();
        let plays = tokio::task::spawn_blocking(move || read())
            .await
            .unwrap_or_default();
        // Apps with play that no Steam game of the library is.
        let known: HashSet<u32> = sqlx::query_scalar::<_, String>(
            "SELECT gs.external_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id WHERE si.source_type_id='steam'",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?
        .iter()
        .filter_map(|id| id.parse().ok())
        .collect();
        let mut missing: Vec<u32> = plays
            .iter()
            .filter(|(app, play)| play.minutes > 0 && !known.contains(*app))
            .map(|(app, _)| *app)
            .collect();
        missing.sort_unstable();
        if missing.is_empty() {
            return Ok(0);
        }
        let unasked = self.catalog.unasked(&missing).await;
        if !unasked.is_empty() {
            self.catalog.ask(&unasked).await?;
        }
        let addable: BTreeSet<u32> = self.catalog.games(&missing).await.into_keys().collect();
        if addable.is_empty() {
            return Ok(0);
        }
        let now = (self.now)();
        {
            let last = self.last.lock().expect("played games");
            if last.0 == addable && now - last.1 < SCAN_AGAIN_MS {
                return Ok(0);
            }
        }
        match self.scans.start_scan(&self.instance).await {
            Ok(_) => {
                *self.last.lock().expect("played games") = (addable.clone(), now);
                Ok(addable.len())
            }
            // Another scan is running, scans are paused, or Steam is not a source here: the games are
            // added by a later look.
            Err(_) => Ok(0),
        }
    }

    pub async fn run(self, launches: LaunchService, stopping: Arc<AtomicBool>) {
        tokio::time::sleep(Duration::from_secs(10)).await;
        let mut was_playing = false;
        let mut waited = u64::MAX;
        while !stopping.load(Ordering::Acquire) {
            let playing = launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            let due = if was_playing && !playing {
                tokio::time::sleep(Duration::from_secs(60)).await;
                true
            } else {
                waited >= 600
            };
            was_playing = playing;
            if due && !playing {
                match self.look().await {
                    // Counts only: no names, no app numbers.
                    Ok(added) if added > 0 => tracing::info!(
                        event = "steam_played_games_found",
                        games = added,
                        "Played Steam games that are not installed are being added"
                    ),
                    Ok(_) => {}
                    Err(error) => {
                        tracing::warn!(event = "steam_played_games_skipped", message = %error, "Played Steam games skipped")
                    }
                }
                waited = 0;
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
            waited = waited.saturating_add(5);
        }
    }
}
