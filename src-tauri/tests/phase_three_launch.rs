use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        launch_service::LaunchService, LibraryService, ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::*,
    infrastructure::{
        game_processes::{CloseAnswer, ProcessControl, RunningProcess},
        launch::{
            candidates, DispatchEvidence, Launcher, ProcessEnumerator, ProcessInfo, ProcessSnapshot,
        },
        storage::StoragePaths,
    },
    persistence::{playtime::PlaytimeStore, Database, LibraryStore},
    plugins::{LibrarySource, LibrarySourceRegistry, ScanSink, SourceDescriptor},
    sources::local_support::descriptor,
};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

struct Source {
    instance: SourceInstanceId,
    descriptor: SourceDescriptor,
    program: PathBuf,
}
#[async_trait]
impl LibrarySource for Source {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.instance
    }
    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        Ok(Availability::Available)
    }
    async fn scan(
        &self,
        _: &ScanContext,
        _: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        Err(SourceError::UnsupportedOperation {
            operation: "test scan",
        })
    }
    fn launch_target(&self, _: &SourceGameRef) -> Result<LaunchTarget, SourceError> {
        Ok(LaunchTarget::Executable {
            program: self.program.clone(),
            arguments: vec!["literal argument & not shell".into()],
            working_directory: None,
        })
    }
}
#[derive(Default)]
struct Processes(Mutex<ProcessSnapshot>);
impl ProcessEnumerator for Processes {
    fn snapshot(&self) -> Result<ProcessSnapshot, String> {
        Ok(self.0.lock().unwrap().clone())
    }
}
#[derive(Default)]
struct Dispatch {
    calls: AtomicUsize,
    fail: bool,
    reuse_pid: bool,
}
impl Launcher for Dispatch {
    fn validate(&self, _: &LaunchTarget) -> Result<(), String> {
        Ok(())
    }
    fn dispatch(&self, target: &LaunchTarget) -> Result<DispatchEvidence, String> {
        let call = self.calls.fetch_add(1, Ordering::Relaxed);
        if self.fail {
            Err("Synthetic dispatch failure".into())
        } else {
            let LaunchTarget::Executable { program, .. } = target else {
                return Ok(DispatchEvidence::default());
            };
            Ok(DispatchEvidence {
                process_id: Some(if self.reuse_pid {
                    42
                } else {
                    42 + u32::try_from(call).unwrap()
                }),
                image_path: Some(program.clone()),
            })
        }
    }
}
struct Fixture {
    _temp: tempfile::TempDir,
    db: Database,
    paths: StoragePaths,
    service: LaunchService,
    processes: Arc<Processes>,
    dispatch: Arc<Dispatch>,
    program: PathBuf,
    game: String,
    association: String,
}
impl Fixture {
    async fn new(fail: bool) -> Self {
        Self::new_with_dispatch(fail, false).await
    }
    async fn new_with_dispatch(fail: bool, reuse_pid: bool) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("data");
        std::fs::create_dir_all(root.join("backups")).unwrap();
        let paths = StoragePaths {
            root: root.clone(),
            database: root.join("library.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
        };
        let install = temp.path().join("Game Ω");
        std::fs::create_dir(&install).unwrap();
        let program = install.join("game.exe");
        std::fs::write(&program, b"fixture, never executed").unwrap();
        let db = Database::initialize(&paths).await.unwrap();
        let source: Arc<dyn LibrarySource> = Arc::new(Source {
            instance: "test".into(),
            descriptor: descriptor("test", "Test"),
            program: program.clone(),
        });
        let registry = Arc::new(LibrarySourceRegistry::new([source]).unwrap());
        let scans = ScanCoordinator::initialize(
            &db,
            registry.clone(),
            LibraryService::new(&db),
            ScanCoordinatorConfig::default(),
        )
        .await
        .unwrap();
        LibraryStore::new(db.pool().clone())
            .ingest_batch(
                ScanContext::default()
                    .batch(vec![ScanObservation {
                        reported_playtime_ms: None,
                        reported_last_played_at: None,
                        identifiers: vec![],
                        game: SourceGameRef {
                            source_instance_id: "test".into(),
                            source_game_id: "1".into(),
                        },
                        title: Some("Game".into()),
                        ownership: OwnershipState::Owned,
                        installations: vec![InstallationObservation {
                            location_key: "local".into(),
                            state: InstallationState::Installed,
                            install_path: Some(install),
                        }],
                    }])
                    .unwrap(),
            )
            .await
            .unwrap();
        let (game, association) =
            sqlx::query_as::<_, (String, String)>("SELECT game_id,id FROM game_sources")
                .fetch_one(db.pool())
                .await
                .unwrap();
        let processes = Arc::new(Processes::default());
        let dispatch = Arc::new(Dispatch {
            fail,
            reuse_pid,
            ..Default::default()
        });
        let service = LaunchService::new(
            db.pool().clone(),
            registry,
            dispatch.clone(),
            processes.clone(),
            scans,
        )
        .await
        .unwrap();
        Self {
            _temp: temp,
            db,
            paths,
            service,
            processes,
            dispatch,
            program,
            game,
            association,
        }
    }
    fn present(&self) {
        self.present_pid(42);
    }
    fn present_pid(&self, process_id: u32) {
        let mut snapshot = self.processes.0.lock().unwrap();
        snapshot.paths = vec![self.program.clone(), self.program.clone()];
        snapshot.processes = vec![ProcessInfo {
            process_id,
            path: self.program.clone(),
        }];
    }
    fn absent(&self) {
        let mut snapshot = self.processes.0.lock().unwrap();
        snapshot.paths.clear();
        snapshot.processes.clear();
    }
}

