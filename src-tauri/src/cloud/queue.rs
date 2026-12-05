use super::{
    crypto::Key,
    model::*,
    service::{db, now, CloudService},
    sync::{decide, Decision},
    transfer,
    transport::Result,
};
use crate::saves::model::id;
use reqwest::Method;
use serde_json::Value;
use std::sync::atomic::Ordering;

impl CloudService {
    pub async fn enqueue(
        &self,
        profile: &str,
        action: &str,
        confirmed: bool,
        review_local: Option<String>,
        review_remote: Option<String>,
    ) -> Result<()> {
        if !matches!(action, "sync" | "keep_local" | "use_cloud" | "keep_both") {
            return Err("cloud_invalid_action".into());
        }
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let account = self.account().await?.ok_or("cloud_not_connected")?;
        if !account.recovery_confirmed {
            return Err("cloud_recovery_confirmation_required".into());
        }
        let binding = self.binding(profile).await?;
        let latest = self.observed_latest(profile).await?;
        if action != "sync"
            && (!confirmed
                || review_local != latest.as_ref().map(|s| s.id.clone())
                || review_remote != binding.remote_head)
        {
            return Err("cloud_conflict_review_required".into());
        }
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM cloud_jobs WHERE profile_id!=?")
            .bind(profile)
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
        if count >= 16 {
            return Err("cloud_queue_full".into());
        }
        // An explicit retry reuses the same ciphertext/identity. Changing a
        // reviewed decision requires cancelling the old job first.
        let changed = sqlx::query("INSERT INTO cloud_jobs(profile_id,id,action,review_local_id,review_remote_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(profile_id) DO UPDATE SET state='queued',attempts=0,next_attempt=0,error_code=NULL WHERE cloud_jobs.action=excluded.action AND cloud_jobs.review_local_id IS excluded.review_local_id AND cloud_jobs.review_remote_id IS excluded.review_remote_id").bind(profile).bind(id()).bind(action).bind(review_local).bind(review_remote).bind(now()).bind(now()).execute(&self.pool).await.map_err(db)?;
        if changed.rows_affected() != 1 {
            return Err("cloud_stale_transfer_review_required".into());
        }
        sqlx::query("UPDATE cloud_bindings SET state='queued',error_code=NULL WHERE profile_id=?")
            .bind(profile)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        self.cancel.store(false, Ordering::Release);
        Ok(())
    }
    /// Called after local backup publication. This only inserts bounded queue
    /// rows; no network operation can change the local backup result.
    pub async fn queue_game(&self, game: &str) -> Result<()> {
        if !self.edition.cloud_enabled() {
            return Ok(());
        }
        if self.account().await?.is_none_or(|a| !a.recovery_confirmed) {
            return Ok(());
        }
        let profiles:Vec<String>=sqlx::query_scalar("SELECT b.profile_id FROM cloud_bindings b JOIN save_profiles p ON p.id=b.profile_id WHERE p.game_id=? AND p.active=1 AND b.enabled=1 LIMIT 16").bind(game).fetch_all(&self.pool).await.map_err(db)?;
        for profile in profiles {
            let exists: i64 =
                sqlx::query_scalar("SELECT count(*) FROM cloud_jobs WHERE profile_id=?")
                    .bind(&profile)
                    .fetch_one(&self.pool)
                    .await
                    .map_err(db)?;
            if exists == 0 {
                let _ = self.enqueue(&profile, "sync", false, None, None).await;
            }
        }
        Ok(())
    }
    pub async fn discard_job(&self, profile: &str, confirmed: bool) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        let job: Option<String> =
            sqlx::query_scalar("SELECT id FROM cloud_jobs WHERE profile_id=?")
                .bind(profile)
                .fetch_optional(&self.pool)
                .await
                .map_err(db)?;
        if let Some(job) = job {
            let path = transfer::stage(&self.data, &job)?;
            transfer::cleanup(&path)?;
            sqlx::query("DELETE FROM cloud_jobs WHERE profile_id=?")
                .bind(profile)
                .execute(&self.pool)
                .await
                .map_err(db)?;
            sqlx::query(
                "UPDATE cloud_bindings SET state='paused',error_code=NULL WHERE profile_id=?",
            )
            .bind(profile)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        }
        Ok(())
    }
    /// Exactly one worker owns the gate. Bounded failures persist across restart;
    /// authentication failures pause until explicit user reauthentication/retry.
    pub async fn run_one(&self) -> Result<bool> {
        if !self.edition.cloud_enabled() {
            return Ok(false);
        }
        let Ok(_guard) = self.gate.clone().try_lock_owned() else {
            return Ok(false);
        };
        if self.cancel.load(Ordering::Acquire) {
            return Ok(false);
        }
        let job:Option<Job>=sqlx::query_as("SELECT profile_id,id,action,review_local_id,review_remote_id,attempts,transfer_json FROM cloud_jobs WHERE state='queued' AND next_attempt<=? ORDER BY created_at,id LIMIT 1").bind(now()).fetch_optional(&self.pool).await.map_err(db)?;
        let Some(job) = job else { return Ok(false) };
        sqlx::query("UPDATE cloud_jobs SET state='running',updated_at=? WHERE id=?")
            .bind(now())
            .bind(&job.id)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        let outcome = self.process(&job).await;
        if let Err(error) = outcome {
            let retry = retryable(&error) && job.attempts < 4;
            let state = if retry { "queued" } else { "paused" };
            sqlx::query("UPDATE cloud_jobs SET state=?,attempts=min(attempts+1,5),next_attempt=?,error_code=?,updated_at=? WHERE id=?").bind(state).bind(now()+5_000*(1_i64<<job.attempts.min(4))).bind(&error).bind(now()).bind(&job.id).execute(&self.pool).await.map_err(db)?;
            let display = match error.as_str() {
                "cloud_conflict" => "conflict",
                "cloud_offline_or_timeout" => "offline",
                "cloud_entitlement_inactive" | "cloud_quota_or_entitlement" => {
                    "entitlement_inactive"
                }
                "cloud_cancelled" | "save_cancelled" => "paused",
                _ => "failed",
            };
            sqlx::query("UPDATE cloud_bindings SET state=?,error_code=? WHERE profile_id=?")
                .bind(display)
                .bind(&error)
                .bind(&job.profile_id)
                .execute(&self.pool)
                .await
                .map_err(db)?;
        }
        Ok(true)
    }
    pub async fn recover_jobs(&self) -> Result<()> {
        // No network during startup. Resumption fetches fresh remote state.
        sqlx::query("UPDATE cloud_jobs SET state='queued' WHERE state='running'")
            .execute(&self.pool)
            .await
            .map_err(db)?;
        Ok(())
    }
    async fn finish(
        &self,
        job: &Job,
        local: Option<&str>,
        remote: Option<&str>,
        state: &str,
    ) -> Result<()> {
        let mut tx = self.pool.begin().await.map_err(db)?;
        if state == "download_available" {
            // Importing an archive does not acknowledge changing the live saves.
            sqlx::query("UPDATE cloud_bindings SET remote_head=?,state='download_available',error_code=NULL WHERE profile_id=?").bind(remote).bind(&job.profile_id).execute(&mut *tx).await.map_err(db)?;
        } else {
            sqlx::query("UPDATE cloud_bindings SET baseline_local_id=?,baseline_remote_id=?,remote_head=?,last_sync=?,state=?,error_code=NULL WHERE profile_id=?").bind(local).bind(remote).bind(remote).bind(now()).bind(state).bind(&job.profile_id).execute(&mut *tx).await.map_err(db)?;
        }
        sqlx::query("DELETE FROM cloud_jobs WHERE id=?")
            .bind(&job.id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        let path = transfer::stage(&self.data, &job.id)?;
        if transfer::cleanup(&path).is_err() {
            tracing::warn!(
                event = "cloud_cache_cleanup_pending",
                "Cloud staging cleanup needs attention"
            );
        }
        Ok(())
    }
    async fn process(&self, job: &Job) -> Result<()> {
        let binding = self.binding(&job.profile_id).await?;
        let (account, credentials, _) = self.connection().await?;
        let remote = super::transport::Remote::new(&account.endpoint, self.cancel.clone())?;
        if self
            .data
            .join("pending-restore.json")
            .try_exists()
            .map_err(|_| "cloud_storage_unavailable")?
        {
            return Err("save_library_restore_pending".into());
        }
        if !account.recovery_confirmed {
            return Err("cloud_recovery_confirmation_required".into());
        }
        let key = Key::decode(credentials.key.as_deref().ok_or("cloud_key_locked")?)?;
        let status: RemoteAccount = remote
            .json(
                Method::GET,
                "/v1/account",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await?;
        let active = status.access_state == "active";
        let history: History = remote
            .json(
                Method::GET,
                &format!("/v1/profiles/{}/history", binding.remote_profile_id),
                Some(&credentials.token),
                None::<&Value>,
            )
            .await?;
        sqlx::query("UPDATE cloud_bindings SET remote_head=? WHERE profile_id=?")
            .bind(&history.head)
            .bind(&job.profile_id)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        let latest = self.observed_latest(&job.profile_id).await?;
        let local = latest.as_ref().map(|s| s.id.as_str());
        if job.action != "sync"
            && (job.review_local_id.as_deref() != local || job.review_remote_id != history.head)
        {
            return Err("cloud_conflict_review_required".into());
        }
        if let Some(plan) = &job.transfer_json {
            let plan: UploadPlan =
                serde_json::from_str(plan).map_err(|_| "cloud_invalid_transfer")?;
            if history.head.as_deref() == Some(&plan.snapshot_id)
                && history
                    .head_snapshot
                    .as_ref()
                    .is_some_and(|s| s.content_id == plan.content_id)
            {
                return self
                    .finish(job, Some(&plan.local_id), history.head.as_deref(), "synced")
                    .await;
            }
        }
        let identity = match local {
            Some(local) => Some(self.local_identity(&binding, local, &key).await?),
            None => None,
        };
        let identical = identity.as_ref().is_some_and(|id| {
            history
                .head_snapshot
                .as_ref()
                .is_some_and(|s| &s.content_id == id)
        });
        let decision = decide(
            local,
            history.head.as_deref(),
            binding.baseline_local_id.as_deref(),
            binding.baseline_remote_id.as_deref(),
            identical,
        );
        if decision == Decision::DeletedRemotely {
            sqlx::query("UPDATE cloud_bindings SET state='deleted_remotely' WHERE profile_id=?")
                .bind(&job.profile_id)
                .execute(&self.pool)
                .await
                .map_err(db)?;
            sqlx::query("DELETE FROM cloud_jobs WHERE id=?")
                .bind(&job.id)
                .execute(&self.pool)
                .await
                .map_err(db)?;
            return Ok(());
        }
        if decision == Decision::Unchanged && job.action == "sync" {
            return self
                .finish(job, local, history.head.as_deref(), "synced")
                .await;
        }
        if decision == Decision::Conflict && job.action == "sync" {
            return Err("cloud_conflict".into());
        }
        let upload = matches!(job.action.as_str(), "keep_local" | "keep_both")
            || (job.action == "sync" && decision == Decision::Upload);
        if upload {
            if !active {
                return Err("cloud_entitlement_inactive".into());
            }
            let snapshot = local.ok_or("cloud_no_local_snapshot")?;
            sqlx::query("UPDATE cloud_bindings SET state='uploading' WHERE profile_id=?")
                .bind(&job.profile_id)
                .execute(&self.pool)
                .await
                .map_err(db)?;
            let plan = self
                .prepare_upload(&account, &binding, job, snapshot, history.head.clone(), key)
                .await?;
            self.upload(&account, &credentials, &remote, &binding, job, &plan)
                .await?;
            let head = if plan.advance {
                Some(plan.snapshot_id.as_str())
            } else {
                history.head.as_deref()
            };
            self.finish(job, Some(snapshot), head, "synced").await
        } else {
            // Download-only in grace must be explicitly requested, not automatic sync.
            if !active && job.action != "use_cloud" {
                return Err("cloud_entitlement_inactive".into());
            }
            let snapshot = history
                .head_snapshot
                .as_ref()
                .filter(|s| s.state == "ready")
                .ok_or("cloud_remote_unavailable")?;
            let imported = self
                .download(
                    snapshot,
                    &binding,
                    job,
                    &account,
                    &credentials,
                    &remote,
                    &key,
                )
                .await?;
            let fresh: History = remote
                .json(
                    Method::GET,
                    &format!("/v1/profiles/{}/history", binding.remote_profile_id),
                    Some(&credentials.token),
                    None::<&Value>,
                )
                .await?;
            if fresh.head != history.head {
                return Err("cloud_conflict_review_required".into());
            }
            if job.action == "use_cloud" {
                if self
                    .observed_latest(&job.profile_id)
                    .await?
                    .as_ref()
                    .map(|s| s.id.as_str())
                    != local
                {
                    return Err("cloud_conflict_review_required".into());
                }
                self.saves.restore(imported.clone(), true).await?;
                // Observe the restored bytes through the existing save engine;
                // its pre-restore safety snapshot must not become the sync head.
                self.saves
                    .backup(job.profile_id.clone(), "external")
                    .await?;
                let observed = self.observed_latest(&job.profile_id).await?;
                return self
                    .finish(
                        job,
                        observed.as_ref().map(|s| s.id.as_str()),
                        history.head.as_deref(),
                        "synced",
                    )
                    .await;
            }
            self.finish(
                job,
                Some(&imported),
                history.head.as_deref(),
                if job.action == "use_cloud" {
                    "synced"
                } else {
                    "download_available"
                },
            )
            .await
        }
    }
}

/// Transient failures retry with backoff; anything else pauses the job until the
/// user retries or reauthenticates.
fn retryable(error: &str) -> bool {
    matches!(
        error,
        "cloud_offline_or_timeout"
            | "cloud_service_unavailable"
            | "identity_unavailable"
            | "save_operation_busy"
    )
}

#[cfg(test)]
mod tests {
    use super::retryable;

    #[test]
    fn identity_unavailable_retries_while_identity_rejections_pause() {
        for transient in [
            "cloud_offline_or_timeout",
            "cloud_service_unavailable",
            "identity_unavailable",
            "save_operation_busy",
        ] {
            assert!(retryable(transient), "{transient} should retry");
        }
        for permanent in [
            "identity_environment_mismatch",
            "identity_invalid",
            "identity_email_unverified",
            "identity_session_revoked",
            "cloud_authentication_required",
            "cloud_conflict",
            "cloud_device_limit",
            "cloud_quota_or_entitlement",
        ] {
            assert!(!retryable(permanent), "{permanent} should pause");
        }
    }
}
