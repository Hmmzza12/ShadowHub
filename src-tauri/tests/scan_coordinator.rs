use std::{
    num::NonZeroUsize,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::{LibraryService, ScanCoordinator, ScanCoordinatorConfig, ScanCoordinatorError},
    domain::{
        Availability, OwnershipState, ScanBatch, ScanCompletion, ScanContext, ScanObservation,
        ScanProgress, ScanRunId, ScanRunState, ScanSummary, ScopeCompleteness, SourceError,
        SourceGameRef, SourceInstanceId, SourceTypeId,
    },
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryPageRequest, ScanRunStore},
    plugins::{
        LibrarySource, LibrarySourceRegistry, ScanSink, SourceCapabilities, SourceDescriptor,
    },
};
use sqlx::Executor;
use tempfile::TempDir;
use tokio::sync::Notify;

#[derive(Clone, Copy)]
enum Outcome {
    Complete,
    Partial,
    CoverageUnproven,
    Fail,
    Panic,
}

#[derive(Default)]
struct ConcurrencyTracker {
    current: AtomicUsize,
    maximum: AtomicUsize,
}

impl ConcurrencyTracker {
    fn enter(self: &Arc<Self>) -> ConcurrencyGuard {
        let current = self.current.fetch_add(1, Ordering::SeqCst) + 1;
        self.maximum.fetch_max(current, Ordering::SeqCst);
        ConcurrencyGuard {
            tracker: self.clone(),
        }
    }
}

struct ConcurrencyGuard {
    tracker: Arc<ConcurrencyTracker>,
}

impl Drop for ConcurrencyGuard {
    fn drop(&mut self) {
        self.tracker.current.fetch_sub(1, Ordering::SeqCst);
    }
}

struct FakeSource {
    instance_id: SourceInstanceId,
    descriptor: SourceDescriptor,
    availability: Availability,
    batches: Vec<Vec<ScanObservation>>,
    outcome: Outcome,
    pause_after: Option<usize>,
    paused: Arc<Notify>,
    resume: Arc<Notify>,
    scan_calls: Arc<AtomicUsize>,
    tracker: Option<Arc<ConcurrencyTracker>>,
    delay: Duration,
}

impl FakeSource {
    fn complete(id: &str, games: &[&str]) -> Self {
        let observations = games
            .iter()
            .map(|game| observation(id, game))
            .collect::<Vec<_>>();
        Self {
            instance_id: SourceInstanceId::new(id),
            descriptor: SourceDescriptor {
                source_type_id: SourceTypeId::new("fake"),
                display_name: format!("Fake {id}"),
                capabilities: SourceCapabilities {
                    library_scan: true,
                    launch_target: false,
                },
                required_configuration: Vec::new(),
            },
            availability: Availability::Available,
            batches: observations.into_iter().map(|item| vec![item]).collect(),
            outcome: Outcome::Complete,
            pause_after: None,
            paused: Arc::new(Notify::new()),
            resume: Arc::new(Notify::new()),
            scan_calls: Arc::new(AtomicUsize::new(0)),
            tracker: None,
            delay: Duration::ZERO,
        }
    }

    fn paused_after(mut self, batches: usize) -> Self {
        self.pause_after = Some(batches);
        self
    }

    fn with_outcome(mut self, outcome: Outcome) -> Self {
        self.outcome = outcome;
        self
    }

    fn with_tracker(mut self, tracker: Arc<ConcurrencyTracker>) -> Self {
        self.tracker = Some(tracker);
        self
    }

    fn delayed(mut self, delay: Duration) -> Self {
        self.delay = delay;
        self
    }

    fn unavailable(mut self) -> Self {
        self.availability = Availability::Unavailable {
            reason: "test unavailable".into(),
        };
        self
    }
}

