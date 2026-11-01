//! Whole-PC restore to a date (Step 3B). Every save profile on this PC goes back
//! to its newest version taken at or before a time. History on this PC is enough
//! and free (D16); a Cloud plan adds versions through the same batch.
//!
//! Safety first: every profile that will change gets a `pre_restore` snapshot
//! before any save is touched. A failure part-way puts the profiles already
//! restored back from those snapshots (D17), and a finished restore can be undone
//! as a whole. Each profile still goes through the journaled single restore.
use super::{fs, model::*, service::SaveEngine};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

fn db(_: sqlx::Error) -> String {
    "save_database_failed".into()
}
fn worker(_: tokio::task::JoinError) -> String {
    "save_worker_failed".into()
}
/// The code part of an error such as "save_x: originals restored; ...".
fn code(error: &str) -> String {
    error.split(':').next().unwrap_or(error).trim().to_owned()
}
const MAX_TARGETS: usize = 1000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    /// The version differs from the save on this PC now.
    Change,
    /// Same content as now: skipped.
    Same,
    /// No version at or before that time: unchanged.
    NoVersion,
    /// The game is running: close it first.
    Running,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewItem {
    pub profile_id: String,
    pub game_id: String,
    pub game_title: String,
    pub profile_name: String,
    /// When the newest version of this profile was taken.
    pub current_at: Option<i64>,
    /// The save on disk differs from that newest version (unsaved changes, F36).
    pub live_changed: bool,
    pub target_id: Option<String>,
    pub target_at: Option<i64>,
    pub change: Change,
}
#[derive(Clone, Debug)]
pub struct Target {
    pub profile_id: String,
    pub snapshot_id: String,
}
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BatchItem {
    pub profile_id: String,
    pub game_title: String,
    pub profile_name: String,
    pub target_id: String,
    pub target_at: i64,
    pub safety_id: Option<String>,
    pub state: String,
    pub error_code: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub id: String,
    pub created_at: i64,
    pub target_at: i64,
    pub kind: String,
    pub undoes: Option<String>,
    pub state: String,
    pub error_code: Option<String>,
    pub items: Vec<BatchItem>,
    pub can_undo: bool,
}

