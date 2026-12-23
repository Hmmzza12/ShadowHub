use std::{
    collections::HashMap,
    num::NonZeroUsize,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use async_trait::async_trait;
use thiserror::Error;
use tokio::sync::{mpsc, watch, Mutex, Semaphore};

use crate::{
    domain::{
        Availability, SafeScanError, ScanBatch, ScanCompletion, ScanContext, ScanProgress,
        ScanRunId, ScanRunState, ScanSinkError, ScopeCompleteness, SourceInstanceId,
    },
    persistence::{Database, LibraryPersistenceError, ScanRunPersistenceError, ScanRunStore},
    plugins::{LibrarySource, LibrarySourceRegistry, ScanSink},
};

use super::{LibraryService, LibraryServiceError};

const SOURCE_UNAVAILABLE: &str = "SOURCE_UNAVAILABLE";
const SOURCE_CONFIGURATION_REQUIRED: &str = "SOURCE_CONFIGURATION_REQUIRED";
const SOURCE_ERROR: &str = "SOURCE_ERROR";
const SOURCE_PANIC: &str = "SOURCE_PANIC";
const DATABASE_ERROR: &str = "DATABASE_ERROR";
const INGESTION_ERROR: &str = "INGESTION_ERROR";
const PARTIAL_SCOPE: &str = "PARTIAL_SCOPE";
const COVERAGE_UNPROVEN: &str = "COVERAGE_UNPROVEN";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScanCoordinatorConfig {
    pub max_concurrent_jobs: NonZeroUsize,
    pub channel_capacity: NonZeroUsize,
    pub batch_size: NonZeroUsize,
}

impl Default for ScanCoordinatorConfig {
    fn default() -> Self {
        Self {
            max_concurrent_jobs: NonZeroUsize::new(2).expect("2 is non-zero"),
            channel_capacity: NonZeroUsize::new(2).expect("2 is non-zero"),
            batch_size: NonZeroUsize::new(100).expect("100 is non-zero"),
        }
    }
}

#[derive(Clone)]
pub struct ScanCoordinator {
    inner: Arc<CoordinatorInner>,
}

struct CoordinatorInner {
    registry: Arc<LibrarySourceRegistry>,
    library: LibraryService,
    runs: ScanRunStore,
    permits: Arc<Semaphore>,
    active: Mutex<HashMap<ScanRunId, watch::Sender<bool>>>,
    paused: AtomicBool,
    admission: Mutex<()>,
    config: ScanCoordinatorConfig,
    /// Looks at the scanned source's games again before the page hears about the scan.
    after_scan: std::sync::OnceLock<super::install_check::InstallCheck>,
}

impl ScanCoordinator {
    pub async fn initialize(
        database: &Database,
        registry: Arc<LibrarySourceRegistry>,
        library: LibraryService,
        config: ScanCoordinatorConfig,
    ) -> Result<Self, ScanCoordinatorError> {
        let runs = ScanRunStore::new(database.pool().clone());
        let interrupted = runs.interrupt_stale().await?;
        if interrupted > 0 {
            tracing::warn!(
                event = "stale_scans_interrupted",
                interrupted,
                "unfinished scans were marked interrupted"
            );
        }
        for source in registry.list() {
            library.register_source(source.as_ref()).await?;
        }
        Ok(Self {
            inner: Arc::new(CoordinatorInner {
                registry,
                library,
                runs,
                permits: Arc::new(Semaphore::new(config.max_concurrent_jobs.get())),
                active: Mutex::new(HashMap::new()),
                paused: AtomicBool::new(false),
                admission: Mutex::new(()),
                config,
                after_scan: std::sync::OnceLock::new(),
            }),
        })
    }

    /// From now on every scan is followed by a look at whether that source's games are still installed.
    pub fn check_after_scans(&self, check: super::install_check::InstallCheck) {
        let _ = self.inner.after_scan.set(check);
    }

    pub async fn start_scan(
        &self,
        source_instance_id: &SourceInstanceId,
    ) -> Result<ScanProgress, ScanCoordinatorError> {
        let _admission = self.mutation_guard().await?;
        if self.inner.paused.load(Ordering::Acquire) {
            return Err(ScanCoordinatorError::Paused);
        }
        let source = self
            .inner
            .registry
            .get(source_instance_id)
            .cloned()
            .ok_or_else(|| ScanCoordinatorError::UnknownSource(source_instance_id.clone()))?;
        let progress = match self.inner.runs.queue(source_instance_id).await {
            Ok(progress) => progress,
            Err(ScanRunPersistenceError::ActiveScanExists(source)) => {
                return Err(ScanCoordinatorError::ActiveScanExists(source));
            }
            Err(error) => return Err(error.into()),
        };

        let (cancellation, receiver) = watch::channel(false);
        self.inner
            .active
            .lock()
            .await
            .insert(progress.run_id.clone(), cancellation);
        let coordinator = self.clone();
        let run_id = progress.run_id.clone();
        tokio::spawn(async move {
            let scanned = source.instance_id().clone();
            coordinator.run_supervised(run_id, source, receiver).await;
            // A scan only reports the games it finds; the ones it no longer finds are looked for here.
            if let Some(check) = coordinator.inner.after_scan.get() {
                check.after_scan(&scanned).await;
            }
            crate::events::notify("scan");
        });
        Ok(progress)
    }

    pub async fn status(&self, run_id: &ScanRunId) -> Result<ScanProgress, ScanCoordinatorError> {
        self.inner.runs.get(run_id).await.map_err(Into::into)
    }

    pub async fn cancel_scan(&self, run_id: &ScanRunId) -> Result<bool, ScanCoordinatorError> {
        let requested = self.inner.runs.request_cancellation(run_id).await?;
        if requested {
            if let Some(cancellation) = self.inner.active.lock().await.get(run_id) {
                cancellation.send_replace(true);
            }
        }
        Ok(requested)
    }

    pub async fn active_scans(&self) -> Result<Vec<ScanProgress>, ScanCoordinatorError> {
        self.inner.runs.active().await.map_err(Into::into)
    }

    pub async fn latest_source_statuses(&self) -> Result<Vec<ScanProgress>, ScanCoordinatorError> {
        self.inner.runs.latest_by_source().await.map_err(Into::into)
    }

    pub async fn mutation_guard(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, ()>, ScanCoordinatorError> {
        let guard = self.inner.admission.lock().await;
        if self.inner.paused.load(Ordering::Acquire) {
            return Err(ScanCoordinatorError::Paused);
        }
        Ok(guard)
    }

    pub async fn pause_new_scans(&self) -> Result<ScanPause, ScanCoordinatorError> {
        let _admission = self.inner.admission.lock().await;
        self.inner
            .paused
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| ScanCoordinatorError::Paused)?;
        Ok(ScanPause {
            inner: self.inner.clone(),
            resume_on_drop: true,
        })
    }

    async fn run_supervised(
        &self,
        run_id: ScanRunId,
        source: Arc<dyn LibrarySource>,
        cancellation: watch::Receiver<bool>,
    ) {
        if let Err(error) = self.run_job(&run_id, source, cancellation).await {
            tracing::error!(
                event = "scan_coordinator_failure",
                run_id = %run_id,
                error_kind = error.kind(),
                "scan state could not be finalized"
            );
        }
        self.inner.active.lock().await.remove(&run_id);
    }

    async fn run_job(
        &self,
        run_id: &ScanRunId,
        source: Arc<dyn LibrarySource>,
        mut cancellation: watch::Receiver<bool>,
    ) -> Result<(), ScanCoordinatorError> {
        let permit = tokio::select! {
            biased;
            _ = wait_for_cancellation(&mut cancellation) => {
                self.finish_cancelled(run_id).await?;
                return Ok(());
            }
            permit = self.inner.permits.clone().acquire_owned() => {
                permit.map_err(|_| ScanCoordinatorError::CoordinatorStopped)?
            }
        };

        if is_cancelled(&cancellation) || self.inner.runs.cancellation_requested(run_id).await? {
            self.finish_cancelled(run_id).await?;
            return Ok(());
        }
        self.inner.runs.mark_running(run_id).await?;

        let availability_source = source.clone();
        let availability =
            tokio::spawn(async move { availability_source.availability().await }).await;
        match availability {
            Ok(Ok(Availability::Available | Availability::Degraded { .. })) => {}
            Ok(Ok(Availability::RequiresConfiguration { .. })) => {
                self.finish_unavailable(
                    run_id,
                    SOURCE_CONFIGURATION_REQUIRED,
                    "The source requires configuration before it can be scanned.",
                )
                .await?;
                return Ok(());
            }
            Ok(Ok(Availability::Unavailable { .. })) => {
                self.finish_unavailable(
                    run_id,
                    SOURCE_UNAVAILABLE,
                    "The source is currently unavailable.",
                )
                .await?;
                return Ok(());
            }
            Ok(Err(_)) => {
                self.finish_failed(
                    run_id,
                    SOURCE_ERROR,
                    "The source availability check failed.",
                )
                .await?;
                return Ok(());
            }
            Err(join_error) if join_error.is_panic() => {
                self.finish_failed(
                    run_id,
                    SOURCE_PANIC,
                    "The source availability check stopped unexpectedly.",
                )
                .await?;
                return Ok(());
            }
            Err(_) => {
                self.finish_failed(
                    run_id,
                    SOURCE_ERROR,
                    "The source availability check was interrupted.",
                )
                .await?;
                return Ok(());
            }
        }

        let (sender, mut receiver) = mpsc::channel(self.inner.config.channel_capacity.get());
        let mut sink = BoundedScanSink {
            sender,
            cancellation: cancellation.clone(),
        };
        let cancellation_flag = Arc::new(AtomicBool::new(false));
        let mut flag_receiver = cancellation.clone();
        let observed_flag = cancellation_flag.clone();
        let flag_task = tokio::spawn(async move {
            wait_for_cancellation(&mut flag_receiver).await;
            observed_flag.store(true, Ordering::Release);
        });
        let context = ScanContext::cancellable(self.inner.config.batch_size, cancellation_flag);
        let producer = tokio::spawn(async move { source.scan(&context, &mut sink).await });
        let mut ingestion_failure = None;
        let mut cancelled = false;

        loop {
            tokio::select! {
                biased;
                _ = wait_for_cancellation(&mut cancellation) => {
                    cancelled = true;
                    break;
                }
                batch = receiver.recv() => {
                    let Some(batch) = batch else { break };
                    if self.inner.runs.cancellation_requested(run_id).await? {
                        cancelled = true;
                        break;
                    }
                    let observations = batch.len() as u64;
                    if let Err(error) = self.inner.library.ingest_batch(batch).await {
                        ingestion_failure = Some(classify_ingestion_error(&error));
                        break;
                    }
                    self.inner
                        .runs
                        .record_committed_batch(run_id, observations)
                        .await?;
                }
            }
        }
        drop(receiver);
        let producer_result = producer.await;
        flag_task.abort();
        drop(permit);

        if cancelled || is_cancelled(&cancellation) {
            self.finish_cancelled(run_id).await?;
            return Ok(());
        }
        if let Some((code, message)) = ingestion_failure {
            self.finish_failed(run_id, code, message).await?;
            return Ok(());
        }

        match producer_result {
            Ok(Ok(summary)) => match summary.completion {
                ScanCompletion::Complete => {
                    self.inner
                        .runs
                        .finish(
                            run_id,
                            ScanRunState::Completed,
                            ScopeCompleteness::Complete,
                            None,
                        )
                        .await?;
                }
                ScanCompletion::Partial { .. } | ScanCompletion::CoverageUnproven => {
                    let error = if summary.completion == ScanCompletion::CoverageUnproven {
                        safe_error(
                            COVERAGE_UNPROVEN,
                            "Everything readable was read; this store cannot confirm the list is complete.",
                        )
                    } else {
                        safe_error(
                            PARTIAL_SCOPE,
                            "The source completed with incomplete coverage.",
                        )
                    };
                    self.inner
                        .runs
                        .finish(
                            run_id,
                            ScanRunState::Partial,
                            ScopeCompleteness::Partial,
                            Some(&error),
                        )
                        .await?;
                }
            },
            Ok(Err(_)) => {
                self.finish_failed(run_id, SOURCE_ERROR, "The source scan failed.")
                    .await?;
            }
            Err(join_error) if join_error.is_panic() => {
                self.finish_failed(
                    run_id,
                    SOURCE_PANIC,
                    "The source scan stopped unexpectedly.",
                )
                .await?;
            }
            Err(_) => {
                self.finish_failed(run_id, SOURCE_ERROR, "The source scan was interrupted.")
                    .await?;
            }
        }

        Ok(())
    }

    async fn finish_cancelled(&self, run_id: &ScanRunId) -> Result<(), ScanCoordinatorError> {
        self.inner
            .runs
            .finish(
                run_id,
                ScanRunState::Cancelled,
                ScopeCompleteness::Cancelled,
                None,
            )
            .await?;
        Ok(())
    }

    async fn finish_unavailable(
        &self,
        run_id: &ScanRunId,
        code: &'static str,
        message: &'static str,
    ) -> Result<(), ScanCoordinatorError> {
        let error = safe_error(code, message);
        self.inner
            .runs
            .finish(
                run_id,
                ScanRunState::Partial,
                ScopeCompleteness::Unavailable,
                Some(&error),
            )
            .await?;
        Ok(())
    }

    async fn finish_failed(
        &self,
        run_id: &ScanRunId,
        code: &'static str,
        message: &'static str,
    ) -> Result<(), ScanCoordinatorError> {
        let error = safe_error(code, message);
        self.inner
            .runs
            .finish(
                run_id,
                ScanRunState::Failed,
                ScopeCompleteness::Unavailable,
                Some(&error),
            )
            .await?;
        Ok(())
    }
}

pub struct ScanPause {
    inner: Arc<CoordinatorInner>,
    resume_on_drop: bool,
}

impl ScanPause {
    pub fn until_restart(mut self) {
        self.resume_on_drop = false;
    }
}

impl Drop for ScanPause {
    fn drop(&mut self) {
        if self.resume_on_drop {
            self.inner.paused.store(false, Ordering::Release);
        }
    }
}

struct BoundedScanSink {
    sender: mpsc::Sender<ScanBatch>,
    cancellation: watch::Receiver<bool>,
}

#[async_trait]
impl ScanSink for BoundedScanSink {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        if is_cancelled(&self.cancellation) {
            return Err(ScanSinkError::Closed);
        }
        tokio::select! {
            biased;
            _ = wait_for_cancellation(&mut self.cancellation) => Err(ScanSinkError::Closed),
            result = self.sender.send(batch) => result.map_err(|_| ScanSinkError::Closed),
        }
    }
}