#[tokio::test]
async fn dispatch_waits_for_match_duplicate_requests_rejected_and_two_absences_finish() {
    let f = Fixture::new(false).await;
    let mut completed_sessions = f.service.subscribe_completed_sessions();
    let status = f.service.launch(&f.game, None).await.unwrap();
    assert_eq!(status.state, "waiting");
    assert_eq!(
        PlaytimeStore(f.db.pool().clone())
            .view(&f.game)
            .await
            .unwrap()
            .sessions
            .len(),
        0
    );
    assert!(f.service.launch(&f.game, None).await.is_err());
    assert!(f.service.maintenance_guard().await.is_err());
    assert_eq!(f.dispatch.calls.load(Ordering::Relaxed), 1);
    f.present();
    f.service.poll().await.unwrap();
    assert_eq!(f.service.statuses().await[0].state, "running");
    f.absent();
    f.service.poll().await.unwrap();
    assert_eq!(f.service.statuses().await[0].state, "running");
    assert!(completed_sessions.try_recv().is_err());
    f.service.poll().await.unwrap();
    assert_eq!(f.service.statuses().await[0].state, "completed");
    assert_eq!(completed_sessions.try_recv().unwrap(), f.game);
    let view = PlaytimeStore(f.db.pool().clone())
        .view(&f.game)
        .await
        .unwrap();
    assert_eq!(view.sessions.len(), 1);
    assert!(view.sessions[0].ended_at.is_some());
    f.db.pool().close().await;
    let db = Database::initialize(&f.paths).await.unwrap();
    assert_eq!(
        PlaytimeStore(db.pool().clone())
            .view(&f.game)
            .await
            .unwrap()
            .sessions
            .len(),
        1
    );
}
#[tokio::test]
async fn preexisting_direct_process_is_not_claimed_and_invalid_requests_create_no_sessions() {
    let f = Fixture::new(false).await;
    f.present_pid(41);
    let status = f.service.launch(&f.game, None).await.unwrap();
    f.service.poll().await.unwrap();
    assert_eq!(f.service.statuses().await[0].state, "waiting");
    f.service.cancel(&status.id).await.unwrap();
    f.absent();
    assert!(f.service.launch(&f.game, Some("foreign")).await.is_err());
    sqlx::query("UPDATE installations SET state='not_installed'")
        .execute(f.db.pool())
        .await
        .unwrap();
    assert!(f.service.launch(&f.game, None).await.is_err());
    let f = Fixture::new(true).await;
    assert!(f.service.launch(&f.game, None).await.is_err());
    assert!(PlaytimeStore(f.db.pool().clone())
        .view(&f.game)
        .await
        .unwrap()
        .sessions
        .is_empty());
}
#[tokio::test]
async fn cancellation_and_shutdown_never_terminate_game_and_recover_conservatively() {
    let f = Fixture::new(false).await;
    let status = f.service.launch(&f.game, None).await.unwrap();
    f.service.cancel(&status.id).await.unwrap();
    assert_eq!(f.service.statuses().await[0].state, "cancelled");
    f.service.launch(&f.game, None).await.unwrap();
    f.present_pid(43);
    f.service.poll().await.unwrap();
    f.service.shutdown().await.unwrap();
    assert_eq!(f.processes.0.lock().unwrap().paths.len(), 2);
    let store = PlaytimeStore(f.db.pool().clone());
    let before = store.view(&f.game).await.unwrap();
    assert_eq!(before.sessions[0].state, "interrupted");
    let id = store.start(&f.association, 1000).await.unwrap();
    store.observe(&id, 3000).await.unwrap();
    store.recover().await.unwrap();
    store.recover().await.unwrap();
    let view = store.view(&f.game).await.unwrap();
    let session = view.sessions.iter().find(|s| s.id == id).unwrap();
    assert_eq!(session.ended_at, Some(3000));
    assert_eq!(session.state, "interrupted");
}
#[tokio::test]
async fn corrections_are_explicit_auditable_reversible_and_survive_merge_split() {
    let f = Fixture::new(false).await;
    let store = PlaytimeStore(f.db.pool().clone());
    for (delta, reason, confirm) in [
        (0, "zero", true),
        (-1, "negative total", true),
        (1, "", true),
        (1, "not confirmed", false),
        (i64::MIN, "overflow", true),
    ] {
        assert!(store
            .correct(&f.game, delta, reason, None, confirm)
            .await
            .is_err());
    }
    store
        .correct(&f.game, 60000, "Missed observation", None, true)
        .await
        .unwrap();
    let view = store.view(&f.game).await.unwrap();
    assert_eq!(view.local_ms, 60000);
    store
        .correct(&f.game, -60000, "Undo", Some(&view.corrections[0].id), true)
        .await
        .unwrap();
    assert_eq!(store.view(&f.game).await.unwrap().local_ms, 0);
    assert!(store
        .correct(
            &f.game,
            -60000,
            "Undo again",
            Some(&view.corrections[0].id),
            true
        )
        .await
        .is_err());
    let id = store.start(&f.association, 100).await.unwrap();
    assert!(store.observe(&id, 99).await.is_err());
    store.observe(&id, 200).await.unwrap();
    store.finish(&id, false, "observed").await.unwrap();
    store.finish(&id, false, "repeat").await.unwrap();
    assert_eq!(store.view(&f.game).await.unwrap().local_ms, 100);
    let library = LibraryStore::new(f.db.pool().clone());
    library
        .ingest_batch(
            ScanContext::default()
                .batch(vec![ScanObservation {
                    reported_playtime_ms: None,
                    reported_last_played_at: None,
                    identifiers: vec![],
                    game: SourceGameRef {
                        source_instance_id: "test".into(),
                        source_game_id: "2".into(),
                    },
                    title: Some("Another game".into()),
                    ownership: OwnershipState::Owned,
                    installations: vec![],
                }])
                .unwrap(),
        )
        .await
        .unwrap();
    let other: String =
        sqlx::query_scalar("SELECT game_id FROM game_sources WHERE external_id='2'")
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    let identities = shadow_hub_lib::persistence::identity::IdentityStore::new(f.db.pool().clone());
    let winner = identities
        .merge(
            vec![f.game.clone(), other],
            library.revision().await.unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(store.view(&winner).await.unwrap().local_ms, 100);
    assert_eq!(store.view(&winner).await.unwrap().corrections.len(), 2);
    let split = identities
        .split(
            &winner,
            vec![f.association.clone()],
            library.revision().await.unwrap(),
        )
        .await
        .unwrap();
    // Phase 2's explicit split policy retains existing sessions/corrections on the original canonical game.
    assert_eq!(store.view(&winner).await.unwrap().local_ms, 100);
    assert!(store.view(&split).await.unwrap().sessions.is_empty());
    let linked: String =
        sqlx::query_scalar("SELECT game_source_id FROM session_tracking WHERE session_id=?")
            .bind(id)
            .fetch_one(f.db.pool())
            .await
            .unwrap();
    assert_eq!(linked, f.association);
}

#[tokio::test]
async fn historical_resync_replaces_snapshot_without_touching_local_time_or_corrections() {
    let f = Fixture::new(false).await;
    let store = PlaytimeStore(f.db.pool().clone());
    let session = store.start(&f.association, 100).await.unwrap();
    store.observe(&session, 2100).await.unwrap();
    store.finish(&session, false, "observed").await.unwrap();
    store
        .correct(&f.game, 1000, "User correction", None, true)
        .await
        .unwrap();
    let library = LibraryStore::new(f.db.pool().clone());
    for value in [60000, 60000, 120000] {
        library
            .ingest_batch(
                ScanContext::default()
                    .batch(vec![ScanObservation {
                        reported_playtime_ms: Some(value),
                        reported_last_played_at: None,
                        identifiers: vec![],
                        game: SourceGameRef {
                            source_instance_id: "test".into(),
                            source_game_id: "1".into(),
                        },
                        title: Some("Game".into()),
                        ownership: OwnershipState::Owned,
                        installations: vec![],
                    }])
                    .unwrap(),
            )
            .await
            .unwrap();
        let view = store.view(&f.game).await.unwrap();
        assert_eq!(view.reported.len(), 1);
        assert_eq!(view.reported[0].reported_ms, value);
        assert_eq!(view.local_ms, 3000);
        assert_eq!(view.sessions.len(), 1);
    }
}
#[test]
fn candidate_scan_is_bounded_cancellable_unicode_and_filters_junk() {
    let temp = tempfile::tempdir().unwrap();
    for name in [
        "Game Ω/game.exe",
        "Game Ω/Binaries/game-shipping.exe",
        "Game Ω/redist/helper.exe",
        "Game Ω/setup.exe",
    ] {
        let path = temp.path().join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"fixture").unwrap();
    }
    let roots = vec![temp.path().join("Game Ω")];
    assert_eq!(candidates(&roots, &false.into()).unwrap().len(), 2);
    assert!(candidates(&roots, &true.into()).is_err());
    assert!(candidates(&[temp.path().join("missing")], &false.into()).is_err());
    let mut deep = roots[0].clone();
    for _ in 0..34 {
        deep = deep.join("d");
    }
    std::fs::create_dir_all(deep).unwrap();
    assert!(candidates(&roots, &false.into()).is_err());
}