impl SaveEngine {
    /// What restoring every profile on this PC to `at` would do, from this PC's
    /// own history. Nothing changes.
    pub async fn restore_at_preview(&self, at: i64) -> Result<Vec<PreviewItem>> {
        let mut items = Vec::new();
        for profile in self
            .store
            .profiles()
            .await?
            .into_iter()
            .filter(|p| p.active)
        {
            let target: Option<(String, i64, String)> = sqlx::query_as("SELECT id,created_at,content_hash FROM save_snapshots WHERE profile_id=? AND state='available' AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT 1")
                .bind(&profile.id)
                .bind(at)
                .fetch_optional(&self.store.0)
                .await
                .map_err(db)?;
            let live = self.live_identity(&profile.id).await?;
            let same = match &target {
                Some((_, _, hash)) => live.as_ref() == Some(hash),
                None => false,
            };
            items.push(
                self.preview_item(
                    &profile,
                    target.map(|(id, at, _)| (id, at)),
                    same,
                    live.as_deref(),
                )
                .await?,
            );
        }
        Ok(items)
    }
    /// One preview line; `target` is the version and when it was taken, `live`
    /// the content identity of the save on disk now.
    pub async fn preview_item(
        &self,
        profile: &Profile,
        target: Option<(String, i64)>,
        same: bool,
        live: Option<&str>,
    ) -> Result<PreviewItem> {
        let game_title: String = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(&profile.game_id)
            .fetch_one(&self.store.0)
            .await
            .map_err(db)?;
        let latest = self.store.latest(&profile.id).await?;
        let live_changed = latest.as_ref().map(|s| s.content_hash.as_str()) != live;
        let current_at = latest.map(|s| s.created_at);
        let change = match &target {
            None => Change::NoVersion,
            Some(_) if same => Change::Same,
            Some(_) if self.game_running(&profile.game_id).await => Change::Running,
            Some(_) => Change::Change,
        };
        Ok(PreviewItem {
            profile_id: profile.id.clone(),
            game_id: profile.game_id.clone(),
            game_title,
            profile_name: profile.name.clone(),
            current_at,
            live_changed,
            target_at: target.as_ref().map(|t| t.1),
            target_id: target.map(|t| t.0),
            change,
        })
    }
    /// The content identity of the save on disk now, or `None` when it cannot be
    /// read (a missing folder counts as different from any version).
    pub async fn live_identity(&self, profile: &str) -> Result<Option<String>> {
        Ok(self.live_manifest(profile).await?.map(|m| m.content_hash))
    }
    /// The save on disk now, described like a snapshot (nothing is stored).
    pub async fn live_manifest(&self, profile: &str) -> Result<Option<Manifest>> {
        let roots = self.store.roots(profile).await?;
        let p = self.store.profile(profile).await?;
        let data = self.data.clone();
        let cancel = self.cancel.clone();
        let captured = tokio::task::spawn_blocking(move || fs::capture(&roots, &data, &cancel))
            .await
            .map_err(worker)?;
        let Ok(captured) = captured else {
            return Ok(None);
        };
        Ok(Some(Manifest {
            version: 1,
            id: id(),
            game_id: p.game_id,
            profile_id: p.id,
            created_at: 0,
            reason: "external".into(),
            parent_id: None,
            content_hash: Manifest::content_identity(&captured.entries)?,
            files: captured.entries.clone(),
        }))
    }
    async fn game_running(&self, game: &str) -> bool {
        match &self.runtime {
            Some((launches, _)) => launches.saves_idle(game).await.is_err(),
            None => false,
        }
    }
    /// Restores every profile of this PC to its newest local version at or
    /// before `at` (free, D16).
    pub async fn restore_at(&self, at: i64, confirmed: bool) -> Result<Batch> {
        if !confirmed {
            return Err("save_restore_confirmation_required".into());
        }
        let targets = self
            .restore_at_preview(at)
            .await?
            .into_iter()
            .filter(|i| matches!(i.change, Change::Change | Change::Running))
            .filter_map(|i| {
                Some(Target {
                    profile_id: i.profile_id,
                    snapshot_id: i.target_id?,
                })
            })
            .collect();
        self.restore_batch(at, targets, None).await
    }
    /// Puts every profile a finished restore changed back to its safety snapshot.
    pub async fn undo_restore_batch(&self, batch: &str, confirmed: bool) -> Result<Batch> {
        if !confirmed {
            return Err("save_restore_confirmation_required".into());
        }
        let original = self.restore_batch_view(batch).await?;
        if !original.can_undo {
            return Err("save_restore_undo_unavailable".into());
        }
        let targets = original
            .items
            .iter()
            .filter(|i| i.state == "restored")
            .filter_map(|i| {
                Some(Target {
                    profile_id: i.profile_id.clone(),
                    snapshot_id: i.safety_id.clone()?,
                })
            })
            .collect();
        self.restore_batch(original.target_at, targets, Some(batch))
            .await
    }
    /// The batch engine. Every target must be a verified local snapshot of its
    /// profile; a Cloud version is imported into local history first.
    pub async fn restore_batch(
        &self,
        at: i64,
        targets: Vec<Target>,
        undoes: Option<&str>,
    ) -> Result<Batch> {
        let profiles: BTreeSet<&String> = targets.iter().map(|t| &t.profile_id).collect();
        if targets.is_empty() {
            return Err("save_restore_nothing_to_change".into());
        }
        if targets.len() > MAX_TARGETS || profiles.len() != targets.len() {
            return Err("save_restore_batch_invalid".into());
        }
        let _admission = self.admission().await?;
        self.mark_interrupted().await?;
        let titles: BTreeMap<String, String> =
            sqlx::query_as::<_, (String, String)>("SELECT id,title FROM games")
                .fetch_all(&self.store.0)
                .await
                .map_err(db)?
                .into_iter()
                .collect();
        let mut rows = Vec::new();
        for t in &targets {
            let snapshot = self.store.snapshot(&t.snapshot_id).await?;
            if snapshot.profile_id != t.profile_id || snapshot.state != "available" {
                return Err("save_restore_batch_invalid".into());
            }
            self.checked_roots(&t.profile_id).await?;
            rows.push((self.store.profile(&t.profile_id).await?, snapshot));
        }
        let games: BTreeSet<String> = rows.iter().map(|(p, _)| p.game_id.clone()).collect();
        let _runtime = self.batch_guard(&games).await?;
        // Every version is verified, and unchanged saves are left out, before
        // anything is written.
        let mut changing = Vec::new();
        for (profile, snapshot) in rows {
            let m = self.manifest(&snapshot.id).await?;
            let base = self.base.clone();
            let cancel = self.cancel.clone();
            tokio::task::spawn_blocking(move || fs::verify(&base, &m, &cancel))
                .await
                .map_err(worker)??;
            if self.live_identity(&profile.id).await? != Some(snapshot.content_hash.clone()) {
                changing.push((profile, snapshot));
            }
        }
        if changing.is_empty() {
            return Err("save_restore_nothing_to_change".into());
        }
        let title = |p: &Profile| titles.get(&p.game_id).cloned().unwrap_or_default();
        changing.sort_by(|(a, _), (b, _)| {
            (title(a).to_lowercase(), &a.name, &a.id).cmp(&(
                title(b).to_lowercase(),
                &b.name,
                &b.id,
            ))
        });
        let batch = id();
        let mut tx = self.store.0.begin().await.map_err(db)?;
        sqlx::query("INSERT INTO save_restore_batches(id,created_at,target_at,kind,undoes,state) VALUES(?,?,?,?,?,'preparing')")
            .bind(&batch)
            .bind(crate::extensions::service::now())
            .bind(at)
            .bind(if undoes.is_some() { "undo" } else { "restore" })
            .bind(undoes)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        for (position, (profile, snapshot)) in changing.iter().enumerate() {
            sqlx::query("INSERT INTO save_restore_batch_items(batch_id,position,profile_id,target_id) VALUES(?,?,?,?)")
                .bind(&batch)
                .bind(position as i64)
                .bind(&profile.id)
                .bind(&snapshot.id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        tx.commit().await.map_err(db)?;

        // Safety snapshots of every profile first. If one fails, nothing changed.
        let mut safeties = Vec::new();
        for (profile, _) in &changing {
            let safety = self
                .backup_inner(&profile.id, "pre_restore", true)
                .await
                .and_then(|r| r.snapshot_id.ok_or("save_safety_snapshot_missing".into()));
            match safety {
                Ok(safety) => {
                    self.item(&batch, &profile.id, None, Some(&safety), None)
                        .await?;
                    safeties.push(safety);
                }
                Err(e) => {
                    self.batch_state(&batch, "failed", Some(&code(&e))).await?;
                    return Err("save_restore_batch_safety_failed".into());
                }
            }
        }
        self.batch_state(&batch, "applying", None).await?;
        for (i, (profile, snapshot)) in changing.iter().enumerate() {
            match self
                .restore_inner(&snapshot.id, None, Some(safeties[i].clone()))
                .await
            {
                Ok(job) => {
                    self.item(&batch, &profile.id, Some("restored"), None, Some(&job))
                        .await?
                }
                Err(e) => {
                    let failure = code(&e);
                    sqlx::query("UPDATE save_restore_batch_items SET state='failed',error_code=? WHERE batch_id=? AND profile_id=?")
                        .bind(&failure)
                        .bind(&batch)
                        .bind(&profile.id)
                        .execute(&self.store.0)
                        .await
                        .map_err(db)?;
                    // D17: the profiles already restored go back to their safety
                    // snapshots, so this PC is never left half-restored.
                    let mut clean = true;
                    for j in (0..i).rev() {
                        let (done, _) = &changing[j];
                        match self.restore_inner(&safeties[j], None, None).await {
                            Ok(_) => {
                                self.item(&batch, &done.id, Some("rolled_back"), None, None)
                                    .await?
                            }
                            Err(e) => {
                                clean = false;
                                sqlx::query("UPDATE save_restore_batch_items SET error_code=? WHERE batch_id=? AND profile_id=?")
                                    .bind(code(&e))
                                    .bind(&batch)
                                    .bind(&done.id)
                                    .execute(&self.store.0)
                                    .await
                                    .map_err(db)?;
                            }
                        }
                    }
                    self.batch_state(
                        &batch,
                        if clean { "rolled_back" } else { "interrupted" },
                        Some(&failure),
                    )
                    .await?;
                    return self.restore_batch_view(&batch).await;
                }
            }
        }
        self.batch_state(&batch, "completed", None).await?;
        if let Some(undone) = undoes {
            self.batch_state(undone, "undone", None).await?;
        }
        self.restore_batch_view(&batch).await
    }
    /// The latest whole-PC restores, newest first.
    pub async fn restore_batches(&self) -> Result<Vec<Batch>> {
        if let Ok(_idle) = self.gate.try_lock() {
            self.mark_interrupted().await?;
        }
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM save_restore_batches ORDER BY created_at DESC,id DESC LIMIT 10",
        )
        .fetch_all(&self.store.0)
        .await
        .map_err(db)?;
        let mut batches = Vec::new();
        for id in ids {
            batches.push(self.restore_batch_view(&id).await?);
        }
        Ok(batches)
    }
    pub async fn restore_batch_view(&self, batch: &str) -> Result<Batch> {
        let (id, created_at, target_at, kind, undoes, state, error_code): (
            String,
            i64,
            i64,
            String,
            Option<String>,
            String,
            Option<String>,
        ) = sqlx::query_as("SELECT id,created_at,target_at,kind,undoes,state,error_code FROM save_restore_batches WHERE id=?")
            .bind(batch)
            .fetch_optional(&self.store.0)
            .await
            .map_err(db)?
            .ok_or("save_restore_batch_missing")?;
        let items: Vec<BatchItem> = sqlx::query_as("SELECT i.profile_id,g.title AS game_title,p.name AS profile_name,i.target_id,s.created_at AS target_at,i.safety_id,i.state,i.error_code FROM save_restore_batch_items i JOIN save_profiles p ON p.id=i.profile_id JOIN games g ON g.id=p.game_id JOIN save_snapshots s ON s.id=i.target_id WHERE i.batch_id=? ORDER BY i.position")
            .bind(batch)
            .fetch_all(&self.store.0)
            .await
            .map_err(db)?;
        let restored: Vec<&BatchItem> = items.iter().filter(|i| i.state == "restored").collect();
        let mut can_undo = kind == "restore"
            && matches!(state.as_str(), "completed" | "interrupted")
            && !restored.is_empty();
        for item in restored {
            let available: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM save_snapshots WHERE id=? AND state='available')",
            )
            .bind(&item.safety_id)
            .fetch_one(&self.store.0)
            .await
            .map_err(db)?;
            can_undo &= available;
        }
        Ok(Batch {
            id,
            created_at,
            target_at,
            kind,
            undoes,
            state,
            error_code,
            items,
            can_undo,
        })
    }
    /// A batch left preparing or applying (the app stopped mid-way) is shown as
    /// interrupted; its finished profiles can still be undone.
    async fn mark_interrupted(&self) -> Result<()> {
        sqlx::query("UPDATE save_restore_batches SET state='interrupted',error_code='save_restore_batch_interrupted' WHERE state IN('preparing','applying')")
            .execute(&self.store.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    async fn batch_state(&self, batch: &str, state: &str, error: Option<&str>) -> Result<()> {
        sqlx::query("UPDATE save_restore_batches SET state=?,error_code=? WHERE id=?")
            .bind(state)
            .bind(error)
            .bind(batch)
            .execute(&self.store.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    async fn item(
        &self,
        batch: &str,
        profile: &str,
        state: Option<&str>,
        safety: Option<&str>,
        job: Option<&str>,
    ) -> Result<()> {
        sqlx::query("UPDATE save_restore_batch_items SET state=coalesce(?,state),safety_id=coalesce(?,safety_id),job_id=coalesce(?,job_id) WHERE batch_id=? AND profile_id=?")
            .bind(state)
            .bind(safety)
            .bind(job)
            .bind(batch)
            .bind(profile)
            .execute(&self.store.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    /// One launch admission for the whole batch, with every game checked idle.
    async fn batch_guard(
        &self,
        games: &BTreeSet<String>,
    ) -> Result<(
        Option<tokio::sync::OwnedSemaphorePermit>,
        Option<tokio::sync::MutexGuard<'_, ()>>,
    )> {
        let Some((launches, scans)) = &self.runtime else {
            return Ok((None, None));
        };
        let permit = launches.maintenance_guard().await?;
        for game in games {
            launches.saves_idle(game).await?;
        }
        let scan = scans
            .mutation_guard()
            .await
            .map_err(|_| "save_library_restore_pending")?;
        Ok((Some(permit), Some(scan)))
    }
}
