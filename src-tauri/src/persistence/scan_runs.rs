use std::time::{SystemTime, SystemTimeError, UNIX_EPOCH};

use sqlx::{Row, SqlitePool};
use thiserror::Error;
use uuid::Uuid;

use crate::domain::{
    SafeScanError, ScanProgress, ScanRunId, ScanRunState, ScopeCompleteness, SourceInstanceId,
};

const DEFAULT_SCOPE: &str = "library";
const INTERRUPTED_CODE: &str = "APPLICATION_INTERRUPTED";
const INTERRUPTED_MESSAGE: &str = "The application stopped before this scan finished.";

#[derive(Clone)]
pub struct ScanRunStore {
    pool: SqlitePool,
}

impl ScanRunStore {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn queue(
        &self,
        source_instance_id: &SourceInstanceId,
    ) -> Result<ScanProgress, ScanRunPersistenceError> {
        let run_id = ScanRunId::new(Uuid::new_v4().to_string());
        let now = unix_milliseconds()?;
        let result = sqlx::query(
            "INSERT INTO scan_runs \
             (id, source_instance_id, status, scope, completeness, created_at) \
             VALUES (?, ?, 'queued', ?, 'unavailable', ?)",
        )
        .bind(run_id.as_str())
        .bind(source_instance_id.as_str())
        .bind(DEFAULT_SCOPE)
        .bind(now)
        .execute(&self.pool)
        .await;

        match result {
            Ok(_) => self.get(&run_id).await,
            Err(sqlx::Error::Database(error)) if error.is_unique_violation() => Err(
                ScanRunPersistenceError::ActiveScanExists(source_instance_id.clone()),
            ),
            Err(error) => Err(error.into()),
        }
    }

    pub async fn mark_running(&self, run_id: &ScanRunId) -> Result<(), ScanRunPersistenceError> {
        let now = unix_milliseconds()?;
        let result = sqlx::query(
            "UPDATE scan_runs SET status = 'running', started_at = ? \
             WHERE id = ? AND status = 'queued' AND cancellation_requested = 0",
        )
        .bind(now)
        .bind(run_id.as_str())
        .execute(&self.pool)
        .await?;
        ensure_changed(result.rows_affected(), run_id)
    }

    pub async fn record_committed_batch(
        &self,
        run_id: &ScanRunId,
        observations: u64,
    ) -> Result<(), ScanRunPersistenceError> {
        let observations =
            i64::try_from(observations).map_err(|_| ScanRunPersistenceError::CountOverflow)?;
        let result = sqlx::query(
            "UPDATE scan_runs \
             SET committed_observations = committed_observations + ?, \
                 committed_batches = committed_batches + 1 \
             WHERE id = ? AND status = 'running'",
        )
        .bind(observations)
        .bind(run_id.as_str())
        .execute(&self.pool)
        .await?;
        ensure_changed(result.rows_affected(), run_id)
    }

    pub async fn request_cancellation(
        &self,
        run_id: &ScanRunId,
    ) -> Result<bool, ScanRunPersistenceError> {
        let result = sqlx::query(
            "UPDATE scan_runs SET cancellation_requested = 1 \
             WHERE id = ? AND status IN ('queued', 'running')",
        )
        .bind(run_id.as_str())
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn cancellation_requested(
        &self,
        run_id: &ScanRunId,
    ) -> Result<bool, ScanRunPersistenceError> {
        sqlx::query_scalar::<_, bool>("SELECT cancellation_requested FROM scan_runs WHERE id = ?")
            .bind(run_id.as_str())
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| ScanRunPersistenceError::NotFound(run_id.clone()))
    }

