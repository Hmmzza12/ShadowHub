use super::{
    install_check::{missing_reason, InstallCheck},
    launch_settings,
    play_watcher::{WatchAction, Watcher},
    ScanCoordinator,
};
use crate::{
    domain::{Availability, LaunchTarget, SourceGameRef},
    infrastructure::{
        game_processes::{
            game_processes, CloseAnswer, GameScope, NativeProcessControl, ProcessControl,
            RunningProcess,
        },
        launch::{candidates, reparse, Launcher, ProcessEnumerator},
    },
    persistence::playtime::{now_ms, PlaytimeStore},
    plugins::{LibrarySourceRegistry, StoreHandoff},
};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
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
    /// "Close game" was pressed: "asked", then "open" once the game is still there after ten seconds (only
    /// then can it be forced), or "refused" when Windows did not let the request through.
    pub closing: Option<&'static str>,
}
/// How long a game has to close by itself (and to ask about saving) before forcing it is offered.
const CLOSE_WAIT: Duration = Duration::from_secs(10);
/// How long a game that has just ended can still count as running (two absent polls and one more).
const ENDING: Duration = Duration::from_secs(6);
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
    /// The game's folders, for a game its store starts.
    folders: Vec<PathBuf>,
    /// When the process SHADOW HUB started began: a reused process id has another time.
    process_started: Option<u64>,
    close: Option<CloseRequest>,
}
struct CloseRequest {
    since: Instant,
    /// The windows that were asked.
    windows: HashSet<isize>,
}
impl Active {
    fn scope(&self) -> Option<GameScope> {
        if let Some((process_id, path)) = self.watcher.claimed_process() {
            return Some(GameScope::Started {
                process_id,
                path,
                started: self.process_started,
            });
        }
        (!self.watcher.is_direct() && !self.folders.is_empty())
            .then(|| GameScope::Folders(self.folders.clone()))
    }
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
    control: Arc<dyn ProcessControl>,
    close_wait: Duration,
    installs: Option<InstallCheck>,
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
            control: Arc::new(NativeProcessControl),
            close_wait: CLOSE_WAIT,
            installs: None,
        })
    }
    /// Looks at whether a game is still on this PC before it starts.
    pub fn with_install_check(mut self, installs: InstallCheck) -> Self {
        self.installs = Some(installs);
        self
    }
    /// Another way to see and close processes, and another wait before forcing is offered (tests).
    pub fn with_process_control(
        mut self,
        control: Arc<dyn ProcessControl>,
        close_wait: Duration,
    ) -> Self {
        self.control = control;
        self.close_wait = close_wait;
        self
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
    /// What starts the game, where its installation is, and whether Windows is asked to run it as administrator.
    async fn target(
        &self,
        game: &str,
        a: &Association,
    ) -> Result<(LaunchTarget, Vec<PathBuf>, bool), String> {
        if !a.enabled {
            return Err("Source is disabled.".into());
        }
        if let Some(reason) = missing_reason(&self.pool, &a.id).await {
            return Err(reason.into());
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
        let roots:Vec<String>=sqlx::query_scalar("SELECT i.install_path FROM installations i LEFT JOIN installation_checks c ON c.installation_id=i.id WHERE i.game_source_id=? AND i.state='installed' AND i.install_path IS NOT NULL AND COALESCE(c.presence,'')!='away' ORDER BY i.location_key LIMIT 17").bind(&a.id).fetch_all(&self.pool).await.map_err(|_|"Cannot read installation paths.")?;
        if roots.is_empty() {
            return Err(
                "No verified installed directory. Refresh this source or install the game first."
                    .into(),
            );
        }
        let source_game = SourceGameRef {
            source_instance_id: a.source_instance_id.as_str().into(),
            source_game_id: a.external_id.clone(),
        };
        let launcher = self.launcher.clone();
        // D97: what the person set under Game properties › Launch (the defaults when nothing was).
        let settings = launch_settings::get(&self.pool, game).await?;
        let elevated = settings.run_as_admin;
        // D80: the program the person picked for this folder game, when it is still there.
        let roots_checked: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
        let picked = crate::application::executables::chosen_program(
            &self.pool,
            &a.source_instance_id,
            &a.external_id,
            &roots_checked,
        )
        .await;
        let target = tokio::task::spawn_blocking(move || {
            let target = match picked {
                Some(program) => LaunchTarget::Executable {
                    program,
                    arguments: vec![],
                    working_directory: None,
                },
                None => source
                    .launch_target(&source_game)
                    .map_err(|e| e.to_string())?,
            };
            // The added words and the start folder apply to a program SHADOW HUB starts itself; a store that
            // starts the game through its own launcher keeps its own way.
            let target = match target {
                LaunchTarget::Executable {
                    program,
                    mut arguments,
                    working_directory,
                } => {
                    arguments.extend(launch_settings::split_arguments(&settings.launch_options));
                    let working_directory = settings
                        .start_in
                        .as_deref()
                        .map(PathBuf::from)
                        .filter(|folder| folder.is_absolute() && folder.is_dir())
                        .or(working_directory);
                    LaunchTarget::Executable {
                        program,
                        arguments,
                        working_directory,
                    }
                }
                other => other,
            };
            launcher.validate(&target)?;
            Ok::<_, String>(target)
        })
        .await
        .map_err(|_| "Source launch target failed.")??;
        Ok((
            target,
            roots.into_iter().map(PathBuf::from).collect(),
            elevated,
        ))
    }
    pub async fn choices(&self, game: &str) -> Result<Vec<LaunchChoice>, String> {
        if let Some(installs) = &self.installs {
            installs.check_game(game).await;
        }
        let preferred: Option<String> =
            sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .fetch_optional(&self.pool)
                .await
                .map_err(|_| "Could not read preferred source.")?;
        let mut choices = vec![];
        for a in self.associations(game).await? {
            let result = self.target(game, &a).await;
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
        if let Some(installs) = &self.installs {
            installs.check_game(game).await;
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
        let (target, roots, elevated) = self.target(game, a).await?;
        let folders = roots.clone();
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
            closing: None,
        };
        state.active.insert(
            status.id.clone(),
            Active {
                status: status.clone(),
                watcher,
                requested: Instant::now(),
                session_clock: None,
                folders,
                process_started: None,
                close: None,
            },
        );
        // A slow native protocol handler must not hold up existing watchers or shutdown.
        // The preparation permit bounds native dispatch to one in-flight operation.
        drop(state);
        let launcher = self.launcher.clone();
        let result = tokio::task::spawn_blocking(move || {
            if elevated {
                launcher.dispatch_elevated(&target)
            } else {
                launcher.dispatch(&target)
            }
        })
        .await
        .map_err(|_| "Launch dispatcher failed.".to_string())
        .and_then(|r| r);
        let started_at = match result.as_ref().ok().and_then(|e| e.process_id) {
            Some(process_id) => self
                .running()
                .await
                .unwrap_or_default()
                .into_iter()
                .find(|process| process.process_id == process_id)
                .map(|process| process.started),
            None => None,
        };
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
            active.process_started = started_at;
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

    /// Installed size (OB2): Steam's own figure from its app manifest, else the size of the
    /// verified install folder. None when unknown; nothing is estimated.
    pub async fn install_size(&self, game: &str) -> Result<Option<InstallSize>, String> {
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT i.install_path, s.source_type_id, gs.external_id FROM installations i \
             JOIN game_sources gs ON gs.id=i.game_source_id \
             JOIN source_instances s ON s.id=gs.source_instance_id \
             WHERE gs.game_id=? AND i.state='installed' AND i.install_path IS NOT NULL \
             ORDER BY i.location_key LIMIT 16",
        )
        .bind(game)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Could not read the install folder.")?;
        for (path, kind, external) in rows {
            let folder = PathBuf::from(&path);
            if !folder.is_absolute() || !folder.is_dir() || folder.ancestors().any(reparse) {
                continue;
            }
            let drive = drive_of(&folder);
            let steam = (kind == "steam" && external.chars().all(|c| c.is_ascii_digit()))
                .then(|| folder.parent().and_then(Path::parent))
                .flatten()
                .map(|apps| apps.join(format!("appmanifest_{external}.acf")))
                .and_then(|manifest| crate::sources::steam::manifest_size_on_disk(&manifest));
            let bytes = match steam {
                Some(bytes) => Some(bytes),
                None => tokio::task::spawn_blocking(move || folder_size(&folder))
                    .await
                    .ok()
                    .flatten(),
            };
            if let Some(bytes) = bytes {
                return Ok(Some(InstallSize { bytes, drive }));
            }
        }
        Ok(None)
    }

    /// Where this game stands among the library's played games by total play time (OB2), as
    /// (rank, games played). None when it has not been played.
    pub async fn playtime_rank(&self, game: &str) -> Result<Option<(i64, i64)>, String> {
        playtime_rank(&self.pool, game).await
    }

    /// The game's own folder, when it has one that can be shown.
    pub async fn folder(&self, game: &str) -> Option<PathBuf> {
        install_folder(&self.pool, game).await.ok()
    }

    /// Opens the game's own folder in File Explorer (see `install_folder`). A folder that is gone,
    /// relative, or behind a link or junction is not opened; the error says so.
    pub async fn open_install_folder(&self, game: &str) -> Result<(), String> {
        let folder = install_folder(&self.pool, game).await?;
        crate::infrastructure::explorer::open_folder(&folder)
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
        self.keep_closing(&mut state).await;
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
        active.status.closing = None;
        Ok(())
    }
    async fn running(&self) -> Result<Vec<RunningProcess>, String> {
        let control = self.control.clone();
        tokio::task::spawn_blocking(move || control.running())
            .await
            .map_err(|_| "Windows didn’t say what is running.".to_owned())?
    }
    /// The processes of one tracked game, never those of another.
    fn own_processes(state: &Watches, id: &str, running: &[RunningProcess]) -> Vec<RunningProcess> {
        let Some(scope) = state.active.get(id).and_then(Active::scope) else {
            return Vec::new();
        };
        let others = state
            .active
            .iter()
            .filter(|(other, _)| other.as_str() != id)
            .filter_map(|(_, active)| active.watcher.claimed_process_id())
            .collect();
        game_processes(&scope, running, &others, std::process::id())
    }
    /// Asks a running game to close, as its own ✕ does; it can still ask about saving. Nothing is forced.
    pub async fn close(&self, id: &str) -> Result<LaunchStatus, String> {
        let mut state = self.state.lock().await;
        let active = state
            .active
            .get_mut(id)
            .ok_or("This game isn’t running any more.")?;
        if active.close.is_none() || active.status.closing == Some("refused") {
            active.close = Some(CloseRequest {
                since: Instant::now(),
                windows: HashSet::new(),
            });
            active.status.closing = Some("asked");
        }
        self.keep_closing(&mut state).await;
        let status = state
            .active
            .get(id)
            .map(|active| active.status.clone())
            .ok_or("This game isn’t running any more.")?;
        crate::events::notify("launch");
        Ok(status)
    }
    /// "Keep playing": the game stays open and nothing more is asked of it.
    pub async fn keep_open(&self, id: &str) -> Result<(), String> {
        let mut state = self.state.lock().await;
        if let Some(active) = state.active.get_mut(id) {
            active.close = None;
            active.status.closing = None;
        }
        crate::events::notify("launch");
        Ok(())
    }
    /// Ends the game at once; anything not saved in it is lost. Only after it was asked to close and is still
    /// open ten seconds later.
    pub async fn force_close(&self, id: &str) -> Result<(), String> {
        let mut state = self.state.lock().await;
        let ready = state
            .active
            .get(id)
            .ok_or("This game isn’t running any more.")?
            .close
            .as_ref()
            .is_some_and(|close| close.since.elapsed() >= self.close_wait);
        if !ready {
            return Err("Give the game a moment to close by itself first.".into());
        }
        let running = self.running().await?;
        let own = Self::own_processes(&state, id, &running);
        let control = self.control.clone();
        let refused = tokio::task::spawn_blocking(move || {
            own.iter()
                .map(|process| control.end(process))
                .filter(|answer| *answer == CloseAnswer::Refused)
                .count()
                > 0
        })
        .await
        .map_err(|_| "The game couldn’t be closed.".to_owned())?;
        if let Some(active) = state.active.get_mut(id) {
            if refused {
                active.close = None;
                active.status.closing = Some("refused");
            }
        }
        crate::events::notify("launch");
        Ok(())
    }
    /// For each game that was asked to close: asks windows that opened since (a game that was still starting
    /// had none yet), and after ten seconds says it is still open.
    async fn keep_closing(&self, state: &mut Watches) {
        let closing: Vec<String> = state
            .active
            .iter()
            .filter(|(_, active)| active.close.is_some())
            .map(|(id, _)| id.clone())
            .collect();
        if closing.is_empty() {
            return;
        }
        let Ok(running) = self.running().await else {
            return;
        };
        let mut never_started = Vec::new();
        for id in closing {
            let own = Self::own_processes(state, &id, &running);
            let Some(active) = state.active.get_mut(&id) else {
                continue;
            };
            let Some(close) = active.close.as_mut() else {
                continue;
            };
            if close.since.elapsed() >= self.close_wait {
                if active.status.closing != Some("asked") {
                    continue;
                }
                if !own.is_empty() {
                    active.status.closing = Some("open");
                    crate::events::notify("launch");
                } else if close.since.elapsed() >= self.close_wait + ENDING {
                    if active.status.state != "running" {
                        // Cancelled while it was starting, and nothing of it is there: it is not waited for.
                        never_started.push(id);
                        continue;
                    }
                    // Still running as far as can be told, but Windows does not let it be looked at.
                    active.close = None;
                    active.status.closing = Some("refused");
                    crate::events::notify("launch");
                }
                continue;
            }
            let control = self.control.clone();
            let mut windows = std::mem::take(&mut close.windows);
            let asked = tokio::task::spawn_blocking(move || {
                let refused = own
                    .iter()
                    .map(|process| control.ask_to_close(process, &mut windows))
                    .filter(|answer| *answer == CloseAnswer::Refused)
                    .count()
                    > 0;
                (windows, refused)
            })
            .await;
            let Ok((windows, refused)) = asked else {
                continue;
            };
            if refused {
                active.close = None;
                active.status.closing = Some("refused");
                crate::events::notify("launch");
            } else {
                close.windows = windows;
            }
        }
        for id in never_started {
            if let Err(message) = self.stop_waiting(state, &id).await {
                tracing::warn!(event = "launch_cancel_failed", message = %message, "A cancelled start could not be ended");
            }
        }
    }
    /// Cancel while a game is still starting. A game SHADOW HUB started itself is asked to close as soon as
    /// it has a window; for one its store starts, SHADOW HUB stops waiting (the store may still open it).
    /// Answers true in that case.
    pub async fn cancel_start(&self, id: &str) -> Result<bool, String> {
        let direct = self
            .state
            .lock()
            .await
            .active
            .get(id)
            .ok_or("This game isn’t starting any more.")?
            .watcher
            .is_direct();
        if direct {
            self.close(id).await.map(|_| false)
        } else {
            self.cancel(id).await.map(|()| true)
        }
    }
    pub async fn cancel(&self, id: &str) -> Result<(), String> {
        let mut state = self.state.lock().await;
        self.stop_waiting(&mut state, id).await
    }
    async fn stop_waiting(&self, state: &mut Watches, id: &str) -> Result<(), String> {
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
            let running = game_running(
                &snapshot,
                &keys,
                &direct,
                std::process::id(),
                std::env::current_exe().ok().as_deref(),
            );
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

/// Installed size for game details (OB2).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallSize {
    pub bytes: u64,
    /// The drive, as "D:", when the install folder has one.
    pub drive: Option<String>,
}

/// At most this many files and folders are visited when a store does not report a size; past
/// it the size is unknown rather than guessed.
const SIZE_WALK_LIMIT: usize = 200_000;

/// The folder a game lives in, for "Open folder": a store game's install folder (Steam's comes from
/// its app manifest, Epic, GOG, EA, Ubisoft and Battle.net from their own install location), a
/// game added by hand's program folder, an emulated game's ROM folder. Only an existing absolute
/// folder written the Windows way and not reached through a link or junction is returned.
pub async fn install_folder(pool: &SqlitePool, game: &str) -> Result<PathBuf, String> {
    let read = |_| "Could not read the game's folder.".to_owned();
    let mut candidates: Vec<PathBuf> = sqlx::query_scalar::<_, String>(
        "SELECT i.install_path FROM installations i JOIN game_sources gs ON gs.id=i.game_source_id \
         WHERE gs.game_id=? AND i.state='installed' AND i.install_path IS NOT NULL \
         ORDER BY i.location_key LIMIT 16",
    )
    .bind(game)
    .fetch_all(pool)
    .await
    .map_err(read)?
    .into_iter()
    .map(PathBuf::from)
    .collect();
    // Added by you: the program's folder.
    let programs: Vec<String> = sqlx::query_scalar(
        "SELECT gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
         WHERE gs.game_id=? AND si.source_type_id='manual' ORDER BY gs.id LIMIT 16",
    )
    .bind(game)
    .fetch_all(pool)
    .await
    .map_err(read)?;
    candidates.extend(
        programs
            .iter()
            .filter_map(|program| Path::new(program).parent().map(Path::to_path_buf)),
    );
    // Emulated: the folder the ROM is in.
    let roms: Vec<(String, String)> = sqlx::query_as(
        "SELECT rs.directory_path, f.relative_path FROM game_sources gs \
         JOIN source_instances si ON si.id=gs.source_instance_id \
         JOIN rom_files f ON f.rom_group_id=gs.external_id AND f.available=1 \
         JOIN rom_sources rs ON rs.id=f.rom_source_id \
         WHERE gs.game_id=? AND si.source_type_id='emulation' ORDER BY f.disc_number, f.relative_path LIMIT 16",
    )
    .bind(game)
    .fetch_all(pool)
    .await
    .map_err(read)?;
    candidates.extend(roms.iter().filter_map(|(directory, relative)| {
        Path::new(directory)
            .join(relative.replace('/', "\\"))
            .parent()
            .map(Path::to_path_buf)
    }));
    candidates
        .iter()
        .find_map(|path| crate::infrastructure::explorer::showable_folder(path))
        .ok_or_else(|| "The game's folder was not found.".to_owned())
}

/// The total size of the files under `folder`, never following links or junctions. None when
/// the folder is too large to walk or cannot be read.
pub fn folder_size(folder: &Path) -> Option<u64> {
    let mut total = 0_u64;
    let mut visited = 0_usize;
    let mut pending = vec![folder.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).ok()? {
            let entry = entry.ok()?;
            visited += 1;
            if visited > SIZE_WALK_LIMIT {
                return None;
            }
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path).ok()?;
            if meta.file_type().is_symlink() || reparse(&path) {
                continue;
            }
            if meta.is_dir() {
                pending.push(path);
            } else {
                total = total.saturating_add(meta.len());
            }
        }
    }
    Some(total)
}

fn drive_of(path: &Path) -> Option<String> {
    match path.components().next()? {
        std::path::Component::Prefix(prefix) => {
            let text = prefix.as_os_str().to_string_lossy().into_owned();
            let text = text.trim_start_matches(r"\\?\");
            (text.len() == 2 && text.ends_with(':')).then(|| text.to_ascii_uppercase())
        }
        _ => None,
    }
}

/// Where `game` stands among the library's played games by total play time, as
/// (rank, games played): the higher of sessions plus corrections and the store's own figure, removed
/// games left out. None when not played.
pub async fn playtime_rank(pool: &SqlitePool, game: &str) -> Result<Option<(i64, i64)>, String> {
    let row: Option<(i64, i64, i64)> = sqlx::query_as(
        "WITH played AS (SELECT g.id, \
               MAX((SELECT COALESCE(SUM(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at),0) \
                  FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id WHERE p.game_id=g.id) \
               + (SELECT COALESCE(SUM(delta_ms),0) FROM playtime_corrections pc WHERE pc.game_id=g.id), \
                  (SELECT COALESCE(SUM(r.reported_ms),0) FROM reported_playtime r JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=g.id)) AS ms \
             FROM games g WHERE NOT EXISTS (SELECT 1 FROM removed_games r WHERE r.game_id=g.id)) \
             SELECT (SELECT COUNT(*) FROM played WHERE ms > me.ms) + 1, \
                    (SELECT COUNT(*) FROM played WHERE ms > 0), me.ms \
             FROM played me WHERE me.id=?",
    )
    .bind(game)
    .fetch_optional(pool)
    .await
    .map_err(|_| "Could not read play time.")?;
    Ok(row.and_then(|(rank, played, ms)| (ms > 0).then_some((rank, played))))
}

/// Whether a game that keeps its saves under `keys` (or runs from one of `direct`) is running.
/// SHADOW HUB's own process never counts: a game added by hand can sit in the same folder as the
/// program (a test install does exactly that), and the program is not that game.
pub(crate) fn game_running(
    snapshot: &crate::infrastructure::launch::ProcessSnapshot,
    keys: &[crate::infrastructure::launch::PathKey],
    direct: &[std::path::PathBuf],
    own_process: u32,
    own_program: Option<&std::path::Path>,
) -> bool {
    use crate::infrastructure::launch::path_key;
    let own_key = own_program.map(path_key);
    snapshot
        .paths
        .iter()
        .filter(|p| own_key.as_ref() != Some(&path_key(p)))
        .chain(
            snapshot
                .processes
                .iter()
                .filter(|p| p.process_id != own_process)
                .map(|p| &p.path),
        )
        .any(|p| {
            p.ancestors().any(|a| keys.contains(&path_key(a)))
                || direct.iter().any(|d| path_key(d) == path_key(p))
        })
}

#[cfg(test)]
mod running_tests {
    use super::game_running;
    use crate::infrastructure::launch::{path_key, ProcessInfo, ProcessSnapshot};
    use std::path::PathBuf;

    fn snapshot(own: &str, other: Option<&str>) -> ProcessSnapshot {
        let mut snapshot = ProcessSnapshot::default();
        snapshot.paths.push(PathBuf::from(own));
        snapshot.processes.push(ProcessInfo {
            process_id: 100,
            path: PathBuf::from(own),
        });
        if let Some(other) = other {
            snapshot.paths.push(PathBuf::from(other));
            snapshot.processes.push(ProcessInfo {
                process_id: 200,
                path: PathBuf::from(other),
            });
        }
        snapshot
    }

    #[test]
    fn the_program_itself_is_never_the_running_game() {
        let own = r"E:\Test\app\shadow-hub.exe";
        let folder = vec![path_key(std::path::Path::new(r"E:\Test\app"))];
        let direct = vec![PathBuf::from(r"E:\Test\app\uninstall.exe")];
        let program = PathBuf::from(own);
        assert!(!game_running(
            &snapshot(own, None),
            &folder,
            &direct,
            100,
            Some(&program)
        ));
    }

    #[test]
    fn a_real_game_in_the_same_folder_still_counts() {
        let own = r"E:\Test\app\shadow-hub.exe";
        let folder = vec![path_key(std::path::Path::new(r"E:\Test\app"))];
        let program = PathBuf::from(own);
        let both = snapshot(own, Some(r"E:\Test\app\bin\game.exe"));
        assert!(game_running(&both, &folder, &[], 100, Some(&program)));
        let direct = vec![PathBuf::from(r"E:\Test\app\bin\game.exe")];
        assert!(game_running(&both, &[], &direct, 100, Some(&program)));
        // Nothing of the game running: nothing counts.
        assert!(!game_running(
            &snapshot(own, Some(r"E:\Other\thing.exe")),
            &folder,
            &direct,
            100,
            Some(&program)
        ));
    }
}

#[cfg(test)]
mod size_tests {
    use super::{drive_of, folder_size};
    use std::path::Path;

    #[test]
    fn adds_up_files_under_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("data")).unwrap();
        std::fs::write(dir.path().join("game.exe"), vec![0_u8; 1000]).unwrap();
        std::fs::write(dir.path().join("data").join("pak.bin"), vec![0_u8; 2500]).unwrap();
        assert_eq!(folder_size(dir.path()), Some(3500));
        assert_eq!(folder_size(&dir.path().join("missing")), None);
    }

    #[test]
    fn names_the_drive_of_a_windows_path() {
        if cfg!(windows) {
            assert_eq!(
                drive_of(Path::new(r"d:\Games\Ashen")).as_deref(),
                Some("D:")
            );
            assert_eq!(drive_of(Path::new(r"\\?\E:\Shelf")).as_deref(), Some("E:"));
        }
        assert_eq!(drive_of(Path::new("relative")), None);
    }
}
