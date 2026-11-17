use super::{
    play_watcher::{WatchAction, Watcher},
    ScanCoordinator,
};
use crate::{
    domain::{Availability, LaunchTarget, SourceGameRef},
    infrastructure::launch::{candidates, reparse, Launcher, ProcessEnumerator},
    persistence::playtime::{now_ms, PlaytimeStore},
    plugins::{LibrarySourceRegistry, StoreHandoff},
};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::{broadcast, Mutex, OwnedSemaphorePermit, Semaphore};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchStatus {
    pub id: String,
    pub game_id: String,
    pub association_id: String,
    pub state: String,
    pub message: String,
    pub candidates: Vec<PathBuf>,
    pub session_id: Option<String>,
    /// When the verified session started (Unix ms), for the title bar's "Playing · 42 min".
    pub started_at: Option<i64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchChoice {
    pub association_id: String,
    pub label: String,
    pub preferred: bool,
    pub available: bool,
    pub message: String,
}
#[derive(FromRow)]
struct Association {
    id: String,
    source_instance_id: String,
    external_id: String,
    display_name: String,
    enabled: bool,
}
struct Active {
    status: LaunchStatus,
    watcher: Watcher,
    requested: Instant,
    session_clock: Option<(i64, Instant)>,
}
#[derive(Default)]
pub struct Watches {
    active: BTreeMap<String, Active>,
    recent: Vec<LaunchStatus>,
}
#[derive(Clone)]
pub struct LaunchService {
    pool: SqlitePool,
    registry: Arc<LibrarySourceRegistry>,
    launcher: Arc<dyn Launcher>,
    processes: Arc<dyn ProcessEnumerator>,
    scans: ScanCoordinator,
    store: PlaytimeStore,
    state: Arc<Mutex<Watches>>,
    preparation: Arc<Semaphore>,
    stopping: Arc<AtomicBool>,
    completed_sessions: broadcast::Sender<String>,
}
impl LaunchService {
    pub async fn new(
        pool: SqlitePool,
        registry: Arc<LibrarySourceRegistry>,
        launcher: Arc<dyn Launcher>,
        processes: Arc<dyn ProcessEnumerator>,
        scans: ScanCoordinator,
    ) -> Result<Self, String> {
        let store = PlaytimeStore(pool.clone());
        store.recover().await?;
        let (completed_sessions, _) = broadcast::channel(32);
        Ok(Self {
            pool,
            registry,
            launcher,
            processes,
            scans,
            store,
            state: Arc::new(Mutex::new(Watches::default())),
            preparation: Arc::new(Semaphore::new(1)),
            stopping: Arc::new(AtomicBool::new(false)),
            completed_sessions,
        })
    }
    pub fn subscribe_completed_sessions(&self) -> broadcast::Receiver<String> {
        self.completed_sessions.subscribe()
    }
    pub fn supervise(&self) -> tokio::task::JoinHandle<()> {
        let service = self.clone();
        tokio::spawn(async move {
            while !service.stopping.load(Ordering::Acquire) {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if let Err(error) = service.poll().await {
                    tracing::error!(event="playtime_tracking_error",message=%error,"Playtime tracking interrupted");
                }
            }
        })
    }
    async fn associations(&self, game: &str) -> Result<Vec<Association>, String> {
        sqlx::query_as("SELECT gs.id,gs.source_instance_id,gs.external_id,s.display_name,s.enabled FROM game_sources gs JOIN source_instances s ON s.id=gs.source_instance_id WHERE gs.game_id=? ORDER BY s.display_name,gs.id").bind(game).fetch_all(&self.pool).await.map_err(|_|"Could not read source associations.".into())
    }
    async fn target(&self, a: &Association) -> Result<(LaunchTarget, Vec<PathBuf>), String> {
        if !a.enabled {
            return Err("Source is disabled.".into());
        }
        let source = self
            .registry
            .get(&a.source_instance_id.as_str().into())
            .ok_or("Source adapter is unavailable.")?
            .clone();
        let checked = source.clone();
        let availability = tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(5), checked.availability()).await
        })
        .await
        .map_err(|_| "Source availability check failed.")?
        .map_err(|_| "Source availability check timed out.")?
        .map_err(|_| "Source availability check failed.")?;
        match availability {
            Availability::Available | Availability::Degraded { .. } => {}
            Availability::Unavailable { reason } => return Err(reason),
            _ => return Err("Source requires configuration.".into()),
        }
        let roots:Vec<String>=sqlx::query_scalar("SELECT install_path FROM installations WHERE game_source_id=? AND state='installed' AND install_path IS NOT NULL ORDER BY location_key LIMIT 17").bind(&a.id).fetch_all(&self.pool).await.map_err(|_|"Cannot read installation paths.")?;
        if roots.is_empty() {
            return Err(
                "No verified installed directory. Refresh this source or install the game first."
                    .into(),
            );
        }
        let game = SourceGameRef {
            source_instance_id: a.source_instance_id.as_str().into(),
            source_game_id: a.external_id.clone(),
        };
        let launcher = self.launcher.clone();
        let target = tokio::task::spawn_blocking(move || {
            let target = source.launch_target(&game).map_err(|e| e.to_string())?;
            launcher.validate(&target)?;
            Ok::<_, String>(target)
        })
        .await
        .map_err(|_| "Source launch target failed.")??;
        Ok((target, roots.into_iter().map(PathBuf::from).collect()))
    }
    pub async fn choices(&self, game: &str) -> Result<Vec<LaunchChoice>, String> {
        let preferred: Option<String> =
            sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .fetch_optional(&self.pool)
                .await
                .map_err(|_| "Could not read preferred source.")?;
        let mut choices = vec![];
        for a in self.associations(game).await? {
            let result = self.target(&a).await;
            let notice = self
                .registry
                .get(&a.source_instance_id.as_str().into())
                .map(|s| s.launch_notice().to_owned())
                .unwrap_or_default();
            choices.push(LaunchChoice {
                preferred: preferred.as_deref() == Some(&a.id),
                association_id: a.id,
                label: a.display_name,
                available: result.is_ok(),
                message: result.err().unwrap_or(notice),
            });
        }
        Ok(choices)
    }
    pub async fn launch(&self, game: &str, explicit: Option<&str>) -> Result<LaunchStatus, String> {
        let _permit = self
            .preparation
            .try_acquire()
            .map_err(|_| "Another launch is being prepared. Try again shortly.")?;
        let _admission = self
            .scans
            .mutation_guard()
            .await
            .map_err(|_| "Restore pending; restart before launching.")?;
        if self.stopping.load(Ordering::Acquire) {
            return Err("Application is stopping.".into());
        }
        let associations = self.associations(game).await?;
        let preferred: Option<String> =
            sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .fetch_optional(&self.pool)
                .await
                .map_err(|_| "Could not read preferred association.")?;
        let choice = explicit.or(preferred.as_deref());
        let a = match choice {
            Some(id) => associations
                .iter()
                .find(|a| a.id == id)
                .ok_or("Selected source does not belong to this game.")?,
            None if associations.len() == 1 => &associations[0],
            _ => return Err("Choose a source explicitly; no usable preference is saved.".into()),
        };
        let (target, roots) = self.target(a).await?;
        let direct_program = match &target {
            LaunchTarget::Executable { program, .. } => Some(
                program
                    .canonicalize()
                    .map_err(|_| "Direct executable is unavailable.")?,
            ),
            LaunchTarget::Uri(_) => None,
        };
        let (paths, mut watcher) = if let Some(program) = &direct_program {
            (vec![program.clone()], Watcher::direct(program.clone()))
        } else {
            let cancelled = self.stopping.clone();
            let paths = tokio::task::spawn_blocking(move || candidates(&roots, &cancelled))
                .await
                .map_err(|_| "Candidate discovery failed.")??;
            let watcher = Watcher::new(paths.clone());
            (paths, watcher)
        };
        let mut state = self.state.lock().await;
        if self.stopping.load(Ordering::Acquire) {
            return Err("Launch cancelled during shutdown.".into());
        }
        if state.active.len() >= 4
            || state
                .active
                .values()
                .any(|a| a.status.game_id == game || a.watcher.overlaps(&watcher))
        {
            return Err("A duplicate or overlapping game is already being tracked, or the four-watch limit was reached.".into());
        }
        if direct_program.is_none() {
            let processes = self.processes.clone();
            let before = tokio::task::spawn_blocking(move || processes.snapshot())
                .await
                .map_err(|_| "Process inspection failed.")??;
            if watcher.step(&before, Duration::ZERO) != WatchAction::Wait {
                return Err("Candidate process already running or inaccessible; launch attribution is ambiguous.".into());
            }
        }
        let status = LaunchStatus {
            id: uuid::Uuid::new_v4().to_string(),
            game_id: game.into(),
            association_id: a.id.clone(),
            state: "launching".into(),
            message: "Dispatching launch request; this is not proof the game started.".into(),
            candidates: paths,
            session_id: None,
            started_at: None,
        };
        state.active.insert(
            status.id.clone(),
            Active {
                status: status.clone(),
                watcher,
                requested: Instant::now(),
                session_clock: None,
            },
        );
        // A slow native protocol handler must not hold up existing watchers or shutdown.
        // The preparation permit bounds native dispatch to one in-flight operation.
        drop(state);
        let launcher = self.launcher.clone();
        let result = tokio::task::spawn_blocking(move || launcher.dispatch(&target))
            .await
            .map_err(|_| "Launch dispatcher failed.".to_string())
            .and_then(|r| r);
        let mut state = self.state.lock().await;
        let evidence = match result {
            Ok(evidence) => evidence,
            Err(error) => {
                if let Some(mut active) = state.active.remove(&status.id) {
                    active.status.state = "dispatch_failed".into();
                    active.status.message = error.clone();
                    state.recent.insert(0, active.status);
                    state.recent.truncate(100);
                }
                return Err(error);
            }
        };
        if direct_program.is_some() {
            let process_id = evidence
                .process_id
                .ok_or("Direct launch returned no process identity; tracking is ambiguous.")?;
            let image_path = evidence
                .image_path
                .ok_or("Direct launch returned no executable identity; tracking is ambiguous.")?;
            if state.active.iter().any(|(id, active)| {
                id != &status.id && active.watcher.claimed_process_id() == Some(process_id)
            }) {
                if let Some(mut active) = state.active.remove(&status.id) {
                    active.status.state = "dispatch_failed".into();
                    active.status.message =
                        "The launched process is already attributed to another game.".into();
                    state.recent.insert(0, active.status);
                    state.recent.truncate(100);
                }
                return Err(
                    "The launched process is already attributed to another game; tracking is ambiguous."
                        .into(),
                );
            }
            let active = state.active.get_mut(&status.id).ok_or(
                "Tracking stopped while Windows was dispatching; the game may still open.",
            )?;
            active.watcher.claim_spawned(process_id, image_path)?;
        }
        let active = state
            .active
            .get_mut(&status.id)
            .ok_or("Tracking stopped while Windows was dispatching; the game may still open.")?;
        active.requested = Instant::now();
        active.status.state = "waiting".into();
        active.status.message =
            "Request dispatched. Waiting up to 120 seconds for a verified game process.".into();
        Ok(active.status.clone())
    }
    /// Which of the game's stores can take an install or uninstall hand-off, preferred first.
    /// Nothing is installed or removed here: the store's own client does that.
    pub async fn handoff_choices(
        &self,
        game: &str,
        action: StoreHandoff,
    ) -> Result<Vec<LaunchChoice>, String> {
        let preferred: Option<String> =
            sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .fetch_optional(&self.pool)
                .await
                .map_err(|_| "Could not read preferred source.")?;
        let mut choices = vec![];
        for a in self.associations(game).await? {
            let result = self.handoff_target(&a, action);
            choices.push(LaunchChoice {
                preferred: preferred.as_deref() == Some(&a.id),
                association_id: a.id,
                label: a.display_name,
                available: result.is_ok(),
                message: result.err().unwrap_or_default(),
            });
        }
        choices.sort_by_key(|choice| !choice.preferred);
        Ok(choices)
    }

    /// Opens the store's own install or uninstall page for one of the game's stores.
    pub async fn handoff(
        &self,
        game: &str,
        association: &str,
        action: StoreHandoff,
    ) -> Result<(), String> {
        let associations = self.associations(game).await?;
        let a = associations
            .iter()
            .find(|a| a.id == association)
            .ok_or("Selected source does not belong to this game.")?;
        let target = self.handoff_target(a, action)?;
        let launcher = self.launcher.clone();
        tokio::task::spawn_blocking(move || launcher.dispatch(&target).map(|_| ()))
            .await
            .map_err(|_| "The store could not be opened.")?
    }

    fn handoff_target(
        &self,
        a: &Association,
        action: StoreHandoff,
    ) -> Result<LaunchTarget, String> {
        if !a.enabled {
            return Err("This store is turned off in Settings.".into());
        }
        let source = self
            .registry
            .get(&a.source_instance_id.as_str().into())
            .ok_or("This store is not available on this PC.")?;
        let game = SourceGameRef {
            source_instance_id: a.source_instance_id.as_str().into(),
            source_game_id: a.external_id.clone(),
        };
        let target = source.store_handoff(&game, action).map_err(|_| {
            format!(
                "{} can't take this from SHADOW HUB yet. Open it to {} the game.",
                a.display_name,
                match action {
                    StoreHandoff::Install => "install",
                    StoreHandoff::Uninstall => "uninstall",
                }
            )
        })?;
        self.launcher.validate(&target)?;
        Ok(target)
    }

    /// Opens the game's installed folder in File Explorer. Only a verified installed directory
    /// that is not a link or junction is opened.
    pub async fn open_install_folder(&self, game: &str) -> Result<(), String> {
        let paths: Vec<String> = sqlx::query_scalar(
            "SELECT i.install_path FROM installations i JOIN game_sources gs ON gs.id=i.game_source_id \
             WHERE gs.game_id=? AND i.state='installed' AND i.install_path IS NOT NULL \
             ORDER BY i.location_key LIMIT 16",
        )
        .bind(game)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Could not read the install folder.")?;
        let folder = paths
            .into_iter()
            .map(PathBuf::from)
            .find(|path| path.is_absolute() && path.is_dir() && !path.ancestors().any(reparse))
            .ok_or("The install folder was not found. Refresh the store, then try again.")?;
        std::process::Command::new("explorer.exe")
            .arg(&folder)
            .spawn()
            .map(|_| ())
            .map_err(|_| "File Explorer could not be opened.".into())
    }

    pub async fn statuses(&self) -> Vec<LaunchStatus> {
        let state = self.state.lock().await;
        state
            .active
            .values()
            .map(|a| a.status.clone())
            .chain(state.recent.clone())
            .collect()
    }
    pub async fn poll(&self) -> Result<(), String> {
        let mut state = self.state.lock().await;
        if state.active.is_empty() {
            return Ok(());
        }
        let processes = self.processes.clone();
        let snapshot = tokio::task::spawn_blocking(move || processes.snapshot())
            .await
            .map_err(|_| "Process inspection worker failed.".to_string())
            .and_then(|r| r);
        let mut done = vec![];
        let mut persistence_error = None;
        for (id, active) in state.active.iter_mut() {
            if active.status.state == "launching" {
                continue;
            }
            // Automatic scan reconciliation can retain a different canonical game.
            // Resolve the current owner without changing the stable source association.
            if let Ok(game) =
                sqlx::query_scalar::<_, String>("SELECT game_id FROM game_sources WHERE id=?")
                    .bind(&active.status.association_id)
                    .fetch_one(&self.pool)
                    .await
            {
                active.status.game_id = game;
            }
            let action = if active.status.state == "failed" {
                WatchAction::Ambiguous
            } else {
                match &snapshot {
                    Ok(s) => active.watcher.step(s, active.requested.elapsed()),
                    Err(_) => WatchAction::Ambiguous,
                }
            };
            let result=match action {
                WatchAction::Start=>match now_ms() {Ok(at)=>self.store.start(&active.status.association_id,at).await.map(|session|{active.session_clock=Some((at,Instant::now()));active.status.session_id=Some(session);active.status.started_at=Some(at);active.status.state="running".into();active.status.message="Game process verified; local tracking is active.".into();crate::events::notify("launch");}),Err(e)=>Err(e)},
                WatchAction::Observe=>{
                    let (start, clock)=active.session_clock.ok_or("Missing session clock.")?;
                    let elapsed=i64::try_from(clock.elapsed().as_millis()).map_err(|_|"Session duration overflow.")?;
                    let at=start.checked_add(elapsed).ok_or("Session timestamp overflow.")?;
                    self.store.observe(active.status.session_id.as_deref().ok_or("Missing active session.")?,at).await
                },
                WatchAction::Complete=>self.finish_active(active,"completed","Two absent polls; recorded through the last verified presence.").await,
                WatchAction::Timeout=>self.finish_active(active,"timed_out","No verified game process appeared within 120 seconds.").await,
                WatchAction::Ambiguous=>self.finish_active(active,"interrupted","Process inspection is incomplete or ambiguous. Review the session and correct time if needed.").await,
                WatchAction::Wait=>Ok(()),
            };
            if let Err(error) = result {
                active.status.state = "failed".into();
                active.status.message = error.clone();
                persistence_error = Some(error);
                // Keep candidate reservations until an interrupted session can be committed.
                continue;
            }
            if !matches!(active.status.state.as_str(), "waiting" | "running") {
                done.push(id.clone());
            }
        }
        for id in done {
            if let Some(active) = state.active.remove(&id) {
                state.recent.insert(0, active.status);
            }
        }
        state.recent.truncate(100);
        if let Some(e) = persistence_error {
            Err(e)
        } else {
            Ok(())
        }
    }
    async fn finish_active(
        &self,
        active: &mut Active,
        status: &str,
        message: &str,
    ) -> Result<(), String> {
        crate::events::notify("launch");
        if let Some(session) = &active.status.session_id {
            self.store
                .finish(session, status != "completed", message)
                .await?;
            if status == "completed" {
                let _ = self.completed_sessions.send(active.status.game_id.clone());
            }
        }
        active.status.state = status.into();
        active.status.message = message.into();
        Ok(())
    }
    pub async fn cancel(&self, id: &str) -> Result<(), String> {
        let mut state = self.state.lock().await;
        let active = state
            .active
            .get_mut(id)
            .ok_or("Launch is no longer active.")?;
        self.finish_active(
            active,
            "cancelled",
            "Tracking cancelled by user; the game was not terminated.",
        )
        .await?;
        let active = state.active.remove(id).ok_or("Launch disappeared.")?;
        state.recent.insert(0, active.status);
        state.recent.truncate(100);
        Ok(())
    }
    pub async fn maintenance_guard(&self) -> Result<OwnedSemaphorePermit, String> {
        // Same admission order as launch; never hold state while waiting on scan admission.
        let permit = self
            .preparation
            .clone()
            .try_acquire_owned()
            .map_err(|_| "A launch is being prepared; wait before restoring.")?;
        let state = self.state.lock().await;
        if !state.active.is_empty() {
            return Err(
                "Stop active playtime tracking before restoring or changing game identity.".into(),
            );
        }
        Ok(permit)
    }
    /// Save writes share launch admission. Check known full paths even for games
    /// started outside SHADOW HUB; unknown manual titles still require user confirmation.
    pub async fn save_guard(&self, game: &str) -> Result<OwnedSemaphorePermit, String> {
        let permit = self.maintenance_guard().await?;
        self.saves_idle(game).await?;
        Ok(permit)
    }
    /// The running-game check of `save_guard`, for a caller that already holds
    /// the maintenance guard (a whole-PC restore checks every game under one).
    pub async fn saves_idle(&self, game: &str) -> Result<(), String> {
        let roots:Vec<String>=sqlx::query_scalar("SELECT DISTINCT i.install_path FROM installations i JOIN game_sources gs ON gs.id=i.game_source_id WHERE gs.game_id=? AND i.state='installed' AND i.install_path IS NOT NULL LIMIT 17").bind(game).fetch_all(&self.pool).await.map_err(|_|"save_activity_check_failed")?;
        if roots.len() > 16 {
            return Err("save_activity_scope_limit".into());
        }
        let mut direct = Vec::new();
        for a in self.associations(game).await? {
            if let Some(source) = self.registry.get(&a.source_instance_id.as_str().into()) {
                if let Ok(LaunchTarget::Executable { program, .. }) =
                    source.launch_target(&SourceGameRef {
                        source_instance_id: a.source_instance_id.as_str().into(),
                        source_game_id: a.external_id,
                    })
                {
                    direct.push(program);
                }
            }
        }
        let processes = self.processes.clone();
        tokio::task::spawn_blocking(move || {
            use crate::infrastructure::launch::path_key;
            let snapshot = processes
                .snapshot()
                .map_err(|_| "save_activity_check_failed")?;
            let keys: Vec<_> = roots
                .iter()
                .map(|r| path_key(std::path::Path::new(r)))
                .collect();
            let running = snapshot
                .paths
                .iter()
                .chain(snapshot.processes.iter().map(|p| &p.path))
                .any(|p| {
                    p.ancestors().any(|a| keys.contains(&path_key(a)))
                        || direct.iter().any(|d| path_key(d) == path_key(p))
                });
            if running {
                return Err("save_game_still_running".to_string());
            }
            for p in direct {
                if p.file_name().is_some_and(|n| {
                    snapshot
                        .unresolved_names
                        .iter()
                        .any(|u| n.eq_ignore_ascii_case(u))
                }) {
                    return Err("save_process_identity_unavailable".into());
                }
            }
            Ok(())
        })
        .await
        .map_err(|_| "save_activity_worker_failed")?
    }
    pub async fn shutdown(&self) -> Result<(), String> {
        self.stopping.store(true, Ordering::Release);
        let mut state = self.state.lock().await;
        for active in state.active.values_mut() {
            self.finish_active(
                active,
                "interrupted",
                "SHADOW HUB closed; the game may still be running. Unobserved time is not counted.",
            )
            .await?;
        }
        state.active.clear();
        Ok(())
    }
}
