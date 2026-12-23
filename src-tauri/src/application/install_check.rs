//! Is every installed game still here? A scan only reports the games it finds, so a game that was
//! uninstalled would keep its Play button for ever. This looks at each installed copy again: at start, when
//! the window is used again, after a scan and when Play is pressed. The stores' own modules say whether a
//! copy is still there; the drive is looked at first, because a drive that is not connected is not an
//! uninstalled game. Only the installed state changes: the game, its play time, achievements, art and saves
//! stay as they are.
use crate::{
    domain::SourceInstanceId,
    infrastructure::volumes::{Volume, Volumes},
    plugins::{InstalledCopy, LibrarySourceRegistry, Presence},
};
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex as StdMutex},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Notify};

/// How long the drives may take to answer. A sleeping disk needs a few seconds; a network share that is gone
/// can hang for much longer.
const DRIVE_WAIT: Duration = Duration::from_secs(10);
/// How long an answer that came too late is used instead of asking that drive again.
const LATE_ANSWER: Duration = Duration::from_secs(60);
/// How long one store's files may take to read.
const SOURCE_WAIT: Duration = Duration::from_secs(15);
/// A source is scanned again for games found in a new place at most this often.
const RESCAN_GAP: Duration = Duration::from_secs(120);

/// Which copies to look at.
#[derive(Clone, Copy, Debug)]
pub enum Scope<'a> {
    All,
    Source(&'a SourceInstanceId),
    Game(&'a str),
}

/// What a look at the library found out.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CheckOutcome {
    /// Something the page shows changed.
    pub changed: bool,
    /// Sources that have a game somewhere the library does not know yet.
    pub rescan: BTreeSet<String>,
}

#[derive(FromRow)]
struct CopyRow {
    game_source_id: String,
    source_instance_id: String,
    external_id: String,
    installation_id: Option<String>,
    location_key: Option<String>,
    install_path: Option<String>,
    state: Option<String>,
    presence: Option<String>,
    volume: Option<i64>,
}

/// Drives that did not answer in time.
#[derive(Default)]
struct SlowDrives {
    /// Not asked again until they answer.
    waiting: HashSet<PathBuf>,
    late: HashMap<PathBuf, (Volume, Instant)>,
}

#[derive(Clone)]
pub struct InstallCheck {
    pool: SqlitePool,
    registry: Arc<LibrarySourceRegistry>,
    volumes: Arc<dyn Volumes>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    /// One look at a time.
    turn: Arc<Mutex<()>>,
    wanted: Arc<Notify>,
    slow: Arc<StdMutex<SlowDrives>>,
}