fn is_cancelled(cancellation: &watch::Receiver<bool>) -> bool {
    *cancellation.borrow()
}

async fn wait_for_cancellation(cancellation: &mut watch::Receiver<bool>) {
    while !is_cancelled(cancellation) {
        if cancellation.changed().await.is_err() {
            return;
        }
    }
}

fn classify_ingestion_error(error: &LibraryServiceError) -> (&'static str, &'static str) {
    if matches!(
        error,
        LibraryServiceError::Persistence(LibraryPersistenceError::Database(_))
    ) {
        (
            DATABASE_ERROR,
            "A database operation prevented scan ingestion.",
        )
    } else {
        (
            INGESTION_ERROR,
            "A scan observation could not be stored safely.",
        )
    }
}

fn safe_error(code: &'static str, message: &'static str) -> SafeScanError {
    SafeScanError {
        code: code.to_owned(),
        message: message.to_owned(),
    }
}

#[derive(Debug, Error)]
pub enum ScanCoordinatorError {
    #[error("library source instance {0} is not registered")]
    UnknownSource(SourceInstanceId),
    #[error("source instance {0} already has an active scan")]
    ActiveScanExists(SourceInstanceId),
    #[error("new scans are temporarily paused")]
    Paused,
    #[error("the scan coordinator is stopping")]
    CoordinatorStopped,
    #[error(transparent)]
    Library(#[from] LibraryServiceError),
    #[error(transparent)]
    Persistence(#[from] ScanRunPersistenceError),
}

impl ScanCoordinatorError {
    fn kind(&self) -> &'static str {
        match self {
            Self::UnknownSource(_) => "unknown_source",
            Self::ActiveScanExists(_) => "active_scan_exists",
            Self::Paused => "paused",
            Self::CoordinatorStopped => "coordinator_stopped",
            Self::Library(_) => "library",
            Self::Persistence(_) => "persistence",
        }
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroUsize;

    use super::*;
    use crate::domain::{OwnershipState, ScanObservation, SourceGameRef};

    fn batch() -> ScanBatch {
        ScanContext::new(NonZeroUsize::new(1).unwrap())
            .batch(vec![ScanObservation {
                reported_playtime_ms: None,
                reported_last_played_at: None,
                identifiers: vec![],
                game: SourceGameRef {
                    source_instance_id: SourceInstanceId::new("backpressure"),
                    source_game_id: "game".into(),
                },
                title: Some("Game".into()),
                ownership: OwnershipState::Unknown,
                installations: Vec::new(),
            }])
            .unwrap()
    }

    #[tokio::test]
    async fn bounded_sink_applies_backpressure_at_capacity() {
        let (sender, _receiver) = mpsc::channel(1);
        let (_cancellation, receiver) = watch::channel(false);
        let mut sink = BoundedScanSink {
            sender,
            cancellation: receiver,
        };

        sink.send(batch()).await.unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(25), sink.send(batch()))
                .await
                .is_err()
        );
    }
}