    pub async fn finish(
        &self,
        run_id: &ScanRunId,
        state: ScanRunState,
        completeness: ScopeCompleteness,
        error: Option<&SafeScanError>,
    ) -> Result<(), ScanRunPersistenceError> {
        if !matches!(
            state,
            ScanRunState::Completed
                | ScanRunState::Partial
                | ScanRunState::Cancelled
                | ScanRunState::Failed
                | ScanRunState::Interrupted
        ) {
            return Err(ScanRunPersistenceError::InvalidTerminalState(state));
        }
        let now = unix_milliseconds()?;
        let (error_code, error_message) = error
            .map(|error| (Some(error.code.as_str()), Some(error.message.as_str())))
            .unwrap_or((None, None));
        let result = sqlx::query(
            "UPDATE scan_runs \
             SET status = ?, completeness = ?, finished_at = ?, \
                 error_code = ?, error_message = ? \
             WHERE id = ? AND status IN ('queued', 'running')",
        )
        .bind(state_name(state))
        .bind(completeness_name(completeness))
        .bind(now)
        .bind(error_code)
        .bind(error_message)
        .bind(run_id.as_str())
        .execute(&self.pool)
        .await?;
        ensure_changed(result.rows_affected(), run_id)
    }

    pub async fn get(&self, run_id: &ScanRunId) -> Result<ScanProgress, ScanRunPersistenceError> {
        let row = sqlx::query(
            "SELECT id, source_instance_id, status, scope, completeness, \
                    committed_observations, committed_batches, cancellation_requested, \
                    error_code, error_message, \
                    (SELECT MAX(done.finished_at) FROM scan_runs AS done \
                     WHERE done.source_instance_id = scan_runs.source_instance_id \
                       AND done.status IN ('completed', 'partial')) AS last_completed_at \
             FROM scan_runs WHERE id = ?",
        )
        .bind(run_id.as_str())
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| ScanRunPersistenceError::NotFound(run_id.clone()))?;
        progress_from_row(&row)
    }

    pub async fn active(&self) -> Result<Vec<ScanProgress>, ScanRunPersistenceError> {
        let rows = sqlx::query(
            "SELECT id, source_instance_id, status, scope, completeness, \
                    committed_observations, committed_batches, cancellation_requested, \
                    error_code, error_message, \
                    (SELECT MAX(done.finished_at) FROM scan_runs AS done \
                     WHERE done.source_instance_id = scan_runs.source_instance_id \
                       AND done.status IN ('completed', 'partial')) AS last_completed_at \
             FROM scan_runs WHERE status IN ('queued', 'running') \
             ORDER BY created_at, id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(progress_from_row).collect()
    }

    pub async fn latest_by_source(&self) -> Result<Vec<ScanProgress>, ScanRunPersistenceError> {
        let rows = sqlx::query(
            "SELECT id, source_instance_id, status, scope, completeness, \
                    committed_observations, committed_batches, cancellation_requested, \
                    error_code, error_message, \
                    (SELECT MAX(done.finished_at) FROM scan_runs AS done \
                     WHERE done.source_instance_id = current.source_instance_id \
                       AND done.status IN ('completed', 'partial')) AS last_completed_at \
             FROM scan_runs AS current \
             WHERE NOT EXISTS ( \
                 SELECT 1 FROM scan_runs AS newer \
                 WHERE newer.source_instance_id = current.source_instance_id \
                   AND (newer.created_at > current.created_at \
                        OR (newer.created_at = current.created_at \
                            AND newer.rowid > current.rowid)) \
             ) \
             ORDER BY source_instance_id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(progress_from_row).collect()
    }

    pub async fn interrupt_stale(&self) -> Result<u64, ScanRunPersistenceError> {
        let now = unix_milliseconds()?;
        let result = sqlx::query(
            "UPDATE scan_runs \
             SET status = 'interrupted', completeness = 'unavailable', finished_at = ?, \
                 error_code = ?, error_message = ? \
             WHERE status IN ('queued', 'running')",
        )
        .bind(now)
        .bind(INTERRUPTED_CODE)
        .bind(INTERRUPTED_MESSAGE)
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }
}

fn progress_from_row(
    row: &sqlx::sqlite::SqliteRow,
) -> Result<ScanProgress, ScanRunPersistenceError> {
    let state_value: String = row.try_get("status")?;
    let completeness_value: String = row.try_get("completeness")?;
    let committed_observations: i64 = row.try_get("committed_observations")?;
    let committed_batches: i64 = row.try_get("committed_batches")?;
    let error_code: Option<String> = row.try_get("error_code")?;
    let error_message: Option<String> = row.try_get("error_message")?;
    let error = match (error_code, error_message) {
        (Some(code), Some(message)) => Some(SafeScanError { code, message }),
        (None, None) => None,
        _ => return Err(ScanRunPersistenceError::CorruptData("scan error")),
    };

    Ok(ScanProgress {
        run_id: ScanRunId::new(row.try_get::<String, _>("id")?),
        source_instance_id: SourceInstanceId::new(row.try_get::<String, _>("source_instance_id")?),
        state: parse_state(&state_value)?,
        scope: row.try_get("scope")?,
        completeness: parse_completeness(&completeness_value)?,
        committed_observations: u64::try_from(committed_observations)
            .map_err(|_| ScanRunPersistenceError::CorruptData("committed observations"))?,
        committed_batches: u64::try_from(committed_batches)
            .map_err(|_| ScanRunPersistenceError::CorruptData("committed batches"))?,
        cancellation_requested: row.try_get("cancellation_requested")?,
        error,
        last_completed_at: row.try_get("last_completed_at")?,
    })
}

fn state_name(state: ScanRunState) -> &'static str {
    match state {
        ScanRunState::Queued => "queued",
        ScanRunState::Running => "running",
        ScanRunState::Completed => "completed",
        ScanRunState::Partial => "partial",
        ScanRunState::Cancelled => "cancelled",
        ScanRunState::Failed => "failed",
        ScanRunState::Interrupted => "interrupted",
    }
}