#[tokio::test]
async fn separate_direct_processes_can_share_an_executable_and_preferences_do_not_fall_back() {
    let f = Fixture::new(false).await;
    sqlx::query("INSERT INTO games VALUES('other','Other','other',1,1)")
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES('overlap','other','test','2',1,1)").execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO installations SELECT 'overlap-install','overlap',location_key,state,install_path,discovered_at,updated_at FROM installations LIMIT 1").execute(f.db.pool()).await.unwrap();
    let first = f.service.launch(&f.game, None).await.unwrap();
    let second = f.service.launch("other", None).await.unwrap();
    assert_ne!(first.id, second.id);
    f.service.cancel(&second.id).await.unwrap();
    f.service.cancel(&first.id).await.unwrap();
    sqlx::query("INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES('uninstalled',?,'test','3',1,1)").bind(&f.game).execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO preferred_game_sources VALUES(?,'uninstalled')")
        .bind(&f.game)
        .execute(f.db.pool())
        .await
        .unwrap();
    assert!(f
        .service
        .launch(&f.game, None)
        .await
        .unwrap_err()
        .contains("installed directory"));
    assert!(f
        .service
        .launch(&f.game, Some(&f.association))
        .await
        .is_ok());
}

#[tokio::test]
async fn one_direct_process_cannot_be_attributed_to_two_games() {
    let f = Fixture::new_with_dispatch(false, true).await;
    sqlx::query("INSERT INTO games VALUES('other','Other','other',1,1)")
        .execute(f.db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES('same-process','other','test','2',1,1)").execute(f.db.pool()).await.unwrap();
    sqlx::query("INSERT INTO installations SELECT 'same-process-install','same-process',location_key,state,install_path,discovered_at,updated_at FROM installations LIMIT 1").execute(f.db.pool()).await.unwrap();
    let first = f.service.launch(&f.game, None).await.unwrap();
    let error = f.service.launch("other", None).await.unwrap_err();
    assert!(error.contains("already attributed"));
    assert_eq!(
        f.service
            .statuses()
            .await
            .iter()
            .filter(|status| matches!(status.state.as_str(), "waiting" | "running"))
            .count(),
        1
    );
    f.service.cancel(&first.id).await.unwrap();
}

#[tokio::test]
#[ignore = "launches only the repository-built harmless eight-second probe; build --example shadow_hub_probe first"]
async fn native_helper_dispatch_full_path_session_and_reopen() {
    use shadow_hub_lib::infrastructure::launch::{NativeLauncher, NativeProcesses};
    let f = Fixture::new(false).await;
    let helper = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target/debug/examples/shadow_hub_probe.exe");
    assert!(helper.is_file(), "Build the harmless probe example first");
    std::fs::copy(helper, &f.program).unwrap();
    let source: Arc<dyn LibrarySource> = Arc::new(Source {
        instance: "test".into(),
        descriptor: descriptor("test", "Test"),
        program: f.program.clone(),
    });
    let registry = Arc::new(LibrarySourceRegistry::new([source]).unwrap());
    let scans = ScanCoordinator::initialize(
        &f.db,
        registry.clone(),
        LibraryService::new(&f.db),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    let service = LaunchService::new(
        f.db.pool().clone(),
        registry,
        Arc::new(NativeLauncher),
        Arc::new(NativeProcesses),
        scans,
    )
    .await
    .unwrap();
    service.launch(&f.game, None).await.unwrap();
    let mut running = false;
    for _ in 0..8 {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        service.poll().await.unwrap();
        let state = service.statuses().await[0].state.clone();
        running |= state == "running";
        if state == "completed" {
            break;
        }
    }
    assert!(running, "Full-path match was not observed");
    assert_eq!(service.statuses().await[0].state, "completed");
    let view = PlaytimeStore(f.db.pool().clone())
        .view(&f.game)
        .await
        .unwrap();
    assert!((2000..=10000).contains(&view.local_ms));
    service.shutdown().await.unwrap();
    f.db.pool().close().await;
    let reopened = Database::initialize(&f.paths).await.unwrap();
    let after = PlaytimeStore(reopened.pool().clone())
        .view(&f.game)
        .await
        .unwrap();
    assert_eq!(after.local_ms, view.local_ms);
    println!(
        "native_probe sessions={} observed_ms={} persisted_ms={}",
        after.sessions.len(),
        view.local_ms,
        after.local_ms
    );
}

/// A made-up list of what runs, and what was asked of it.
#[derive(Default)]
struct Control {
    running: Mutex<Vec<RunningProcess>>,
    asked: Mutex<Vec<u32>>,
    ended: Mutex<Vec<u32>>,
    refuse: bool,
}
impl ProcessControl for Control {
    fn running(&self) -> Result<Vec<RunningProcess>, String> {
        Ok(self.running.lock().unwrap().clone())
    }
    fn ask_to_close(&self, process: &RunningProcess, asked: &mut HashSet<isize>) -> CloseAnswer {
        if asked.insert(process.process_id as isize) {
            self.asked.lock().unwrap().push(process.process_id);
        }
        self.answer()
    }
    fn end(&self, process: &RunningProcess) -> CloseAnswer {
        self.ended.lock().unwrap().push(process.process_id);
        self.answer()
    }
}
impl Control {
    fn answer(&self) -> CloseAnswer {
        if self.refuse {
            CloseAnswer::Refused
        } else {
            CloseAnswer::Asked
        }
    }
}
const WAIT: Duration = Duration::from_millis(150);

async fn closing(refuse: bool) -> (Fixture, LaunchService, Arc<Control>, String) {
    let f = Fixture::new(false).await;
    let control = Arc::new(Control {
        refuse,
        ..Default::default()
    });
    let process = |process_id, path: PathBuf, started| RunningProcess {
        process_id,
        parent_id: 1,
        path,
        started,
    };
    *control.running.lock().unwrap() = vec![
        process(42, f.program.clone(), 500),
        // The same program, not started by SHADOW HUB (an emulator with another game).
        process(77, f.program.clone(), 400),
        process(78, PathBuf::from(r"C:\Steam\steam.exe"), 100),
    ];
    let service = f
        .service
        .clone()
        .with_process_control(control.clone(), WAIT);
    let id = service.launch(&f.game, None).await.unwrap().id;
    (f, service, control, id)
}

#[tokio::test]
async fn close_game_asks_only_the_game_and_the_session_ends_as_usual() {
    let (f, service, control, id) = closing(false).await;
    let mut completed = service.subscribe_completed_sessions();
    f.present();
    service.poll().await.unwrap();
    assert_eq!(service.close(&id).await.unwrap().closing, Some("asked"));
    // Pressed twice, and polled: its window is asked once.
    service.close(&id).await.unwrap();
    service.poll().await.unwrap();
    assert_eq!(*control.asked.lock().unwrap(), [42]);
    // Too early to force, and nothing was ended.
    assert!(service.force_close(&id).await.is_err());
    f.absent();
    control.running.lock().unwrap().remove(0);
    service.poll().await.unwrap();
    service.poll().await.unwrap();
    let status = &service.statuses().await[0];
    assert_eq!((status.state.as_str(), status.closing), ("completed", None));
    // What the after-game backup and the play time wait for.
    assert_eq!(completed.try_recv().unwrap(), f.game);
    assert!(control.ended.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_game_that_stays_open_can_be_forced_only_after_the_wait_and_only_when_asked() {
    let (f, service, control, id) = closing(false).await;
    f.present();
    service.poll().await.unwrap();
    assert!(
        service.force_close(&id).await.is_err(),
        "never asked to close"
    );
    service.close(&id).await.unwrap();
    tokio::time::sleep(WAIT * 2).await;
    service.poll().await.unwrap();
    assert_eq!(service.statuses().await[0].closing, Some("open"));
    assert!(control.ended.lock().unwrap().is_empty(), "never by itself");
    // "Keep playing" takes the offer away again.
    service.keep_open(&id).await.unwrap();
    assert_eq!(service.statuses().await[0].closing, None);
    assert!(service.force_close(&id).await.is_err());
    service.close(&id).await.unwrap();
    tokio::time::sleep(WAIT * 2).await;
    service.poll().await.unwrap();
    service.force_close(&id).await.unwrap();
    assert_eq!(*control.ended.lock().unwrap(), [42]);
}

#[tokio::test]
async fn a_reused_process_id_is_never_closed_and_a_refusal_is_said() {
    let (f, service, control, id) = closing(false).await;
    f.present();
    service.poll().await.unwrap();
    // The game ended and Windows gave its id to the same program, started again by someone else.
    control.running.lock().unwrap()[0].started = 900;
    service.close(&id).await.unwrap();
    assert!(control.asked.lock().unwrap().is_empty());

    let (f, service, _, id) = closing(true).await;
    f.present();
    service.poll().await.unwrap();
    assert_eq!(service.close(&id).await.unwrap().closing, Some("refused"));
    assert_eq!(service.statuses().await[0].state, "running");
    assert!(service.force_close(&id).await.is_err());
}

#[tokio::test]
async fn cancel_while_starting_closes_the_window_as_soon_as_there_is_one() {
    let (f, service, control, id) = closing(false).await;
    let game = control.running.lock().unwrap().remove(0);
    service.cancel_start(&id).await.unwrap();
    assert!(control.asked.lock().unwrap().is_empty());
    control.running.lock().unwrap().push(game);
    f.present();
    service.poll().await.unwrap();
    assert_eq!(*control.asked.lock().unwrap(), [42]);
}

/// The Windows calls themselves, on a copy of a harmless program of Windows' own (it waits and does nothing).
#[cfg(windows)]
#[test]
fn windows_ends_only_the_very_process_that_was_named() {
    use shadow_hub_lib::infrastructure::game_processes::NativeProcessControl;
    use std::os::windows::process::CommandExt;
    let temp = tempfile::tempdir().unwrap();
    let program = temp.path().join("quiet.exe");
    std::fs::copy(r"C:\Windows\System32\PING.EXE", &program).unwrap();
    let mut child = std::process::Command::new(&program)
        .args(["-n", "60", "127.0.0.1"])
        .stdout(std::process::Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .unwrap();
    let found = NativeProcessControl
        .running()
        .unwrap()
        .into_iter()
        .find(|process| process.process_id == child.id())
        .unwrap();
    assert_eq!(found.path.file_name().unwrap(), "quiet.exe");
    assert_eq!(found.parent_id, std::process::id());
    let other = RunningProcess {
        started: found.started - 1,
        ..found.clone()
    };
    NativeProcessControl.ask_to_close(&found, &mut HashSet::new());
    NativeProcessControl.end(&other);
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        child.try_wait().unwrap().is_none(),
        "another start time: left alone"
    );
    assert_eq!(NativeProcessControl.end(&found), CloseAnswer::Asked);
    assert_eq!(child.wait().unwrap().code(), Some(1));
}
