use super::{
    reader::{self, ApprovedFile},
    rules::{self, Condition, Pack},
    store::{Audit, Binding},
};
use crate::{domain::*, persistence::achievements::AchievementStore, plugins::AchievementProvider};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
};
use tokio::sync::Mutex;
fn db(_: sqlx::Error) -> String {
    "local_achievement_database".into()
}
fn hash(value: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(value))
}
fn now() -> i64 {
    crate::extensions::service::now()
}

#[derive(Clone)]
pub struct LocalEngine {
    pub(crate) pool: SqlitePool,
    gate: Arc<Mutex<()>>,
    epoch: Arc<AtomicU64>,
    stopping: Arc<AtomicBool>,
}
// A cancelled caller must not leave a detached worker able to commit evidence.
// The owned worker still holds the gate until its bounded read has finished.
struct CancelFence(Option<Arc<AtomicU64>>);
impl Drop for CancelFence {
    fn drop(&mut self) {
        if let Some(epoch) = &self.0 {
            epoch.fetch_add(1, Ordering::SeqCst);
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackView {
    pub pack: Pack,
    pub removed: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalView {
    pub packs: Vec<PackView>,
    pub bindings: Vec<Binding>,
    pub audit: Vec<Audit>,
    pub items: BTreeMap<String, Vec<crate::persistence::achievements::AchievementItemView>>,
    pub game_titles: BTreeMap<String, String>,
}
impl LocalEngine {
    pub async fn create_custom(
        &self,
        game_id: &str,
        name: String,
        description: String,
        icon: String,
        automatic: Option<(
            rules::Observation,
            rules::Condition,
            Option<rules::Progress>,
        )>,
    ) -> Result<String, String> {
        AchievementStore::new(self.pool.clone())
            .game_identity(game_id)
            .await?;
        let id = format!("local-pack-custom-{}", uuid::Uuid::new_v4());
        let (observations, condition, progress) = match automatic {
            Some((o, c, p)) => (vec![o], c, p),
            None => (vec![], Condition::Manual, None),
        };
        let pack = Pack {
            api_version: 2,
            id: id.clone(),
            name: name.clone(),
            version: 1,
            author: "You (Custom)".into(),
            compatible_games: vec![crate::extensions::manifest::CompatibleGame {
                source_instance_id: "shadow-hub-custom".into(),
                external_id: game_id.into(),
            }],
            observations,
            rules: vec![rules::Rule {
                id: "custom-achievement".into(),
                name,
                description,
                hidden: false,
                icon,
                version: 1,
                condition,
                progress,
            }],
        };
        let bytes = serde_json::to_vec(&pack).map_err(|_| "invalid_custom_rule")?;
        self.install(&bytes, false).await?;
        self.bind(&id, game_id, "default", true).await
    }
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            pool,
            gate: Default::default(),
            epoch: Default::default(),
            stopping: Default::default(),
        }
    }
    pub async fn view(&self, game: Option<&str>) -> Result<LocalView, String> {
        let rows=sqlx::query_as::<_,(String,bool)>("SELECT v.content_json,p.removed FROM local_packs p JOIN local_pack_versions v ON v.pack_id=p.id AND v.version=p.current_version ORDER BY p.id LIMIT 128").fetch_all(&self.pool).await.map_err(db)?;
        let packs = rows
            .into_iter()
            .filter_map(|(j, removed)| {
                Pack::parse(j.as_bytes())
                    .ok()
                    .map(|pack| PackView { pack, removed })
            })
            .collect();
        let bindings: Vec<Binding> = sqlx::query_as(
            "SELECT * FROM local_bindings WHERE (? IS NULL OR game_id=?) ORDER BY id LIMIT 256",
        )
        .bind(game)
        .bind(game)
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        let audit=sqlx::query_as("SELECT a.* FROM local_unlock_audit a JOIN local_bindings b ON b.id=a.binding_id WHERE (? IS NULL OR b.game_id=?) ORDER BY a.observed_at DESC,a.id LIMIT 1000").bind(game).bind(game).fetch_all(&self.pool).await.map_err(db)?;
        let mut items = BTreeMap::new();
        if let Some(game) = game {
            let store = AchievementStore::new(self.pool.clone());
            for b in &bindings {
                items.insert(b.id.clone(), store.items(game, &b.id).await?);
            }
        }
        Ok(LocalView {
            game_titles: sqlx::query_as::<_, (String, String)>("SELECT DISTINCT g.id,g.title FROM games g JOIN local_bindings b ON b.game_id=g.id WHERE (? IS NULL OR g.id=?) ORDER BY g.id LIMIT 256").bind(game).bind(game).fetch_all(&self.pool).await.map_err(db)?.into_iter().collect(),
            packs,
            bindings,
            audit,
            items,
        })
    }
    pub async fn providers(&self) -> Result<Vec<Arc<dyn AchievementProvider>>, String> {
        let rows=sqlx::query_as::<_,(String,String,String)>("SELECT b.id,b.game_id,p.display_name FROM local_bindings b JOIN achievement_providers p ON p.id=b.id ORDER BY b.id LIMIT 256").fetch_all(&self.pool).await.map_err(db)?;
        Ok(rows
            .into_iter()
            .map(|(id, game_id, name)| {
                Arc::new(LocalProvider {
                    engine: self.clone(),
                    id: ProviderId::new(id),
                    game_id,
                    name,
                }) as Arc<dyn AchievementProvider>
            })
            .collect())
    }
    pub async fn explanation(
        &self,
        binding_id: &str,
        achievement_id: &str,
    ) -> Result<Option<Audit>, String> {
        sqlx::query_as("SELECT * FROM local_unlock_audit WHERE binding_id=? AND achievement_id=?")
            .bind(binding_id)
            .bind(achievement_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(db)
    }
    pub async fn refresh_game(&self, game_id: &str) {
        let ids = sqlx::query_scalar::<_, String>(
            "SELECT id FROM local_bindings WHERE game_id=? AND enabled=1 ORDER BY id LIMIT 256",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default();
        for id in ids {
            if self.stopping.load(Ordering::SeqCst) {
                break;
            }
            let _ = self.evaluate(&id).await;
            tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
            let _ = self.evaluate(&id).await;
        }
    }
    async fn binding(&self, id: &str) -> Result<Binding, String> {
        sqlx::query_as("SELECT * FROM local_bindings WHERE id=?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(db)?
            .ok_or("binding_missing".into())
    }
    async fn pack(&self, id: &str) -> Result<Pack, String> {
        let json=sqlx::query_scalar::<_,String>("SELECT content_json FROM local_pack_versions v JOIN local_packs p ON p.id=v.pack_id AND p.current_version=v.version WHERE p.id=? AND p.removed=0").bind(id).fetch_optional(&self.pool).await.map_err(db)?.ok_or("pack_removed_or_missing")?;
        Pack::parse(json.as_bytes())
    }
    pub async fn install(&self, bytes: &[u8], update: bool) -> Result<(), String> {
        let pack = Pack::parse(bytes)?;
        self.epoch.fetch_add(1, Ordering::SeqCst);
        let _guard = self.gate.lock().await;
        let existing =
            sqlx::query_scalar::<_, i64>("SELECT current_version FROM local_packs WHERE id=?")
                .bind(&pack.id)
                .fetch_optional(&self.pool)
                .await
                .map_err(db)?;
        match existing {
            Some(v) if !update || i64::from(pack.version) <= v => {
                return Err("duplicate_or_nonforward_pack_version".into())
            }
            None if update => return Err("pack_missing".into()),
            _ => {}
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM local_packs")
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
        let versions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM local_pack_versions")
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
        if (existing.is_none() && count >= 128) || versions >= 2048 {
            return Err("pack_limit".into());
        }
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("INSERT INTO local_packs VALUES(?,?,0) ON CONFLICT(id) DO UPDATE SET current_version=excluded.current_version,removed=0").bind(&pack.id).bind(pack.version).execute(&mut *tx).await.map_err(db)?;
        sqlx::query("INSERT INTO local_pack_versions VALUES(?,?,?,?)")
            .bind(&pack.id)
            .bind(pack.version)
            .bind(serde_json::to_string(&pack).map_err(|_| "invalid_pack")?)
            .bind(now())
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query("UPDATE local_bindings SET enabled=0,grants_json='{}',generation=generation+1,status='updated_reapprove' WHERE pack_id=?").bind(&pack.id).execute(&mut *tx).await.map_err(db)?;
        sqlx::query("DELETE FROM local_evaluation_state WHERE binding_id IN(SELECT id FROM local_bindings WHERE pack_id=?)").bind(&pack.id).execute(&mut *tx).await.map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn bind(
        &self,
        pack_id: &str,
        game_id: &str,
        profile: &str,
        custom: bool,
    ) -> Result<String, String> {
        if !crate::extensions::manifest::text(profile, 80) {
            return Err("invalid_profile".into());
        }
        let _guard = self.gate.lock().await;
        let pack = self.pack(pack_id).await?;
        let identity = AchievementStore::new(self.pool.clone())
            .game_identity(game_id)
            .await?;
        if !compatible(&pack, &identity) {
            return Err("incompatible_game".into());
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM local_bindings")
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
        if count >= 256 {
            return Err("binding_limit".into());
        }
        let id = format!("local-binding-{}", uuid::Uuid::new_v4());
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("INSERT INTO achievement_providers VALUES(?,?,'local',?)")
            .bind(&id)
            .bind(
                format!(
                    "{}: {} · {}",
                    if custom { "Custom" } else { "Local" },
                    pack.name,
                    profile
                )
                .chars()
                .take(128)
                .collect::<String>(),
            )
            .bind(now())
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query(
            "INSERT INTO local_bindings(id,pack_id,game_id,profile,custom) VALUES(?,?,?,?,?)",
        )
        .bind(&id)
        .bind(pack_id)
        .bind(game_id)
        .bind(profile)
        .bind(custom)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        let snapshot = definitions(&pack, now());
        AchievementStore::apply_in_transaction(
            &mut tx,
            game_id,
            &id,
            AchievementProviderKind::Local,
            &snapshot,
            false,
            Some("Exact file approval required."),
        )
        .await?;
        tx.commit().await.map_err(db)?;
        Ok(id)
    }
    pub async fn configure(
        &self,
        id: &str,
        paths: BTreeMap<String, PathBuf>,
        enabled: bool,
        confirmed: bool,
    ) -> Result<(), String> {
        // Fence already-running reads before waiting for their bounded completion.
        self.epoch.fetch_add(1, Ordering::SeqCst);
        let _guard = self.gate.lock().await;
        let binding = self.binding(id).await?;
        // Revocation must remain possible even when the installed pack is corrupt.
        if !enabled {
            let mut tx = self.pool.begin().await.map_err(db)?;
            sqlx::query("UPDATE local_bindings SET enabled=0,grants_json='{}',generation=generation+1,status='revoked' WHERE id=?").bind(id).execute(&mut *tx).await.map_err(db)?;
            sqlx::query("DELETE FROM local_evaluation_state WHERE binding_id=?")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
            return tx.commit().await.map_err(db);
        }
        let pack = self.pack(&binding.pack_id).await?;
        if enabled && !confirmed {
            return Err("file_approval_confirmation_required".into());
        }
        if !binding.custom
            && !compatible(
                &pack,
                &AchievementStore::new(self.pool.clone())
                    .game_identity(&binding.game_id)
                    .await?,
            )
        {
            return Err("incompatible_game".into());
        }
        let grants = if enabled {
            if paths.len() != pack.observations.len()
                || pack.observations.iter().any(|o| !paths.contains_key(&o.id))
            {
                return Err("exact_observation_paths_required".into());
            }
            tokio::task::spawn_blocking(move || {
                paths
                    .into_iter()
                    .map(|(id, p)| reader::approve(&p).map(|g| (id, g)))
                    .collect::<Result<BTreeMap<_, _>, _>>()
            })
            .await
            .map_err(|_| "approval_worker_failed")??
        } else {
            BTreeMap::new()
        };
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("UPDATE local_bindings SET enabled=?,grants_json=?,generation=generation+1,status=? WHERE id=?").bind(enabled).bind(serde_json::to_string(&grants).map_err(|_|"invalid_grants")?).bind(if enabled{"ready"}else{"revoked"}).bind(id).execute(&mut *tx).await.map_err(db)?;
        sqlx::query("DELETE FROM local_evaluation_state WHERE binding_id=?")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn remove(&self, pack_id: &str) -> Result<(), String> {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        let _guard = self.gate.lock().await;
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("UPDATE local_packs SET removed=1 WHERE id=?")
            .bind(pack_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query("UPDATE local_bindings SET enabled=0,grants_json='{}',generation=generation+1,status='removed' WHERE pack_id=?").bind(pack_id).execute(&mut *tx).await.map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn evaluate(&self, id: &str) -> Result<AchievementSnapshot, String> {
        let service = self.clone();
        let id = id.to_owned();
        let epoch = self.epoch.load(Ordering::SeqCst);
        let mut cancellation = CancelFence(Some(self.epoch.clone()));
        let result = tokio::spawn(async move { service.evaluate_owned(&id, epoch).await })
            .await
            .map_err(|_| "local_worker_failed".to_owned())?;
        cancellation.0 = None;
        result
    }
    async fn evaluate_owned(&self, id: &str, epoch: u64) -> Result<AchievementSnapshot, String> {
        let _guard = self.gate.try_lock().map_err(|_| "local_engine_busy")?;
        if self.epoch.load(Ordering::SeqCst) != epoch {
            return Err("evaluation_revoked".into());
        }
        if self.stopping.load(Ordering::SeqCst) {
            return Err("shutting_down".into());
        }
        let binding = self.binding(id).await?;
        let pack = self.pack(&binding.pack_id).await?;
        if !binding.enabled {
            return Err("local_permission_required".into());
        }
        let identity = AchievementStore::new(self.pool.clone())
            .game_identity(&binding.game_id)
            .await?;
        if !binding.custom && !compatible(&pack, &identity) {
            return Err("incompatible_game".into());
        }
        let at = now();
        if binding
            .last_evaluated_at
            .is_some_and(|t| at < t || at - t < 1000)
        {
            return Err("evaluation_debounced_or_clock_reversed".into());
        }
        let grants: BTreeMap<String, ApprovedFile> =
            serde_json::from_str(&binding.grants_json).map_err(|_| "invalid_grants")?;
        if grants.len() != pack.observations.len() {
            return Err("local_permission_required".into());
        }
        let observations = pack.observations.clone();
        let profile = binding.profile.clone();
        let fence = self.epoch.clone();
        let evidence = tokio::task::spawn_blocking(move || {
            let mut values = BTreeMap::new();
            let mut fingerprints = Vec::new();
            for o in observations {
                if fence.load(Ordering::SeqCst) != epoch {
                    return Err("evaluation_revoked".to_owned());
                }
                let g = grants.get(&o.id).ok_or("local_permission_required")?;
                let e = reader::read(g, &o, &profile, at)?;
                fingerprints.push(format!(
                    "{}:{}:{}:{}",
                    o.id, g.identity, e.hash, e.modified_at
                ));
                values.insert(o.id, e.value);
            }
            Ok((values, hash(fingerprints.join("|"))))
        })
        .await
        .map_err(|_| "evidence_worker_failed")?;
        let (values, fingerprint) = match evidence {
            Ok(e) => e,
            Err(code) => {
                sqlx::query("DELETE FROM local_evaluation_state WHERE binding_id=?")
                    .bind(id)
                    .execute(&self.pool)
                    .await
                    .map_err(db)?;
                sqlx::query("UPDATE local_bindings SET status=?,last_evaluated_at=? WHERE id=?")
                    .bind(&code)
                    .bind(at)
                    .bind(id)
                    .execute(&self.pool)
                    .await
                    .map_err(db)?;
                return Err(code);
            }
        };
        if self.epoch.load(Ordering::SeqCst) != epoch {
            return Err("evaluation_revoked".into());
        }
        let prior=sqlx::query_as::<_,(String,i64,i64,String)>("SELECT fingerprint,first_seen_at,last_seen_at,result_hash FROM local_evaluation_state WHERE binding_id=?").bind(id).fetch_optional(&self.pool).await.map_err(db)?;
        let stable = prior.as_ref().is_some_and(|(h, first, last, _)| {
            h == &fingerprint && at >= *last && at - *first >= 1000 && at - *last <= 60000
        });
        let mut snapshot = definitions(&pack, at);
        let mut audit = Vec::new();
        for rule in &pack.rules {
            let result = rules::evaluate(&rule.condition, &values);
            let progress = rule
                .progress
                .as_ref()
                .and_then(|p| rules::progress(p, &values));
            let unlocked = stable && result == Some(true);
            if unlocked {
                audit.push((rule.id.clone(), rule.version, progress));
            }
            snapshot.observations.push(AchievementObservation {
                id: rule.id.clone(),
                state: if unlocked {
                    AchievementUnlockState::Unlocked
                } else if result == Some(false) {
                    AchievementUnlockState::Locked
                } else {
                    AchievementUnlockState::Unknown
                },
                unlocked_at: unlocked.then_some(at),
                progress: stable.then_some(progress).flatten(),
            });
        }
        let result_hash = hash(format!(
            "{:?}",
            snapshot
                .observations
                .iter()
                .map(|o| (&o.id, o.state, o.progress))
                .collect::<Vec<_>>()
        ));
        let unchanged = prior.as_ref().is_some_and(|(_, _, _, h)| h == &result_hash);
        let mut tx = self.pool.begin().await.map_err(db)?;
        // Restore and canonical identity changes do not use the engine gate.
        // Check consent again inside the same transaction as all evidence writes.
        let current: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM local_bindings b JOIN local_packs p ON p.id=b.pack_id WHERE b.id=? AND b.game_id=? AND b.enabled=1 AND b.generation=? AND b.grants_json=? AND p.current_version=? AND p.removed=0)")
            .bind(id).bind(&binding.game_id).bind(binding.generation).bind(&binding.grants_json).bind(pack.version)
            .fetch_one(&mut *tx).await.map_err(db)?;
        if !current {
            return Err("evaluation_consent_changed".into());
        }
        // Own gate excludes configuration writes; epoch cancels pending revocation reads.
        if self.epoch.load(Ordering::SeqCst) != epoch {
            return Err("evaluation_revoked".into());
        }
        for (achievement, version, progress) in audit {
            let sources = pack
                .observations
                .iter()
                .map(|o| o.id.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            let progress = progress
                .map(|(v, t)| format!(" Numeric progress {v}/{t}."))
                .unwrap_or_default();
            let summary=format!("Rule v{version} condition matched twice for the selected profile. Sources: {sources}.{progress} Fingerprint {fingerprint}. Raw text is not retained.");
            sqlx::query("INSERT INTO local_unlock_audit VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(binding_id,achievement_id) DO NOTHING").bind(uuid::Uuid::new_v4().to_string()).bind(id).bind(achievement).bind(pack.version).bind(version).bind(&fingerprint).bind(summary).bind(at).execute(&mut *tx).await.map_err(db)?;
        }
        if !unchanged {
            AchievementStore::apply_in_transaction(
                &mut tx,
                &binding.game_id,
                id,
                AchievementProviderKind::Local,
                &snapshot,
                true,
                None,
            )
            .await?;
        }
        let first = prior
            .as_ref()
            .filter(|(h, _, last, _)| h == &fingerprint && at >= *last && at - *last <= 60000)
            .map(|(_, first, _, _)| *first)
            .unwrap_or(at);
        sqlx::query("INSERT INTO local_evaluation_state VALUES(?,?,?,?,?) ON CONFLICT(binding_id) DO UPDATE SET fingerprint=excluded.fingerprint,first_seen_at=excluded.first_seen_at,last_seen_at=excluded.last_seen_at,result_hash=excluded.result_hash").bind(id).bind(&fingerprint).bind(first).bind(at).bind(result_hash).execute(&mut *tx).await.map_err(db)?;
        sqlx::query("UPDATE local_bindings SET last_evaluated_at=?,status=? WHERE id=?")
            .bind(at)
            .bind(if stable {
                "evaluated"
            } else {
                "awaiting_stable_evidence"
            })
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        if self.epoch.load(Ordering::SeqCst) != epoch {
            return Err("evaluation_revoked".into());
        }
        tx.commit().await.map_err(db)?;
        Ok(snapshot)
    }
    pub async fn manual_unlock(
        &self,
        id: &str,
        achievement: &str,
        confirmed: bool,
    ) -> Result<(), String> {
        if !confirmed {
            return Err("confirm_custom_unlock".into());
        }
        let _guard = self.gate.lock().await;
        let b = self.binding(id).await?;
        let p = self.pack(&b.pack_id).await?;
        if !b.custom {
            return Err("custom_only".into());
        }
        let r = p
            .rules
            .iter()
            .find(|r| r.id == achievement && matches!(r.condition, Condition::Manual))
            .ok_or("manual_rule_required")?;
        let at = now();
        let mut snapshot = definitions(&p, at);
        snapshot.observations.push(AchievementObservation {
            id: r.id.clone(),
            state: AchievementUnlockState::Unlocked,
            unlocked_at: Some(at),
            progress: None,
        });
        let mut tx = self.pool.begin().await.map_err(db)?;
        AchievementStore::apply_in_transaction(
            &mut tx,
            &b.game_id,
            id,
            AchievementProviderKind::Local,
            &snapshot,
            true,
            None,
        )
        .await?;
        sqlx::query("INSERT INTO local_unlock_audit VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(binding_id,achievement_id) DO NOTHING").bind(uuid::Uuid::new_v4().to_string()).bind(id).bind(achievement).bind(p.version).bind(r.version).bind(hash("user_confirmed")).bind("User explicitly confirmed this Custom achievement; not a platform unlock.").bind(at).execute(&mut *tx).await.map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.epoch.fetch_add(1, Ordering::SeqCst);
        let _guard = self.gate.lock().await;
    }
}
fn definitions(pack: &Pack, at: i64) -> AchievementSnapshot {
    AchievementSnapshot {
        definitions: pack
            .rules
            .iter()
            .map(|r| AchievementDefinition {
                id: r.id.clone(),
                display_name: r.name.clone(),
                description: Some(r.description.clone()),
                hidden: r.hidden,
                icon_url: None,
                icon_locked_url: None,
                global_percent: None,
            })
            .collect(),
        observations: vec![],
        observed_at: at,
    }
}
fn compatible(pack: &Pack, game: &GameIdentity) -> bool {
    if pack.id.starts_with("local-pack-custom-")
        && pack.compatible_games.iter().any(|c| {
            c.source_instance_id == "shadow-hub-custom"
                && c.external_id == game.canonical_id.as_str()
        })
    {
        return true;
    }
    pack.compatible_games.iter().any(|c| {
        game.sources.iter().any(|s| {
            s.source_instance_id.as_str() == c.source_instance_id
                && s.source_game_id == c.external_id
        })
    })
}

pub struct LocalProvider {
    pub engine: LocalEngine,
    pub id: ProviderId,
    pub game_id: String,
    pub name: String,
}
#[async_trait::async_trait]
impl AchievementProvider for LocalProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        &self.name
    }
    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Local
    }
    fn supports(&self, g: &GameIdentity) -> bool {
        g.canonical_id.as_str() == self.game_id
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        let b = self
            .engine
            .binding(self.id.as_str())
            .await
            .map_err(|_| ProviderError::Safe {
                code: "local_binding_unavailable",
            })?;
        Ok(if b.enabled {
            Availability::Available
        } else {
            Availability::Unavailable {
                reason: "Local pack is disabled or requires exact-file consent.".into(),
            }
        })
    }
    async fn fetch(&self, _: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        Ok(AchievementFetchResult::Unavailable {
            reason: "Use bounded refresh.".into(),
        })
    }
    async fn refresh(
        &self,
        g: &GameIdentity,
        c: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        if !self.supports(g) {
            return Ok(AchievementRefreshResult::Unsupported);
        }
        if c.is_cancelled() {
            return Err(ProviderError::Safe { code: "cancelled" });
        }
        self.engine
            .evaluate(self.id.as_str())
            .await
            .map(AchievementRefreshResult::Complete)
            .map_err(|_| ProviderError::Safe {
                code: "local_evidence_unavailable",
            })
    }
}