fn parse_state(value: &str) -> Result<ScanRunState, ScanRunPersistenceError> {
    match value {
        "queued" => Ok(ScanRunState::Queued),
        "running" => Ok(ScanRunState::Running),
        "completed" => Ok(ScanRunState::Completed),
        "partial" => Ok(ScanRunState::Partial),
        "cancelled" => Ok(ScanRunState::Cancelled),
        "failed" => Ok(ScanRunState::Failed),
        "interrupted" => Ok(ScanRunState::Interrupted),
        _ => Err(ScanRunPersistenceError::CorruptData("scan state")),
    }
}

fn completeness_name(completeness: ScopeCompleteness) -> &'static str {
    match completeness {
        ScopeCompleteness::Complete => "complete",
        ScopeCompleteness::Partial => "partial",
        ScopeCompleteness::Unavailable => "unavailable",
        ScopeCompleteness::Cancelled => "cancelled",
    }
}

fn parse_completeness(value: &str) -> Result<ScopeCompleteness, ScanRunPersistenceError> {
    match value {
        "complete" => Ok(ScopeCompleteness::Complete),
        "partial" => Ok(ScopeCompleteness::Partial),
        "unavailable" => Ok(ScopeCompleteness::Unavailable),
        "cancelled" => Ok(ScopeCompleteness::Cancelled),
        _ => Err(ScanRunPersistenceError::CorruptData("scope completeness")),
    }
}

fn ensure_changed(rows_affected: u64, run_id: &ScanRunId) -> Result<(), ScanRunPersistenceError> {
    if rows_affected == 1 {
        Ok(())
    } else {
        Err(ScanRunPersistenceError::InvalidTransition(run_id.clone()))
    }
}

fn unix_milliseconds() -> Result<i64, ScanRunPersistenceError> {
    let value = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    i64::try_from(value).map_err(|_| ScanRunPersistenceError::TimestampOverflow)
}

#[derive(Debug, Error)]
pub enum ScanRunPersistenceError {
    #[error("source instance {0} already has an active scan")]
    ActiveScanExists(SourceInstanceId),
    #[error("scan run {0} was not found")]
    NotFound(ScanRunId),
    #[error("scan run {0} is not in a valid state for this operation")]
    InvalidTransition(ScanRunId),
    #[error("{0:?} is not a terminal scan state")]
    InvalidTerminalState(ScanRunState),
    #[error("stored scan data is invalid in {0}")]
    CorruptData(&'static str),
    #[error("a committed scan count exceeds the supported range")]
    CountOverflow,
    #[error("the system clock is before the Unix epoch: {0}")]
    Clock(#[from] SystemTimeError),
    #[error("the current timestamp cannot be represented as signed milliseconds")]
    TimestampOverflow,
    #[error("the scan database operation failed")]
    Database(#[from] sqlx::Error),
}
