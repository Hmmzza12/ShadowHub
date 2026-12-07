//! Steam's own record of play (minutes and last play, from the most recent account's
//! `localconfig.vdf`), kept up to date without a library refresh: when SHADOW HUB starts, every ten
//! minutes after, and shortly after a game closes (Steam writes the file when it saves). The figures
//! are the store's, kept apart from SHADOW HUB's own sessions; only games already in the library are
//! touched, nothing is added, and nothing is read while a game runs.

use crate::sources::steam::{LocalPlay, LocalSteamScanner};
use sqlx::SqlitePool;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

type ReadPlay = Arc<dyn Fn() -> HashMap<u32, LocalPlay> + Send + Sync>;

#[derive(Clone)]
pub struct SteamPlayRefresh {
    pool: SqlitePool,
    read: ReadPlay,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl SteamPlayRefresh {
    pub fn new(pool: SqlitePool, now: Arc<dyn Fn() -> i64 + Send + Sync>) -> Self {
        Self::with_reader(
            pool,
            Arc::new(|| LocalSteamScanner::default().local_play()),
            now,
        )
    }

    pub fn with_reader(
        pool: SqlitePool,
        read: ReadPlay,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self { pool, read, now }
    }

    /// Writes Steam's figures for every Steam game in the library; returns how many games changed.
    /// A figure Steam does not give leaves the one already kept.
    pub async fn refresh(&self) -> Result<u64, String> {
        let read = self.read.clone();
        let plays = tokio::task::spawn_blocking(move || read())
            .await
            .map_err(|_| "Steam's play figures could not be read.".to_owned())?;
        if plays.is_empty() {
            return Ok(0);
        }
        let db = |error: sqlx::Error| error.to_string();
        let sources: Vec<(String, String)> = sqlx::query_as(
            "SELECT gs.id, gs.external_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id WHERE si.source_type_id='steam'",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        let now = (self.now)();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let mut changed = 0_u64;
        for (source_id, external) in sources {
            let Some(play) = external
                .parse::<u32>()
                .ok()
                .and_then(|app| plays.get(&app).copied())
            else {
                continue;
            };
            let minutes_ms = i64::try_from(play.minutes)
                .ok()
                .and_then(|minutes| minutes.checked_mul(60_000));
            let last_ms = play
                .last_played
                .and_then(|secs| i64::try_from(secs).ok())
                .and_then(|secs| secs.checked_mul(1000));
            if minutes_ms.is_none() && last_ms.is_none() {
                continue;
            }
            let result = sqlx::query(
                "INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance,last_played_at) \
                 VALUES(?2,COALESCE(?1,0),?4,'platform',?3) \
                 ON CONFLICT(game_source_id) DO UPDATE SET reported_ms=COALESCE(?1,reported_playtime.reported_ms),\
                 observed_at=excluded.observed_at,last_played_at=COALESCE(?3,reported_playtime.last_played_at) \
                 WHERE reported_playtime.reported_ms IS NOT COALESCE(?1,reported_playtime.reported_ms) \
                 OR reported_playtime.last_played_at IS NOT COALESCE(?3,reported_playtime.last_played_at)",
            )
            .bind(minutes_ms)
            .bind(&source_id)
            .bind(last_ms)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
            if result.rows_affected() > 0 {
                changed += 1;
            }
        }
        if changed > 0 {
            sqlx::query(
                "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
            )
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        }
        tx.commit().await.map_err(db)?;
        Ok(changed)
    }

    /// The background worker: a first read a few seconds after start, then every ten minutes, and again
    /// about a minute after a game stops. Nothing is read while a game runs.
    pub async fn run(
        self,
        launches: crate::application::launch_service::LaunchService,
        stopping: Arc<AtomicBool>,
    ) {
        tokio::time::sleep(Duration::from_secs(4)).await;
        let mut was_playing = false;
        let mut waited = u64::MAX;
        while !stopping.load(Ordering::Acquire) {
            let playing = launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            let due = if was_playing && !playing {
                // A game just closed: Steam saves its file a little later.
                tokio::time::sleep(Duration::from_secs(60)).await;
                true
            } else {
                waited >= 600
            };
            was_playing = playing;
            if due && !playing {
                match self.refresh().await {
                    Ok(changed) => {
                        tracing::info!(
                            event = "steam_play_refreshed",
                            changed,
                            "Steam play figures refreshed"
                        )
                    }
                    Err(error) => {
                        tracing::warn!(event = "steam_play_refresh_failed", message = %error, "Steam play figures skipped")
                    }
                }
                waited = 0;
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
            waited = waited.saturating_add(5);
        }
    }
}