#[async_trait]
impl LibrarySource for FakeSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.instance_id
    }

    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }

    async fn availability(&self) -> Result<Availability, SourceError> {
        Ok(self.availability.clone())
    }

    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        self.scan_calls.fetch_add(1, Ordering::SeqCst);
        let _guard = self.tracker.as_ref().map(ConcurrencyTracker::enter);
        if self.pause_after == Some(0) {
            self.paused.notify_one();
            self.resume.notified().await;
        }

        let mut observations = 0_u64;
        let mut batches = 0_u64;
        for (index, items) in self.batches.iter().enumerate() {
            let batch = context.batch(items.clone())?;
            observations += batch.len() as u64;
            batches += 1;
            sink.send(batch).await?;
            if self.pause_after == Some(index + 1) {
                self.paused.notify_one();
                self.resume.notified().await;
            }
            if !self.delay.is_zero() {
                tokio::time::sleep(self.delay).await;
            }
        }
        if self.batches.is_empty() && !self.delay.is_zero() {
            tokio::time::sleep(self.delay).await;
        }

        match self.outcome {
            Outcome::Complete => Ok(ScanSummary {
                observations,
                batches,
                completion: ScanCompletion::Complete,
            }),
            Outcome::Partial => Ok(ScanSummary {
                observations,
                batches,
                completion: ScanCompletion::Partial {
                    reason: "test partial".into(),
                },
            }),
            Outcome::CoverageUnproven => Ok(ScanSummary {
                observations,
                batches,
                completion: ScanCompletion::CoverageUnproven,
            }),
            Outcome::Fail => Err(SourceError::ScanFailed {
                reason: "test source failure".into(),
            }),
            Outcome::Panic => panic!("test source panic must be isolated"),
        }
    }
}

struct Fixture {
    _temporary: TempDir,
    database: Database,
    library: LibraryService,
    coordinator: ScanCoordinator,
}

impl Fixture {
    async fn new(sources: Vec<Arc<dyn LibrarySource>>) -> Self {
        let temporary = TempDir::new().unwrap();
        let paths = storage_paths(temporary.path());
        let database = Database::initialize(&paths).await.unwrap();
        let library = LibraryService::new(&database);
        let registry = Arc::new(LibrarySourceRegistry::new(sources).unwrap());
        let coordinator = ScanCoordinator::initialize(
            &database,
            registry,
            library.clone(),
            ScanCoordinatorConfig::default(),
        )
        .await
        .unwrap();
        Self {
            _temporary: temporary,
            database,
            library,
            coordinator,
        }
    }
}

fn storage_paths(root: &Path) -> StoragePaths {
    let root = root.to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    paths
}

fn observation(source: &str, game: &str) -> ScanObservation {
    ScanObservation {
        reported_playtime_ms: None,
        reported_last_played_at: None,
        identifiers: vec![],
        game: SourceGameRef {
            source_instance_id: SourceInstanceId::new(source),
            source_game_id: game.into(),
        },
        title: Some(format!("Game {source} {game}")),
        ownership: OwnershipState::Owned,
        installations: Vec::new(),
    }
}

fn batch(source: &str, game: &str) -> ScanBatch {
    ScanContext::new(NonZeroUsize::new(1).unwrap())
        .batch(vec![observation(source, game)])
        .unwrap()
}

fn terminal(state: ScanRunState) -> bool {
    matches!(
        state,
        ScanRunState::Completed
            | ScanRunState::Partial
            | ScanRunState::Cancelled
            | ScanRunState::Failed
            | ScanRunState::Interrupted
    )
}

async fn wait_for_terminal(coordinator: &ScanCoordinator, run_id: &ScanRunId) -> ScanProgress {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let progress = coordinator.status(run_id).await.unwrap();
            if terminal(progress.state) {
                break progress;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("scan did not finish")
}

#[tokio::test(flavor = "current_thread")]
async fn maintenance_pause_rejects_new_scans_until_released() {
    let source: Arc<dyn LibrarySource> = Arc::new(FakeSource::complete("source-a", &["1"]));
    let fixture = Fixture::new(vec![source]).await;
    let pause = fixture.coordinator.pause_new_scans().await.unwrap();

    assert!(matches!(
        fixture
            .coordinator
            .start_scan(&SourceInstanceId::new("source-a"))
            .await,
        Err(ScanCoordinatorError::Paused)
    ));

    drop(pause);
    let run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("source-a"))
        .await
        .unwrap();
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &run.run_id)
            .await
            .state,
        ScanRunState::Completed
    );
}