impl InstallCheck {
    pub fn new(
        pool: SqlitePool,
        registry: Arc<LibrarySourceRegistry>,
        volumes: Arc<dyn Volumes>,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            registry,
            volumes,
            clock,
            turn: Arc::default(),
            wanted: Arc::default(),
            slow: Arc::default(),
        }
    }

    /// Asks for a look at the whole library soon. Requests that arrive while one is running become one.
    pub fn request(&self) {
        self.wanted.notify_one();
    }

    /// Looks at the library each time it is asked to, and scans a source that has a game in a new place.
    pub async fn run(self, scans: super::ScanCoordinator) {
        let mut scanned: HashMap<String, Instant> = HashMap::new();
        loop {
            self.wanted.notified().await;
            let outcome = match self.check(Scope::All).await {
                Ok(outcome) => outcome,
                Err(message) => {
                    tracing::warn!(event = "install_check_failed", message = %message, "Installed games could not be looked at");
                    continue;
                }
            };
            if outcome.changed {
                crate::events::notify("installs");
            }
            for source in outcome.rescan {
                if scanned
                    .get(&source)
                    .is_some_and(|at| at.elapsed() < RESCAN_GAP)
                {
                    continue;
                }
                scanned.insert(source.clone(), Instant::now());
                let _ = scans
                    .start_scan(&SourceInstanceId::new(source.as_str()))
                    .await;
            }
        }
    }

    /// The look that follows a scan. The caller tells the page.
    pub(super) async fn after_scan(&self, source: &SourceInstanceId) {
        if let Err(message) = self.check(Scope::Source(source)).await {
            tracing::warn!(event = "install_check_failed", message = %message, "Installed games could not be looked at");
        }
    }

    /// Looks at one game before it starts, and tells the page when something changed.
    pub async fn check_game(&self, game: &str) {
        match self.check(Scope::Game(game)).await {
            Ok(outcome) if outcome.changed => crate::events::notify("installs"),
            Ok(_) => {}
            Err(message) => {
                tracing::warn!(event = "install_check_failed", message = %message, "The game's files could not be looked at");
            }
        }
    }

    pub async fn check(&self, scope: Scope<'_>) -> Result<CheckOutcome, String> {
        let _turn = self.turn.lock().await;
        let (source, game) = match scope {
            Scope::All => (None, None),
            Scope::Source(id) => (Some(id.as_str()), None),
            Scope::Game(id) => (None, Some(id)),
        };
        let rows: Vec<CopyRow> = sqlx::query_as(
            "SELECT gs.id AS game_source_id, gs.source_instance_id, gs.external_id, i.id AS installation_id, \
                    i.location_key, i.install_path, i.state, c.presence, c.volume \
             FROM game_sources gs \
             LEFT JOIN installations i ON i.game_source_id=gs.id \
             LEFT JOIN installation_checks c ON c.installation_id=i.id \
             WHERE (?1 IS NULL OR gs.source_instance_id=?1) AND (?2 IS NULL OR gs.game_id=?2) \
             ORDER BY gs.id, i.id",
        )
        .bind(source)
        .bind(game)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The installed games could not be read.".to_owned())?;

        let roots: Vec<Option<PathBuf>> = rows.iter().map(|row| self.root_of(row)).collect();
        let drives = self.drives(roots.iter().flatten().cloned().collect()).await;
        let volume = |index: usize| -> Option<Volume> {
            roots[index]
                .as_ref()
                .and_then(|root| drives.get(root))
                .copied()
        };

        // The stores say what they know about the copies whose drive answers. Nothing is said about a drive
        // that has not answered yet; its games stay as they are until it does.
        let mut asked: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (index, row) in rows.iter().enumerate() {
            if roots[index].is_none() || matches!(volume(index), Some(Volume::Connected(_))) {
                asked
                    .entry(&row.source_instance_id)
                    .or_default()
                    .push(index);
            }
        }
        let mut found: Vec<Option<Presence>> = vec![None; rows.len()];
        for (source, indexes) in asked {
            let Some(source) = self.registry.get(&source.into()).cloned() else {
                continue;
            };
            let copies = indexes
                .iter()
                .map(|index| InstalledCopy {
                    source_game_id: rows[*index].external_id.clone(),
                    location_key: rows[*index].location_key.clone().unwrap_or_default(),
                    install_path: rows[*index].install_path.clone().map(PathBuf::from),
                })
                .collect();
            // On its own task: a store's module that fails or hangs leaves its games as they are.
            let answer = tokio::time::timeout(
                SOURCE_WAIT,
                tokio::spawn(async move { source.presence(copies).await }),
            )
            .await;
            let Ok(Ok(answer)) = answer else { continue };
            if answer.len() != indexes.len() {
                continue;
            }
            for (index, presence) in indexes.into_iter().zip(answer) {
                found[index] = Some(presence);
            }
        }

        // A copy found in a new place matters only when none of the known places has the game.
        let here: HashSet<&str> = rows
            .iter()
            .zip(&found)
            .filter(|(_, presence)| **presence == Some(Presence::Present))
            .map(|(row, _)| row.game_source_id.as_str())
            .collect();
        let mut outcome = CheckOutcome::default();
        let mut writes = Vec::new();
        for (index, row) in rows.iter().enumerate() {
            if found[index] == Some(Presence::FoundElsewhere)
                && !here.contains(row.game_source_id.as_str())
            {
                outcome.rescan.insert(row.source_instance_id.clone());
            }
            let (Some(installation), Some(state)) = (&row.installation_id, &row.state) else {
                continue;
            };
            let serial = match volume(index) {
                Some(Volume::Connected(serial)) => serial.map(i64::from),
                _ => None,
            };
            let presence = if volume(index) == Some(Volume::Away) {
                Some("away")
            } else {
                match found[index] {
                    Some(Presence::Present) => Some("present"),
                    // Another drive under the same letter: the game's own drive is not connected.
                    Some(Presence::Gone | Presence::FoundElsewhere)
                        if row.volume.is_some() && serial.is_some() && row.volume != serial =>
                    {
                        Some("away")
                    }
                    Some(Presence::Gone | Presence::FoundElsewhere) => Some("gone"),
                    Some(Presence::Unknown) if row.presence.as_deref() == Some("away") => {
                        Some("unknown")
                    }
                    Some(Presence::Unknown) | None => None,
                }
            };
            let Some(presence) = presence else { continue };
            let known = row.presence.as_deref();
            let next = match presence {
                "present" => "installed",
                "gone" => "not_installed",
                // An uninstalled game stays uninstalled when its drive is unplugged later.
                "away"
                    if known == Some("gone") || (known.is_none() && state == "not_installed") =>
                {
                    continue
                }
                // A scan that ran without the drive forgets that the game was installed; this does not.
                "away" if known.is_some() => "installed",
                _ => state.as_str(),
            };
            // The drive a copy is on is learned only while the copy is there.
            let serial = if presence == "present" {
                serial.or(row.volume)
            } else {
                row.volume
            };
            let shown = next != state || (presence == "away") != (known == Some("away"));
            if shown || known != Some(presence) || serial != row.volume {
                outcome.changed |= shown;
                writes.push((installation, state, next, presence, serial));
            }
        }
        if writes.is_empty() {
            return Ok(outcome);
        }

        let now = (self.clock)();
        let failed = |_| "The installed games could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(failed)?;
        for (installation, state, next, presence, serial) in writes {
            // Only over the state that was read: a scan that finished meanwhile knows better.
            let fresh = sqlx::query(
                "UPDATE installations SET state=?, updated_at=MAX(updated_at, ?) WHERE id=? AND state=?",
            )
            .bind(next)
            .bind(now)
            .bind(installation)
            .bind(state)
            .execute(&mut *tx)
            .await
            .map_err(failed)?
            .rows_affected();
            if fresh == 0 {
                continue;
            }
            sqlx::query(
                "INSERT INTO installation_checks(installation_id,presence,volume,checked_at) VALUES(?,?,?,?) \
                 ON CONFLICT(installation_id) DO UPDATE SET \
                 presence=excluded.presence,volume=excluded.volume,checked_at=excluded.checked_at",
            )
            .bind(installation)
            .bind(presence)
            .bind(serial)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(failed)?;
        }
        if outcome.changed {
            sqlx::query(
                "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
            )
            .execute(&mut *tx)
            .await
            .map_err(failed)?;
        }
        tx.commit().await.map_err(failed)?;
        Ok(outcome)
    }

    /// The drive a copy is on: its folder's, or its location's when that is a folder (a Steam library).
    fn root_of(&self, row: &CopyRow) -> Option<PathBuf> {
        [&row.install_path, &row.location_key]
            .into_iter()
            .flatten()
            .find_map(|path| self.volumes.root(std::path::Path::new(path)))
    }

    /// Asks every drive at once. One that has not answered in time is left out, and looked at again when its
    /// answer comes.
    async fn drives(&self, roots: BTreeSet<PathBuf>) -> BTreeMap<PathBuf, Volume> {
        let mut answers = BTreeMap::new();
        let mut asked = Vec::new();
        for root in roots {
            {
                let Ok(mut slow) = self.slow.lock() else {
                    continue;
                };
                if let Some((state, at)) = slow.late.remove(&root) {
                    if at.elapsed() < LATE_ANSWER {
                        answers.insert(root, state);
                        continue;
                    }
                }
                if !slow.waiting.insert(root.clone()) {
                    continue;
                }
            }
            let (volumes, slow, wanted, drive) = (
                self.volumes.clone(),
                self.slow.clone(),
                self.wanted.clone(),
                root.clone(),
            );
            let started = Instant::now();
            asked.push((
                root,
                tokio::task::spawn_blocking(move || {
                    let state = volumes.state(&drive);
                    if let Ok(mut slow) = slow.lock() {
                        slow.waiting.remove(&drive);
                        if started.elapsed() >= DRIVE_WAIT {
                            slow.late.insert(drive, (state, Instant::now()));
                            wanted.notify_one();
                        }
                    }
                    state
                }),
            ));
        }
        let deadline = tokio::time::Instant::now() + DRIVE_WAIT;
        for (root, answer) in asked {
            if let Ok(Ok(state)) = tokio::time::timeout_at(deadline, answer).await {
                answers.insert(root, state);
            }
        }
        answers
    }
}

/// Why a game cannot start from one of its sources, when that is about where its files are.
pub async fn missing_reason(pool: &SqlitePool, game_source_id: &str) -> Option<&'static str> {
    let copies: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT i.state, c.presence FROM installations i \
         LEFT JOIN installation_checks c ON c.installation_id=i.id WHERE i.game_source_id=?",
    )
    .bind(game_source_id)
    .fetch_all(pool)
    .await
    .ok()?;
    let away = |presence: &Option<String>| presence.as_deref() == Some("away");
    if copies
        .iter()
        .any(|(state, presence)| state == "installed" && !away(presence))
    {
        return None;
    }
    if copies.iter().any(|(_, presence)| away(presence)) {
        Some("The drive this game is on isn’t connected.")
    } else if !copies.is_empty() && copies.iter().all(|(state, _)| state == "not_installed") {
        Some("This game isn’t installed any more.")
    } else {
        None
    }
}
