use super::model::*;
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone)]
pub struct Store(pub SqlitePool);
fn db(_: sqlx::Error) -> String {
    "save_database_failed".into()
}
impl Store {
    pub async fn profiles(&self) -> Result<Vec<Profile>> {
        sqlx::query_as("SELECT * FROM save_profiles ORDER BY game_id,name,id")
            .fetch_all(&self.0)
            .await
            .map_err(db)
    }
    pub async fn all_roots(&self) -> Result<Vec<Root>> {
        sqlx::query_as("SELECT * FROM save_roots ORDER BY id")
            .fetch_all(&self.0)
            .await
            .map_err(db)
    }
    pub async fn roots(&self, profile: &str) -> Result<Vec<Root>> {
        sqlx::query_as("SELECT * FROM save_roots WHERE profile_id=? ORDER BY id")
            .bind(profile)
            .fetch_all(&self.0)
            .await
            .map_err(db)
    }
    pub async fn profile(&self, id: &str) -> Result<Profile> {
        sqlx::query_as("SELECT * FROM save_profiles WHERE id=?")
            .bind(id)
            .fetch_optional(&self.0)
            .await
            .map_err(db)?
            .ok_or("save_profile_missing".into())
    }
    pub async fn history(&self, profile: &str) -> Result<Vec<Snapshot>> {
        sqlx::query_as("SELECT * FROM save_snapshots WHERE profile_id=? ORDER BY created_at DESC,id DESC LIMIT 2000").bind(profile).fetch_all(&self.0).await.map_err(db)
    }
    pub async fn headers(&self, profile: &str) -> Result<Vec<SnapshotHeader>> {
        sqlx::query_as("SELECT id,profile_id,created_at,reason,parent_id,content_hash,total_bytes,changed_files,pinned,state FROM save_snapshots WHERE profile_id=? ORDER BY created_at DESC,id DESC LIMIT 2000").bind(profile).fetch_all(&self.0).await.map_err(db)
    }
    pub async fn latest(&self, profile: &str) -> Result<Option<Snapshot>> {
        sqlx::query_as("SELECT * FROM save_snapshots WHERE profile_id=? AND state!='pruned' ORDER BY created_at DESC,id DESC LIMIT 1").bind(profile).fetch_optional(&self.0).await.map_err(db)
    }
    pub async fn snapshot(&self, id: &str) -> Result<Snapshot> {
        sqlx::query_as("SELECT * FROM save_snapshots WHERE id=?")
            .bind(id)
            .fetch_one(&self.0)
            .await
            .map_err(db)
    }
    pub async fn settings(&self) -> Result<Settings> {
        sqlx::query_as("SELECT auto_backup,keep_latest,daily_days,cap_bytes,game_cap_bytes FROM save_settings WHERE singleton=1").fetch_one(&self.0).await.map_err(db)
    }
    pub async fn configure(&self, s: &Settings) -> Result<()> {
        s.validate()?;
        sqlx::query("UPDATE save_settings SET auto_backup=?,keep_latest=?,daily_days=?,cap_bytes=?,game_cap_bytes=? WHERE singleton=1").bind(s.auto_backup).bind(s.keep_latest).bind(s.daily_days).bind(s.cap_bytes).bind(s.game_cap_bytes).execute(&self.0).await.map_err(db)?;
        Ok(())
    }
    /// Remembers that a profile's backup was skipped because its save is bigger than the limit per game.
    pub async fn record_size_skip(&self, profile: &str, size: u64, limit: u64) -> Result<()> {
        let size = i64::try_from(size).unwrap_or(i64::MAX);
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        sqlx::query("INSERT INTO save_size_skips(profile_id,size_bytes,limit_bytes,skipped_at) VALUES(?,?,?,?) ON CONFLICT(profile_id) DO UPDATE SET size_bytes=excluded.size_bytes,limit_bytes=excluded.limit_bytes,skipped_at=excluded.skipped_at")
            .bind(profile)
            .bind(size)
            .bind(limit)
            .bind(crate::extensions::service::now())
            .execute(&self.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    /// A backup went through (or nothing changed): the skip note goes.
    pub async fn clear_size_skip(&self, profile: &str) -> Result<()> {
        sqlx::query("DELETE FROM save_size_skips WHERE profile_id=?")
            .bind(profile)
            .execute(&self.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    pub async fn size_skips(&self) -> Result<Vec<SizeSkip>> {
        sqlx::query_as("SELECT profile_id,size_bytes,limit_bytes,skipped_at FROM save_size_skips ORDER BY profile_id")
            .fetch_all(&self.0)
            .await
            .map_err(db)
    }
    pub async fn add(&self, p: &Profile, roots: &[Root]) -> Result<()> {
        let mut tx = self.0.begin().await.map_err(db)?;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM save_profiles")
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?;
        if count >= 256 {
            return Err("save_profile_limit".into());
        }
        if let Some(source) = &p.game_source_id {
            let game: Option<String> =
                sqlx::query_scalar("SELECT game_id FROM game_sources WHERE id=?")
                    .bind(source)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(db)?;
            if game.as_deref() != Some(&p.game_id) {
                return Err("save_source_mismatch".into());
            }
        }
        insert_profile(&mut tx, p, false).await.map_err(db)?;
        for r in roots {
            insert_root(&mut tx, r).await.map_err(db)?;
        }
        tx.commit().await.map_err(db)
    }
    pub async fn publish(&self, manifest: &Manifest, changed: usize) -> Result<()> {
        manifest.validate()?;
        let mut tx = self.0.begin().await.map_err(db)?;
        let game: String =
            sqlx::query_scalar("SELECT game_id FROM save_profiles WHERE id=? AND active=1")
                .bind(&manifest.profile_id)
                .fetch_one(&mut *tx)
                .await
                .map_err(db)?;
        if game != manifest.game_id {
            return Err("save_profile_changed".into());
        }
        let snapshot = Snapshot {
            id: manifest.id.clone(),
            profile_id: manifest.profile_id.clone(),
            created_at: manifest.created_at,
            reason: manifest.reason.clone(),
            parent_id: manifest.parent_id.clone(),
            content_hash: manifest.content_hash.clone(),
            manifest_json: json(manifest)?,
            total_bytes: manifest.files.iter().map(|f| f.size as i64).sum(),
            changed_files: changed as i64,
            pinned: false,
            state: "available".into(),
        };
        insert_snapshot(&mut tx, &snapshot, false)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn jobs(&self) -> Result<Vec<RestoreJob>> {
        // Outstanding recovery must never disappear behind historical completed jobs.
        sqlx::query_as("SELECT * FROM save_restore_jobs ORDER BY (state IN ('prepared','applying','needs_recovery') OR error_code IS NOT NULL) DESC,created_at DESC,id LIMIT 2000")
            .fetch_all(&self.0)
            .await
            .map_err(db)
    }
    pub async fn find_job(&self, id: &str) -> Result<RestoreJob> {
        sqlx::query_as("SELECT * FROM save_restore_jobs WHERE id=?")
            .bind(id)
            .fetch_optional(&self.0)
            .await
            .map_err(db)?
            .ok_or("save_job_missing".into())
    }
    pub async fn referenced(&self, id: &str) -> Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM save_restore_jobs WHERE snapshot_id=? OR safety_id=?)",
        )
        .bind(id)
        .bind(id)
        .fetch_one(&self.0)
        .await
        .map_err(db)
    }
    pub async fn pending(&self, profile: &str) -> Result<bool> {
        Ok(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM save_restore_jobs WHERE profile_id=? AND state IN ('prepared','applying','needs_recovery')").bind(profile).fetch_one(&self.0).await.map_err(db)?>0)
    }
    pub async fn job(&self, j: &RestoreJob) -> Result<()> {
        let mut tx = self.0.begin().await.map_err(db)?;
        insert_job(&mut tx, j).await.map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn job_state(&self, id: &str, state: &str, error: Option<&str>) -> Result<()> {
        sqlx::query("UPDATE save_restore_jobs SET state=?,error_code=? WHERE id=?")
            .bind(state)
            .bind(error)
            .bind(id)
            .execute(&self.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    pub async fn mark(&self, id: &str, state: &str) -> Result<()> {
        sqlx::query("UPDATE save_snapshots SET state=? WHERE id=?")
            .bind(state)
            .bind(id)
            .execute(&self.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    pub async fn usage(&self) -> Result<i64> {
        sqlx::query_scalar(
            "SELECT COALESCE(SUM(total_bytes),0) FROM save_snapshots WHERE state!='pruned'",
        )
        .fetch_one(&self.0)
        .await
        .map_err(db)
    }
}

async fn insert_profile(
    tx: &mut Transaction<'_, Sqlite>,
    p: &Profile,
    restore: bool,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO save_profiles VALUES(?,?,?,?,?,?,?)")
        .bind(&p.id)
        .bind(&p.game_id)
        .bind(&p.game_source_id)
        .bind(&p.name)
        .bind(p.active && !restore)
        .bind(p.auto_backup)
        .bind(p.created_at)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
async fn insert_root(
    tx: &mut Transaction<'_, Sqlite>,
    r: &Root,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO save_roots VALUES(?,?,?,?,?,?,?,?)")
        .bind(&r.id)
        .bind(&r.profile_id)
        .bind(&r.path)
        .bind(&r.kind)
        .bind(&r.identity)
        .bind(&r.origin)
        .bind(&r.confidence)
        .bind(&r.filters_json)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
async fn insert_snapshot(
    tx: &mut Transaction<'_, Sqlite>,
    s: &Snapshot,
    restore: bool,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO save_snapshots VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&s.id)
        .bind(&s.profile_id)
        .bind(s.created_at)
        .bind(&s.reason)
        .bind(&s.parent_id)
        .bind(&s.content_hash)
        .bind(&s.manifest_json)
        .bind(s.total_bytes)
        .bind(s.changed_files)
        .bind(s.pinned)
        .bind(if restore && s.state != "pruned" {
            "missing"
        } else {
            &s.state
        })
        .execute(&mut **tx)
        .await?;
    let m: Manifest = serde_json::from_str(&s.manifest_json)
        .map_err(|_| sqlx::Error::Protocol("invalid_save_manifest".into()))?;
    for f in m.files {
        sqlx::query("INSERT INTO save_snapshot_files VALUES(?,?,?,?,?)")
            .bind(&s.id)
            .bind(f.root_id)
            .bind(f.path)
            .bind(f.hash)
            .bind(f.size as i64)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
async fn insert_job(
    tx: &mut Transaction<'_, Sqlite>,
    j: &RestoreJob,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO save_restore_jobs VALUES(?,?,?,?,?,?,?,?)")
        .bind(&j.id)
        .bind(&j.profile_id)
        .bind(&j.snapshot_id)
        .bind(&j.safety_id)
        .bind(j.created_at)
        .bind(&j.state)
        .bind(&j.journal_json)
        .bind(&j.error_code)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
/// A backup skipped because the save is bigger than the size limit per game.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SizeSkip {
    pub profile_id: String,
    pub size_bytes: i64,
    pub limit_bytes: i64,
    pub skipped_at: i64,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Export {
    pub profiles: Vec<Profile>,
    pub roots: Vec<Root>,
    pub snapshots: Vec<Snapshot>,
    pub jobs: Vec<RestoreJob>,
    pub settings: Settings,
}
impl Export {
    pub async fn export(
        tx: &mut Transaction<'_, Sqlite>,
    ) -> std::result::Result<Self, sqlx::Error> {
        Ok(Self{
        profiles:sqlx::query_as("SELECT * FROM save_profiles ORDER BY id").fetch_all(&mut **tx).await?,
        roots:sqlx::query_as("SELECT * FROM save_roots ORDER BY id").fetch_all(&mut **tx).await?,
        snapshots:sqlx::query_as("SELECT * FROM save_snapshots ORDER BY id").fetch_all(&mut **tx).await?,
        jobs:sqlx::query_as("SELECT * FROM save_restore_jobs ORDER BY id").fetch_all(&mut **tx).await?,
        settings:sqlx::query_as("SELECT auto_backup,keep_latest,daily_days,cap_bytes,game_cap_bytes FROM save_settings WHERE singleton=1").fetch_one(&mut **tx).await?,
    })
    }
    pub fn validate(&self, library: &crate::persistence::LibrarySnapshot) -> Result<()> {
        self.settings.validate()?;
        if self.profiles.len() > 256
            || self.roots.len() > 256 * MAX_ROOTS
            || self.snapshots.len() > 50000
            || self.jobs.len() > 50000
        {
            return Err("save_export_limit".into());
        }
        let mut profiles = BTreeMap::new();
        let mut roots = BTreeMap::new();
        let mut snapshots = BTreeMap::new();
        let mut jobs = BTreeSet::new();
        for p in &self.profiles {
            if !valid_id(&p.id)
                || p.created_at < 0
                || !crate::extensions::manifest::text(&p.name, 80)
                || !library.games.iter().any(|g| g.id == p.game_id)
                || profiles.insert(&p.id, p).is_some()
                || p.game_source_id.as_ref().is_some_and(|id| {
                    !library
                        .game_sources
                        .iter()
                        .any(|s| s.id == *id && s.game_id == p.game_id)
                })
            {
                return Err("invalid_save_profile".into());
            }
        }
        for r in &self.roots {
            if !valid_id(&r.id)
                || !profiles.contains_key(&r.profile_id)
                || roots.insert(&r.id, r).is_some()
                || !matches!(r.kind.as_str(), "file" | "directory")
                || r.path.len() > 32768
                || r.identity.len() > 1024
                || !std::path::Path::new(&r.path).is_absolute()
                || !crate::extensions::manifest::text(&r.origin, 128)
                || !matches!(r.confidence.as_str(), "user" | "exact_definition")
            {
                return Err("invalid_save_root".into());
            }
            serde_json::from_str::<Filters>(&r.filters_json)
                .map_err(|_| "invalid_save_filters")?
                .validate()?;
        }
        for p in &self.profiles {
            let n = self.roots.iter().filter(|r| r.profile_id == p.id).count();
            if n == 0 || n > MAX_ROOTS {
                return Err("invalid_save_root_count".into());
            }
        }
        for s in &self.snapshots {
            let m: Manifest =
                serde_json::from_str(&s.manifest_json).map_err(|_| "invalid_save_manifest")?;
            m.validate()?;
            if !profiles.contains_key(&s.profile_id)
                || snapshots.insert(&s.id, s).is_some()
                || m.id != s.id
                || m.profile_id != s.profile_id
                || m.created_at != s.created_at
                || m.reason != s.reason
                || m.content_hash != s.content_hash
                || m.parent_id != s.parent_id
                || s.total_bytes != m.files.iter().map(|f| f.size as i64).sum::<i64>()
                || s.changed_files < 0
                || s.changed_files > 2 * MAX_FILES as i64
                || !matches!(
                    s.state.as_str(),
                    "available" | "missing" | "corrupt" | "pruned"
                )
                || m.files.iter().any(|f| {
                    roots
                        .get(&f.root_id)
                        .is_none_or(|r| r.profile_id != s.profile_id)
                })
            {
                return Err("invalid_save_snapshot".into());
            }
        }
        for j in &self.jobs {
            if !valid_id(&j.id)
                || !jobs.insert(&j.id)
                || j.created_at < 0
                || !profiles.contains_key(&j.profile_id)
                || [&j.snapshot_id, &j.safety_id].iter().any(|id| {
                    snapshots
                        .get(id)
                        .is_none_or(|s| s.profile_id != j.profile_id)
                })
                || !matches!(
                    j.state.as_str(),
                    "prepared" | "applying" | "completed" | "rolled_back" | "needs_recovery"
                )
                || j.journal_json.len() > 4 * 1024 * 1024
                || j.error_code.as_ref().is_some_and(|s| s.len() > 80)
            {
                return Err("invalid_save_restore_history".into());
            }
            let _: serde_json::Value =
                serde_json::from_str(&j.journal_json).map_err(|_| "invalid_save_journal")?;
        }
        Ok(())
    }
    pub async fn clear(tx: &mut Transaction<'_, Sqlite>) -> std::result::Result<(), sqlx::Error> {
        for sql in [
            "DELETE FROM save_restore_batch_items",
            "DELETE FROM save_restore_batches",
            "DELETE FROM save_restore_jobs",
            "DELETE FROM save_snapshot_files",
            "DELETE FROM save_snapshots",
            "DELETE FROM save_roots",
            "DELETE FROM save_profiles",
        ] {
            sqlx::query(sql).execute(&mut **tx).await?;
        }
        Ok(())
    }
    pub async fn insert(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
    ) -> std::result::Result<(), sqlx::Error> {
        for p in &self.profiles {
            insert_profile(tx, p, true).await?;
        }
        for r in &self.roots {
            insert_root(tx, r).await?;
        }
        for s in &self.snapshots {
            insert_snapshot(tx, s, true).await?;
        }
        for j in &self.jobs {
            let mut j = j.clone();
            if matches!(j.state.as_str(), "prepared" | "applying") {
                j.state = "needs_recovery".into();
            }
            insert_job(tx, &j).await?;
        }
        sqlx::query("UPDATE save_settings SET auto_backup=?,keep_latest=?,daily_days=?,cap_bytes=? WHERE singleton=1").bind(self.settings.auto_backup).bind(self.settings.keep_latest).bind(self.settings.daily_days).bind(self.settings.cap_bytes).execute(&mut **tx).await?;
        Ok(())
    }
}