async fn wait_for_state(
    coordinator: &ScanCoordinator,
    run_id: &ScanRunId,
    expected: ScanRunState,
) -> ScanProgress {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let progress = coordinator.status(run_id).await.unwrap();
            if progress.state == expected {
                break progress;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("scan did not reach expected state")
}

async fn wait_for_committed_batches(
    coordinator: &ScanCoordinator,
    run_id: &ScanRunId,
    expected: u64,
) -> ScanProgress {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let progress = coordinator.status(run_id).await.unwrap();
            if progress.committed_batches >= expected {
                break progress;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("scan did not commit the expected batches")
}

#[tokio::test]
async fn successful_scan_moves_from_queued_to_running_to_completed_with_committed_progress() {
    let source = Arc::new(FakeSource::complete("success", &["one", "two"]).paused_after(1));
    let paused = source.paused.clone();
    let resume = source.resume.clone();
    let fixture = Fixture::new(vec![source]).await;

    let queued = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("success"))
        .await
        .unwrap();
    assert_eq!(queued.state, ScanRunState::Queued);
    paused.notified().await;
    let running = wait_for_committed_batches(&fixture.coordinator, &queued.run_id, 1).await;
    assert_eq!(running.state, ScanRunState::Running);
    assert_eq!(running.committed_batches, 1);
    assert_eq!(running.committed_observations, 1);
    let page_during_scan = fixture
        .library
        .library_page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(page_during_scan.total, 1);

    resume.notify_one();
    let completed = wait_for_terminal(&fixture.coordinator, &queued.run_id).await;
    assert_eq!(completed.state, ScanRunState::Completed);
    assert_eq!(completed.completeness, ScopeCompleteness::Complete);
    assert_eq!(completed.committed_batches, 2);
    assert_eq!(completed.committed_observations, 2);
    assert!(completed.error.is_none());
}

#[tokio::test]
async fn repeated_complete_scan_is_idempotent() {
    let source = Arc::new(FakeSource::complete("repeat", &["one"]));
    let fixture = Fixture::new(vec![source]).await;
    let first = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("repeat"))
        .await
        .unwrap();
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &first.run_id)
            .await
            .state,
        ScanRunState::Completed
    );
    let revision = fixture.library.revision().await.unwrap();

    let second = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("repeat"))
        .await
        .unwrap();
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &second.run_id)
            .await
            .state,
        ScanRunState::Completed
    );
    assert_eq!(fixture.library.revision().await.unwrap(), revision);

    let latest = fixture.coordinator.latest_source_statuses().await.unwrap();
    assert_eq!(latest.len(), 1);
    assert_eq!(latest[0].run_id, second.run_id);
}

#[tokio::test]
async fn partial_unavailable_failure_and_panic_have_safe_distinct_outcomes() {
    let partial = Arc::new(FakeSource::complete("partial", &[]).with_outcome(Outcome::Partial));
    let unavailable = Arc::new(FakeSource::complete("unavailable", &[]).unavailable());
    let unavailable_calls = unavailable.scan_calls.clone();
    let failed = Arc::new(FakeSource::complete("failed", &[]).with_outcome(Outcome::Fail));
    let panicked = Arc::new(FakeSource::complete("panicked", &[]).with_outcome(Outcome::Panic));
    let fixture = Fixture::new(vec![partial, unavailable, failed, panicked]).await;

    let partial_run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("partial"))
        .await
        .unwrap();
    let unavailable_run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("unavailable"))
        .await
        .unwrap();
    let failed_run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("failed"))
        .await
        .unwrap();
    let panic_run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("panicked"))
        .await
        .unwrap();

    let partial_status = wait_for_terminal(&fixture.coordinator, &partial_run.run_id).await;
    assert_eq!(partial_status.state, ScanRunState::Partial);
    assert_eq!(partial_status.completeness, ScopeCompleteness::Partial);
    assert_eq!(partial_status.error.unwrap().code, "PARTIAL_SCOPE");

    let unavailable_status = wait_for_terminal(&fixture.coordinator, &unavailable_run.run_id).await;
    assert_eq!(unavailable_status.state, ScanRunState::Partial);
    assert_eq!(
        unavailable_status.completeness,
        ScopeCompleteness::Unavailable
    );
    assert_eq!(unavailable_status.error.unwrap().code, "SOURCE_UNAVAILABLE");
    assert_eq!(unavailable_calls.load(Ordering::SeqCst), 0);

    let failed_status = wait_for_terminal(&fixture.coordinator, &failed_run.run_id).await;
    assert_eq!(failed_status.state, ScanRunState::Failed);
    assert_eq!(failed_status.error.unwrap().code, "SOURCE_ERROR");

    let panic_status = wait_for_terminal(&fixture.coordinator, &panic_run.run_id).await;
    assert_eq!(panic_status.state, ScanRunState::Failed);
    assert_eq!(panic_status.error.unwrap().code, "SOURCE_PANIC");
}

#[tokio::test]
async fn cooperative_cancellation_keeps_committed_batches_and_marks_cancelled() {
    let source = Arc::new(FakeSource::complete("cancel", &["one", "two"]).paused_after(1));
    let paused = source.paused.clone();
    let resume = source.resume.clone();
    let fixture = Fixture::new(vec![source]).await;
    let run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("cancel"))
        .await
        .unwrap();
    paused.notified().await;
    let running = wait_for_committed_batches(&fixture.coordinator, &run.run_id, 1).await;
    assert_eq!(running.committed_batches, 1);

    assert!(fixture.coordinator.cancel_scan(&run.run_id).await.unwrap());
    resume.notify_one();
    let cancelled = wait_for_terminal(&fixture.coordinator, &run.run_id).await;
    assert_eq!(cancelled.state, ScanRunState::Cancelled);
    assert_eq!(cancelled.completeness, ScopeCompleteness::Cancelled);
    assert!(cancelled.cancellation_requested);
    assert_eq!(cancelled.committed_batches, 1);
    assert_eq!(
        fixture
            .library
            .library_page(LibraryPageRequest::new(0, 10).unwrap())
            .await
            .unwrap()
            .total,
        1
    );
}

#[tokio::test]
async fn duplicate_source_is_rejected_while_distinct_sources_remain_independent() {
    let blocked = Arc::new(FakeSource::complete("blocked", &[]).paused_after(0));
    let resume = blocked.resume.clone();
    let independent = Arc::new(FakeSource::complete("independent", &[]));
    let fixture = Fixture::new(vec![blocked, independent]).await;
    let first = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("blocked"))
        .await
        .unwrap();
    wait_for_state(&fixture.coordinator, &first.run_id, ScanRunState::Running).await;
    assert!(matches!(
        fixture
            .coordinator
            .start_scan(&SourceInstanceId::new("blocked"))
            .await
            .unwrap_err(),
        ScanCoordinatorError::ActiveScanExists(_)
    ));

    let second = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("independent"))
        .await
        .unwrap();
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &second.run_id)
            .await
            .state,
        ScanRunState::Completed
    );
    resume.notify_one();
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &first.run_id)
            .await
            .state,
        ScanRunState::Completed
    );
}

#[tokio::test]
async fn global_scan_concurrency_is_bounded_to_two_jobs() {
    let tracker = Arc::new(ConcurrencyTracker::default());
    let sources = (0..3)
        .map(|index| {
            Arc::new(
                FakeSource::complete(&format!("bounded-{index}"), &[])
                    .with_tracker(tracker.clone())
                    .delayed(Duration::from_millis(100)),
            ) as Arc<dyn LibrarySource>
        })
        .collect();
    let fixture = Fixture::new(sources).await;
    let mut runs = Vec::new();
    for index in 0..3 {
        runs.push(
            fixture
                .coordinator
                .start_scan(&SourceInstanceId::new(format!("bounded-{index}")))
                .await
                .unwrap(),
        );
    }
    for run in &runs {
        wait_for_terminal(&fixture.coordinator, &run.run_id).await;
    }
    assert_eq!(tracker.maximum.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn non_complete_scans_never_remove_previously_known_data() {
    let partial =
        Arc::new(FakeSource::complete("known-partial", &[]).with_outcome(Outcome::Partial));
    let failed = Arc::new(FakeSource::complete("known-failed", &[]).with_outcome(Outcome::Fail));
    let cancelled = Arc::new(FakeSource::complete("known-cancelled", &[]).paused_after(0));
    let resume = cancelled.resume.clone();
    let fixture = Fixture::new(vec![partial.clone(), failed.clone(), cancelled.clone()]).await;

    for source in [&partial, &failed, &cancelled] {
        fixture
            .library
            .register_source(source.as_ref())
            .await
            .unwrap();
        fixture
            .library
            .ingest_batch(batch(source.instance_id().as_str(), "existing"))
            .await
            .unwrap();
    }
    let partial_run = fixture
        .coordinator
        .start_scan(partial.instance_id())
        .await
        .unwrap();
    let failed_run = fixture
        .coordinator
        .start_scan(failed.instance_id())
        .await
        .unwrap();
    let cancelled_run = fixture
        .coordinator
        .start_scan(cancelled.instance_id())
        .await
        .unwrap();
    wait_for_state(
        &fixture.coordinator,
        &cancelled_run.run_id,
        ScanRunState::Running,
    )
    .await;
    fixture
        .coordinator
        .cancel_scan(&cancelled_run.run_id)
        .await
        .unwrap();
    resume.notify_one();
    wait_for_terminal(&fixture.coordinator, &partial_run.run_id).await;
    wait_for_terminal(&fixture.coordinator, &failed_run.run_id).await;
    wait_for_terminal(&fixture.coordinator, &cancelled_run.run_id).await;

    assert_eq!(
        fixture
            .library
            .library_page(LibraryPageRequest::new(0, 10).unwrap())
            .await
            .unwrap()
            .total,
        3
    );
}

#[tokio::test]
async fn restart_interrupts_stale_runs_without_removing_committed_library_data() {
    let temporary = TempDir::new().unwrap();
    let paths = storage_paths(temporary.path());
    let database = Database::initialize(&paths).await.unwrap();
    let library = LibraryService::new(&database);
    let source_a = FakeSource::complete("stale-a", &[]);
    let source_b = FakeSource::complete("stale-b", &[]);
    library.register_source(&source_a).await.unwrap();
    library.register_source(&source_b).await.unwrap();
    library
        .ingest_batch(batch("stale-a", "existing"))
        .await
        .unwrap();
    let runs = ScanRunStore::new(database.pool().clone());
    let queued = runs.queue(source_a.instance_id()).await.unwrap();
    let running = runs.queue(source_b.instance_id()).await.unwrap();
    runs.mark_running(&running.run_id).await.unwrap();

    let coordinator = ScanCoordinator::initialize(
        &database,
        Arc::new(LibrarySourceRegistry::default()),
        library.clone(),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    for run in [queued, running] {
        let status = coordinator.status(&run.run_id).await.unwrap();
        assert_eq!(status.state, ScanRunState::Interrupted);
        assert_eq!(status.completeness, ScopeCompleteness::Unavailable);
        assert_eq!(status.error.unwrap().code, "APPLICATION_INTERRUPTED");
    }
    assert_eq!(
        library
            .library_page(LibraryPageRequest::new(0, 10).unwrap())
            .await
            .unwrap()
            .total,
        1
    );
}

#[tokio::test]
async fn database_ingestion_failure_is_distinct_from_source_failure() {
    let source = Arc::new(FakeSource::complete("database-failure", &["one"]));
    let fixture = Fixture::new(vec![source]).await;
    fixture
        .database
        .pool()
        .execute(
            "CREATE TRIGGER reject_scan_game BEFORE INSERT ON games \
             BEGIN SELECT RAISE(ABORT, 'test database failure'); END",
        )
        .await
        .unwrap();
    let run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("database-failure"))
        .await
        .unwrap();
    let failed = wait_for_terminal(&fixture.coordinator, &run.run_id).await;
    assert_eq!(failed.state, ScanRunState::Failed);
    assert_eq!(failed.error.unwrap().code, "DATABASE_ERROR");
}

#[tokio::test]
async fn source_failure_does_not_stop_an_unrelated_scan() {
    let failed =
        Arc::new(FakeSource::complete("isolated-failure", &[]).with_outcome(Outcome::Fail));
    let successful = Arc::new(FakeSource::complete("isolated-success", &["one"]));
    let fixture = Fixture::new(vec![failed, successful]).await;
    let failed_run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("isolated-failure"))
        .await
        .unwrap();
    let successful_run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("isolated-success"))
        .await
        .unwrap();
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &failed_run.run_id)
            .await
            .state,
        ScanRunState::Failed
    );
    assert_eq!(
        wait_for_terminal(&fixture.coordinator, &successful_run.run_id)
            .await
            .state,
        ScanRunState::Completed
    );
}

#[tokio::test]
async fn coverage_unproven_keeps_unseen_games_without_a_read_failure() {
    let source =
        Arc::new(FakeSource::complete("unproven", &[]).with_outcome(Outcome::CoverageUnproven));
    let fixture = Fixture::new(vec![source]).await;
    let run = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new("unproven"))
        .await
        .unwrap();
    let status = wait_for_terminal(&fixture.coordinator, &run.run_id).await;
    // Same integrity as a partial scan (unseen games stay), but a distinct, non-failure code.
    assert_eq!(status.state, ScanRunState::Partial);
    assert_eq!(status.completeness, ScopeCompleteness::Partial);
    assert_eq!(status.error.unwrap().code, "COVERAGE_UNPROVEN");
}
