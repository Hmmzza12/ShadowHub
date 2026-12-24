use super::{
    fs,
    model::*,
    places::{plain, under, Places},
    restore,
    store::Store,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::{Mutex, OwnedMutexGuard};

#[derive(Clone)]
pub struct SaveEngine {
    pub store: Store,
    pub(super) data: PathBuf,
    pub(super) base: PathBuf,
    pub(super) gate: Arc<Mutex<()>>,
    pub(super) cancel: Arc<AtomicBool>,
    discoveries: Vec<Arc<dyn super::discovery::SourceSaveDiscovery>>,
    pub(super) runtime: Option<(
        crate::application::launch_service::LaunchService,
        crate::application::ScanCoordinator,
    )>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RootInput {
    pub path: PathBuf,
    #[serde(default)]
    pub filters: Filters,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    pub profile: Profile,
    pub roots: Vec<Root>,
    pub history: Vec<SnapshotHeader>,
    pub bytes: i64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub profiles: Vec<ProfileView>,
    pub jobs: Vec<RestoreJob>,
    pub settings: Settings,
    pub total_bytes: i64,
    pub stored_bytes: Option<u64>,
    pub busy: bool,
    pub game_titles: std::collections::BTreeMap<String, String>,
    /// Profiles whose last backup was skipped for the size limit per game (shown on the game's Saves card).
    pub size_skips: Vec<super::store::SizeSkip>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub snapshot_id: Option<String>,
    pub changed_files: usize,
    pub message: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub file_count: usize,
    pub bytes: u64,
}
fn db(_: sqlx::Error) -> String {
    "save_database_failed".into()
}
fn worker(_: tokio::task::JoinError) -> String {
    "save_worker_failed".into()
}
impl SaveEngine {
    pub fn new(pool: sqlx::SqlitePool, data: &Path) -> Self {
        Self {
            store: Store(pool),
            data: data.into(),
            base: data.join("saves").join("snapshots"),
            gate: Arc::new(Mutex::new(())),
            cancel: Arc::new(AtomicBool::new(false)),
            discoveries: vec![],
            runtime: None,
        }
    }
    pub fn with_discoveries(
        mut self,
        providers: Vec<Arc<dyn super::discovery::SourceSaveDiscovery>>,
    ) -> Self {
        self.discoveries = providers;
        self
    }
    pub(super) fn discoveries(&self) -> &[Arc<dyn super::discovery::SourceSaveDiscovery>] {
        &self.discoveries
    }
    pub async fn discover(
        &self,
        game: &str,
        definition: Option<&str>,
    ) -> Result<Vec<super::discovery::Candidate>> {
        use super::discovery::SaveDiscovery;
        if let Some(json) = definition {
            let definition = super::discovery::Definition::parse(json)?;
            if definition.game_id.as_deref().is_some_and(|g| g != game) {
                return Err("save_definition_game_mismatch".into());
            }
            if let Some(source) = &definition.source {
                let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM game_sources gs JOIN source_instances s ON s.id=gs.source_instance_id WHERE gs.game_id=? AND s.source_type_id=? AND gs.external_id=?").bind(game).bind(&source.source_type).bind(&source.external_id).fetch_one(&self.store.0).await.map_err(db)?;
                if count != 1 {
                    return Err("save_definition_source_mismatch_or_ambiguous".into());
                }
            }
            let bases = super::discovery::native_bases(&self.store.0, game).await?;
            let data = self.data.clone();
            tokio::task::spawn_blocking(move || bases.discover(&definition, &data))
                .await
                .map_err(worker)?
        } else {
            let mut found = vec![];
            for provider in &self.discoveries {
                found.extend(provider.discover(&self.store.0, game, &self.data).await?);
            }
            Ok(found)
        }
    }
    pub fn with_runtime(
        mut self,
        launches: crate::application::launch_service::LaunchService,
        scans: crate::application::ScanCoordinator,
    ) -> Self {
        self.runtime = Some((launches, scans));
        self
    }
    async fn runtime_guard(
        &self,
        game: &str,
    ) -> Result<(
        Option<tokio::sync::OwnedSemaphorePermit>,
        Option<tokio::sync::MutexGuard<'_, ()>>,
    )> {
        if let Some((launches, scans)) = &self.runtime {
            let launch = launches.save_guard(game).await?;
            let scan = scans
                .mutation_guard()
                .await
                .map_err(|_| "save_library_restore_pending")?;
            Ok((Some(launch), Some(scan)))
        } else {
            Ok((None, None))
        }
    }
    pub(super) async fn admission(&self) -> Result<OwnedMutexGuard<()>> {
        fs::check_cancel(&self.cancel)?;
        match std::fs::symlink_metadata(self.data.join("pending-restore.json")) {
            Ok(_) => return Err("save_library_restore_pending".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("save_recovery_state_unavailable".into()),
        }
        self.gate
            .clone()
            .try_lock_owned()
            .map_err(|_| "save_operation_busy".into())
    }
    async fn configuration_guard(&self) -> Result<Option<tokio::sync::MutexGuard<'_, ()>>> {
        match &self.runtime {
            Some((_, scans)) => scans
                .mutation_guard()
                .await
                .map(Some)
                .map_err(|_| "save_library_restore_pending".into()),
            None => Ok(None),
        }
    }
    async fn ensure_storage(&self) -> Result<()> {
        let data = self.data.clone();
        let base = self.base.clone();
        tokio::task::spawn_blocking(move || {
            // Its own folder, not the game's: said apart, so nobody looks for the fault in their saves.
            let own = |path: &Path| fs::guard(path).map_err(|_| "save_data_folder_unavailable");
            let _guard = own(&data)?;
            let saves = data.join("saves");
            if !saves.exists() {
                std::fs::create_dir(&saves).map_err(|_| "save_storage_unavailable")?;
            }
            let _save_guard = own(&saves)?;
            if !base.exists() {
                std::fs::create_dir(&base).map_err(|_| "save_storage_unavailable")?;
            }
            let _base_guard = own(&base)?;
            Ok(())
        })
        .await
        .map_err(worker)?
    }
    pub async fn view(&self, game: Option<&str>) -> Result<View> {
        let mut profiles = vec![];
        for p in self
            .store
            .profiles()
            .await?
            .into_iter()
            .filter(|p| game.is_none_or(|g| p.game_id == g))
        {
            let roots = self.store.roots(&p.id).await?;
            let history = self.store.headers(&p.id).await?;
            let bytes = sqlx::query_scalar("SELECT COALESCE(SUM(total_bytes),0) FROM save_snapshots WHERE profile_id=? AND state!='pruned'").bind(&p.id).fetch_one(&self.store.0).await.map_err(db)?;
            profiles.push(ProfileView {
                profile: p,
                roots,
                history,
                bytes,
            });
        }
        let jobs = self
            .store
            .jobs()
            .await?
            .into_iter()
            .filter(|j| profiles.iter().any(|p| p.profile.id == j.profile_id))
            .collect();
        let base = self.base.clone();
        let cancel = self.cancel.clone();
        let stored_bytes = tokio::task::spawn_blocking(move || fs::storage_bytes(&base, &cancel))
            .await
            .ok()
            .and_then(std::result::Result::ok);
        let size_skips = self
            .store
            .size_skips()
            .await?
            .into_iter()
            .filter(|skip| profiles.iter().any(|p| p.profile.id == skip.profile_id))
            .collect();
        Ok(View {
            stored_bytes,
            game_titles:sqlx::query_as::<_,(String,String)>("SELECT g.id,g.title FROM games g WHERE EXISTS(SELECT 1 FROM save_profiles p WHERE p.game_id=g.id) ORDER BY g.id").fetch_all(&self.store.0).await.map_err(db)?.into_iter().collect(),
            profiles,
            jobs,
            settings: self.store.settings().await?,
            size_skips,
            total_bytes: self.store.usage().await?,
            busy: self.gate.try_lock().is_err(),
        })
    }
    pub async fn create_profile(
        &self,
        game: String,
        source: Option<String>,
        name: String,
        inputs: Vec<RootInput>,
        confirmed: bool,
    ) -> Result<String> {
        let _guard = self.admission().await?;
        let _configuration = self.configuration_guard().await?;
        if !confirmed {
            return Err("save_scope_confirmation_required".into());
        }
        if !crate::extensions::manifest::text(&name, 80)
            || inputs.is_empty()
            || inputs.len() > MAX_ROOTS
        {
            return Err("invalid_save_profile".into());
        }
        let profile = Profile {
            id: id(),
            game_id: game,
            game_source_id: source,
            name,
            active: true,
            auto_backup: true,
            created_at: crate::extensions::service::now(),
        };
        let data = self.data.clone();
        let pid = profile.id.clone();
        let places = self.places().await?;
        let cancel = self.cancel.clone();
        // A folder of this game that is backed up now was approved before, and stays as it is.
        let approved = self.approved_paths(&profile.game_id).await?;
        let cap = self.store.settings().await?.game_cap_bytes;
        let roots = tokio::task::spawn_blocking(move || {
            let mut roots = vec![];
            let mut total = fs::Measure::default();
            for input in inputs {
                input.filters.validate()?;
                let (path, kind, identity) = fs::approve(&input.path, &data)?;
                if !approved.contains(&plain(Path::new(&path))) {
                    let found = look(Path::new(&path), &input.filters, &places, cap, &cancel)?;
                    total.files += found.files;
                    total.bytes += found.bytes;
                }
                roots.push(Root {
                    id: id(),
                    profile_id: pid.clone(),
                    path,
                    kind,
                    identity,
                    origin: "user".into(),
                    confidence: "user".into(),
                    filters_json: json(&input.filters)?,
                });
            }
            reject_overlaps(&roots)?;
            if total.bytes > MAX_SNAPSHOT_BYTES {
                return Err(format!("save_folders_too_big:{}", total.bytes));
            }
            if total.files > MAX_FILES {
                return Err(format!("save_folders_too_many_files:{}", total.files));
            }
            Ok::<_, String>(roots)
        })
        .await
        .map_err(worker)??;
        self.store.add(&profile, &roots).await?;
        Ok(profile.id)
    }
    async fn places(&self) -> Result<Places> {
        let paths = |sql: &'static str| {
            let pool = self.store.0.clone();
            async move {
                sqlx::query_scalar::<_, String>(sql)
                    .fetch_all(&pool)
                    .await
                    .map_err(db)
            }
        };
        let libraries = paths(
            "SELECT path FROM source_scan_paths UNION SELECT directory_path FROM rom_sources",
        )
        .await?;
        let games = paths(
            "SELECT DISTINCT install_path FROM installations WHERE state='installed' AND install_path IS NOT NULL",
        )
        .await?;
        tokio::task::spawn_blocking(move || {
            let mut places = Places::on_this_pc();
            places.libraries = libraries.iter().map(|p| plain(Path::new(p))).collect();
            places.games = games
                .iter()
                .map(Path::new)
                .map(|p| match p.parent() {
                    Some(folder) if p.is_file() => plain(folder),
                    _ => plain(p),
                })
                .collect();
            places
        })
        .await
        .map_err(worker)
    }
    async fn approved_paths(&self, game: &str) -> Result<BTreeSet<String>> {
        Ok(sqlx::query_scalar::<_, String>(
            "SELECT r.path FROM save_roots r JOIN save_profiles p ON p.id=r.profile_id WHERE p.game_id=? AND p.active=1",
        )
        .bind(game)
        .fetch_all(&self.store.0)
        .await
        .map_err(db)?
        .iter()
        .map(|path| plain(Path::new(path)))
        .collect())
    }
    /// Whether a folder the person just chose can be backed up, before they are asked to approve it. The same
    /// checks run again when it is saved. `beside` are the folders it would be backed up together with.
    pub async fn check_folder(
        &self,
        game: &str,
        input: RootInput,
        beside: Vec<PathBuf>,
    ) -> Result<Inspection> {
        let places = self.places().await?;
        let approved = self.approved_paths(game).await?;
        let data = self.data.clone();
        let cancel = self.cancel.clone();
        let cap = self.store.settings().await?.game_cap_bytes;
        tokio::task::spawn_blocking(move || {
            input.filters.validate()?;
            let (path, _, _) = fs::approve(&input.path, &data)?;
            let path = Path::new(&path);
            let chosen = plain(path);
            if beside
                .iter()
                .map(|other| plain(other))
                .any(|other| under(&chosen, &other) || under(&other, &chosen))
            {
                return Err("save_overlapping_roots".into());
            }
            let found = if approved.contains(&chosen) {
                fs::measure(path, &input.filters, &cancel)?
            } else {
                look(path, &input.filters, &places, cap, &cancel)?
            };
            Ok(Inspection {
                file_count: found.files,
                bytes: found.bytes,
            })
        })
        .await
        .map_err(worker)?
    }
    pub async fn configure_profile(
        &self,
        id: &str,
        name: &str,
        active: bool,
        auto_backup: bool,
        confirmed: bool,
    ) -> Result<()> {
        let _guard = self.admission().await?;
        let _configuration = self.configuration_guard().await?;
        if !crate::extensions::manifest::text(name, 80) {
            return Err("invalid_save_profile_name".into());
        }
        let roots = self.store.roots(id).await?;
        let data = self.data.clone();
        // A profile that was off is approved anew; one in use only gets another name or choice.
        let anew = active && !self.store.profile(id).await?.active;
        let places = self.places().await?;
        let cancel = self.cancel.clone();
        let approved = if active {
            if !confirmed {
                return Err("save_scope_confirmation_required".into());
            }
            tokio::task::spawn_blocking(move || {
                let mut approved = vec![];
                for mut r in roots {
                    let (path, kind, identity) = fs::approve(Path::new(&r.path), &data)?;
                    if kind != r.kind {
                        return Err("save_root_kind_changed".into());
                    }
                    if anew {
                        places.check(Path::new(&path))?;
                        let filters: Filters = serde_json::from_str(&r.filters_json)
                            .map_err(|_| "invalid_save_filters")?;
                        fs::measure(Path::new(&path), &filters, &cancel)?;
                    }
                    r.path = path;
                    r.identity = identity;
                    approved.push(r);
                }
                reject_overlaps(&approved)?;
                Ok::<_, String>(approved)
            })
            .await
            .map_err(worker)??
        } else {
            vec![]
        };
        let mut tx = self.store.0.begin().await.map_err(db)?;
        for r in approved {
            sqlx::query("UPDATE save_roots SET path=?,identity=? WHERE id=?")
                .bind(r.path)
                .bind(r.identity)
                .bind(r.id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        sqlx::query("UPDATE save_profiles SET name=?,active=?,auto_backup=? WHERE id=?")
            .bind(name)
            .bind(active)
            .bind(auto_backup)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)
    }
    pub async fn configure(&self, settings: Settings) -> Result<()> {
        let _guard = self.admission().await?;
        let _configuration = self.configuration_guard().await?;
        self.store.configure(&settings).await
    }
    pub async fn inspect(&self, profile: &str) -> Result<Inspection> {
        let _guard = self.admission().await?;
        let roots = self.checked_roots(profile).await?;
        let data = self.data.clone();
        let cancel = self.cancel.clone();
        tokio::task::spawn_blocking(move || {
            let captured = fs::capture(&roots, &data, &cancel)?;
            Ok(Inspection {
                file_count: captured.entries.len(),
                bytes: captured.entries.iter().map(|e| e.size).sum(),
            })
        })
        .await
        .map_err(worker)?
    }
    pub(super) async fn checked_roots(&self, profile: &str) -> Result<Vec<Root>> {
        if !self.store.profile(profile).await?.active {
            return Err("save_profile_revalidation_required".into());
        }
        if self.store.pending(profile).await? {
            return Err("save_restore_recovery_required".into());
        }
        self.store.roots(profile).await
    }
    /// A backup; the page is told when one is made.
    pub async fn backup(&self, profile: String, reason: &str) -> Result<BackupResult> {
        let result = self.backup_now(profile, reason).await;
        if result.is_ok() {
            crate::events::notify("saves");
        }
        result
    }
    /// The owned task retains admission if the IPC caller disappears.
    async fn backup_now(&self, profile: String, reason: &str) -> Result<BackupResult> {
        if !matches!(reason, "manual" | "post_session" | "external") {
            return Err("invalid_save_reason".into());
        }
        let guard = self.admission().await?;
        let engine = self.clone();
        let reason = reason.to_owned();
        tokio::spawn(async move {
            let _guard = guard;
            let game = engine.store.profile(&profile).await?.game_id;
            let _runtime = engine.runtime_guard(&game).await?;
            engine.backup_inner(&profile, &reason, false).await
        })
        .await
        .map_err(worker)?
    }
    pub(super) async fn backup_inner(
        &self,
        profile: &str,
        reason: &str,
        force: bool,
    ) -> Result<BackupResult> {
        let roots = self.checked_roots(profile).await?;
        let p = self.store.profile(profile).await?;
        self.ensure_storage().await?;
        let latest = self.store.latest(profile).await?;
        let previous = latest
            .as_ref()
            .map(|s| {
                serde_json::from_str::<Manifest>(&s.manifest_json)
                    .map_err(|_| "save_manifest_corrupt")
            })
            .transpose()?;
        let data = self.data.clone();
        let base = self.base.clone();
        let cancel = self.cancel.clone();
        let policy = self.store.settings().await?;
        let snapshot_reason = reason.to_owned();
        // The size limit per game never blocks the safety copy a restore makes first.
        let game_cap = policy
            .game_cap_bytes
            .filter(|_| reason != "pre_restore")
            .and_then(|limit| u64::try_from(limit).ok());
        let (manifest, changed, too_big) = tokio::task::spawn_blocking(move || {
            let mut captured = fs::capture(&roots, &data, &cancel)?;
            let content_hash = Manifest::content_identity(&captured.entries)?;
            if !force
                && previous.as_ref().is_some_and(|m| {
                    m.content_hash == content_hash && fs::verify(&base, m, &cancel).is_ok()
                })
            {
                return Ok::<_, String>((None, 0, None));
            }
            let total: u64 = captured.entries.iter().map(|e| e.size).sum();
            if game_cap.is_some_and(|limit| total > limit) {
                return Ok((None, 0, Some(total)));
            }
            let manifest = Manifest {
                version: 1,
                id: id(),
                game_id: p.game_id,
                profile_id: p.id,
                created_at: crate::extensions::service::now()
                    .max(previous.as_ref().map_or(0, |m| m.created_at + 1)),
                reason: snapshot_reason,
                parent_id: previous.as_ref().map(|m| m.id.clone()),
                content_hash,
                files: captured.entries.clone(),
            };
            if let Some(cap) = policy.cap_bytes {
                let required = total.saturating_add(json(&manifest)?.len() as u64);
                if fs::storage_bytes(&base, &cancel)?.saturating_add(required) > cap as u64 {
                    return Err("save_local_cap_reached_keep_existing_backups".into());
                }
            }
            let changed = manifest.changed(previous.as_ref());
            captured.publish(&base, &manifest, &cancel)?;
            // Re-enumerate while all original handles are still held. Newly created
            // files or removed directories invalidate this publication (orphan only).
            if fs::capture(&roots, &data, &cancel)?.entries != captured.entries {
                return Err("save_tree_changed_retry".into());
            }
            fs::verify(&base, &manifest, &cancel)?;
            Ok((Some(manifest), changed, None))
        })
        .await
        .map_err(worker)??;
        if let (Some(size), Some(limit)) = (too_big, game_cap) {
            self.store.record_size_skip(profile, size, limit).await?;
            crate::events::notify("saves");
            return Err("save_game_cap_reached".into());
        }
        self.store.clear_size_skip(profile).await?;
        if let Some(m) = manifest {
            self.store.publish(&m, changed).await?;
            let result = BackupResult {
                snapshot_id: Some(m.id.clone()),
                changed_files: changed,
                message: "Snapshot verified and saved locally.".into(),
            };
            // Retention failure never misreports a successfully published snapshot.
            if reason != "pre_restore" && self.retention(profile, &m.id).await.is_err() {
                tracing::warn!(
                    event = "save_retention_pending",
                    "Local save retention needs review"
                );
            }
            Ok(result)
        } else {
            Ok(BackupResult {
                snapshot_id: None,
                changed_files: 0,
                message: "Save content is unchanged; no redundant snapshot created.".into(),
            })
        }
    }
    pub async fn manifest(&self, id: &str) -> Result<Manifest> {
        let s = self.store.snapshot(id).await?;
        let m: Manifest =
            serde_json::from_str(&s.manifest_json).map_err(|_| "save_manifest_corrupt")?;
        m.validate()?;
        Ok(m)
    }
    /// Imports into immutable local history only. Root mappings refer to existing
    /// user-approved roots; a separate confirmed restore is required to apply bytes.
    pub async fn import_verified(
        &self,
        profile: String,
        local_id: String,
        original: Manifest,
        root_map: std::collections::BTreeMap<String, String>,
        content: std::collections::BTreeMap<String, std::fs::File>,
    ) -> Result<String> {
        original.validate()?;
        if !valid_id(&local_id) || root_map.is_empty() || root_map.len() > MAX_ROOTS {
            return Err("save_import_mapping_invalid".into());
        }
        let guard = self.admission().await?;
        let engine = self.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let p = engine.store.profile(&profile).await?;
            let _runtime = engine.runtime_guard(&p.game_id).await?;
            let roots = engine.checked_roots(&profile).await?;
            if root_map.values().collect::<BTreeSet<_>>().len() != root_map.len()
                || root_map
                    .values()
                    .any(|id| !roots.iter().any(|r| &r.id == id))
            {
                return Err("save_import_mapping_invalid".into());
            }
            let mut m = original;
            for entry in &mut m.files {
                entry.root_id = root_map
                    .get(&entry.root_id)
                    .ok_or("save_import_root_unmapped")?
                    .clone();
                let root = roots
                    .iter()
                    .find(|r| r.id == entry.root_id)
                    .ok_or("save_import_root_unmapped")?;
                if root.kind == "file"
                    && Path::new(&root.path).file_name().and_then(|n| n.to_str())
                        != Some(entry.path.as_str())
                {
                    return Err("save_import_file_root_mismatch".into());
                }
            }
            m.id = local_id;
            m.game_id = p.game_id;
            m.profile_id = p.id;
            m.reason = "external".into();
            m.content_hash = Manifest::content_identity(&m.files)?;
            let existing: Option<String> =
                sqlx::query_scalar("SELECT manifest_json FROM save_snapshots WHERE id=?")
                    .bind(&m.id)
                    .fetch_optional(&engine.store.0)
                    .await
                    .map_err(db)?;
            if let Some(existing) = existing {
                let existing: Manifest =
                    serde_json::from_str(&existing).map_err(|_| "save_manifest_corrupt")?;
                if existing.profile_id != m.profile_id || existing.files != m.files {
                    return Err("save_import_identity_collision".into());
                }
                let base = engine.base.clone();
                let cancel = engine.cancel.clone();
                tokio::task::spawn_blocking(move || fs::verify(&base, &existing, &cancel))
                    .await
                    .map_err(worker)??;
                return Ok(m.id);
            }
            let previous = engine.store.latest(&profile).await?;
            m.parent_id = previous.as_ref().map(|s| s.id.clone());
            m.created_at = crate::extensions::service::now().max(
                previous
                    .as_ref()
                    .map_or(0, |s| s.created_at.saturating_add(1)),
            );
            m.validate()?;
            engine.ensure_storage().await?;
            let cap = engine.store.settings().await?.cap_bytes;
            let base = engine.base.clone();
            let cancel = engine.cancel.clone();
            let published = m.clone();
            tokio::task::spawn_blocking(move || {
                let mut captured =
                    fs::Captured::imported(published.files.clone(), content, &cancel)?;
                let required = published
                    .files
                    .iter()
                    .map(|e| e.size)
                    .sum::<u64>()
                    .saturating_add(json(&published)?.len() as u64);
                if cap.is_some_and(|cap| {
                    fs::storage_bytes(&base, &cancel)
                        .map_or(true, |bytes| bytes.saturating_add(required) > cap as u64)
                }) {
                    return Err("save_local_cap_reached_keep_existing_backups".into());
                }
                captured.publish(&base, &published, &cancel)?;
                fs::verify(&base, &published, &cancel)
            })
            .await
            .map_err(worker)??;
            engine.store.publish(&m, m.files.len()).await?;
            Ok(m.id)
        })
        .await
        .map_err(worker)?
    }
    /// Local reuse boundary: immutable content by snapshot/hash, never a caller-supplied path.
    /// No IPC, network or cloud behavior is implied by returning this guarded read handle.
    pub async fn verified_content(&self, snapshot: &str, hash: &str) -> Result<std::fs::File> {
        use std::io::Seek;
        let manifest = self.manifest(snapshot).await?;
        let entry = manifest
            .files
            .iter()
            .find(|e| e.hash == hash)
            .cloned()
            .ok_or("save_content_missing")?;
        let base = self.base.clone();
        let cancel = self.cancel.clone();
        tokio::task::spawn_blocking(move || {
            let directory = base.join(&manifest.id);
            let _guard = fs::guard(&directory)?;
            let mut file = fs::open_read(&directory.join(&entry.hash))?;
            if fs::hash_file(&mut file, entry.size, &cancel)? != entry.hash {
                return Err("save_content_corrupt".into());
            }
            file.rewind().map_err(|_| "save_read_failed")?;
            Ok(file)
        })
        .await
        .map_err(worker)?
    }
    pub async fn verify(&self, id: String) -> Result<()> {
        let _guard = self.admission().await?;
        let _configuration = self.configuration_guard().await?;
        let m = self.manifest(&id).await?;
        let base = self.base.clone();
        let cancel = self.cancel.clone();
        let result = tokio::task::spawn_blocking(move || fs::verify(&base, &m, &cancel))
            .await
            .map_err(worker)?;
        self.store
            .mark(
                &id,
                if result.is_ok() {
                    "available"
                } else {
                    "corrupt"
                },
            )
            .await?;
        result
    }
    pub async fn pin(&self, id: &str, pin: bool) -> Result<()> {
        let _guard = self.admission().await?;
        let _configuration = self.configuration_guard().await?;
        sqlx::query("UPDATE save_snapshots SET pinned=? WHERE id=?")
            .bind(pin)
            .bind(id)
            .execute(&self.store.0)
            .await
            .map_err(db)?;
        Ok(())
    }
    async fn retention(&self, profile: &str, newest: &str) -> Result<()> {
        let settings = self.store.settings().await?;
        let history = self.store.headers(profile).await?;
        let mut days = BTreeSet::new();
        let mut kept = 0;
        let cutoff = crate::extensions::service::now() - settings.daily_days * 86400000;
        for snapshot in history {
            if snapshot.state != "available" {
                continue;
            }
            kept += 1;
            let daily =
                snapshot.created_at >= cutoff && days.insert(snapshot.created_at / 86400000);
            if snapshot.id == newest
                || snapshot.pinned
                || snapshot.reason == "manual"
                || snapshot.reason == "pre_restore"
                || self.store.referenced(&snapshot.id).await?
                || kept <= settings.keep_latest
                || daily
            {
                continue;
            }
            let m = self.manifest(&snapshot.id).await?;
            let base = self.base.clone();
            let cancel = self.cancel.clone();
            tokio::task::spawn_blocking(move || remove_snapshot(&base, &m, &cancel))
                .await
                .map_err(worker)??;
            self.store.mark(&snapshot.id, "pruned").await?;
        }
        Ok(())
    }
    pub async fn restore(&self, snapshot: String, confirmed: bool) -> Result<String> {
        if !confirmed {
            return Err("save_restore_confirmation_required".into());
        }
        let guard = self.admission().await?;
        let engine = self.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let game = engine
                .store
                .profile(&engine.store.snapshot(&snapshot).await?.profile_id)
                .await?
                .game_id;
            let _runtime = engine.runtime_guard(&game).await?;
            engine.restore_inner(&snapshot, None, None).await
        })
        .await
        .map_err(worker)?
    }
    /// `safety` is a `pre_restore` snapshot the caller already took moments ago
    /// under the same guards (a whole-PC restore takes them all first).
    pub(super) async fn restore_inner(
        &self,
        snapshot: &str,
        fail_after: Option<usize>,
        safety: Option<String>,
    ) -> Result<String> {
        let target = self.manifest(snapshot).await?;
        let roots = self.checked_roots(&target.profile_id).await?;
        let base = self.base.clone();
        let m = target.clone();
        let cancel = self.cancel.clone();
        tokio::task::spawn_blocking(move || fs::verify(&base, &m, &cancel))
            .await
            .map_err(worker)??;
        // Mandatory safety snapshot, even for unchanged content. Failure means no restore.
        let safety = match safety {
            Some(safety) => safety,
            None => self
                .backup_inner(&target.profile_id, "pre_restore", true)
                .await?
                .snapshot_id
                .ok_or("save_safety_snapshot_missing")?,
        };
        let before = self.manifest(&safety).await?;
        let journal = restore::Journal::new(id(), &before, &target);
        let job = RestoreJob {
            id: journal.id.clone(),
            profile_id: target.profile_id.clone(),
            snapshot_id: target.id.clone(),
            safety_id: safety,
            created_at: crate::extensions::service::now(),
            state: "prepared".into(),
            journal_json: json(&journal)?,
            error_code: None,
        };
        self.store.job(&job).await?;
        let data = self.data.clone();
        let base = self.base.clone();
        let cancel = self.cancel.clone();
        let preparation = tokio::task::spawn_blocking(move || {
            restore::prepare(&journal, &roots, &data, &base, &target, &cancel)
        })
        .await
        .map_err(worker)?;
        let mut prepared = match preparation {
            Ok(p) => p,
            Err(e) => {
                self.store
                    .job_state(&job.id, "needs_recovery", Some(&e))
                    .await?;
                return Err(e);
            }
        };
        self.store.job_state(&job.id, "applying", None).await?;
        let cancel = self.cancel.clone();
        let (prepared, result) = tokio::task::spawn_blocking(move || {
            let result = prepared.apply(&cancel, fail_after);
            (prepared, result)
        })
        .await
        .map_err(worker)?;
        if let Err(e) = result {
            let rollback = tokio::task::spawn_blocking(move || {
                let mut p = prepared;
                p.rollback()
            })
            .await
            .map_err(worker)?;
            self.store
                .job_state(
                    &job.id,
                    if rollback.is_ok() {
                        "rolled_back"
                    } else {
                        "needs_recovery"
                    },
                    Some(&e),
                )
                .await?;
            return Err(if rollback.is_ok() {
                format!("{e}: originals restored; safety snapshot retained")
            } else {
                "save_restore_needs_recovery_no_further_writes".into()
            });
        }
        // Completion is durable before removing retained originals. On SQL failure,
        // the journal and sibling originals survive for explicit recovery.
        self.store.job_state(&job.id, "completed", None).await?;
        if tokio::task::spawn_blocking(move || prepared.cleanup())
            .await
            .map_err(worker)?
            .is_err()
        {
            self.store
                .job_state(&job.id, "completed", Some("save_cleanup_pending"))
                .await?;
        }
        Ok(job.id)
    }
    pub async fn recover(&self, job_id: String, confirmed: bool) -> Result<()> {
        if !confirmed {
            return Err("save_recovery_confirmation_required".into());
        }
        let guard = self.admission().await?;
        let engine = self.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let job = engine.store.find_job(&job_id).await?;
            let profile = engine.store.profile(&job.profile_id).await?;
            let _runtime = engine.runtime_guard(&profile.game_id).await?;
            if !profile.active {
                return Err("save_profile_revalidation_required".into());
            }
            if job.state == "rolled_back" {
                return Ok(());
            }
            let journal: restore::Journal =
                serde_json::from_str(&job.journal_json).map_err(|_| "invalid_restore_journal")?;
            if journal.id != job.id {
                return Err("invalid_restore_journal".into());
            }
            let roots = engine.store.roots(&job.profile_id).await?;
            let data = engine.data.clone();
            let complete = job.state == "completed";
            let result = tokio::task::spawn_blocking(move || {
                restore::recover(&journal, &roots, &data, complete)
            })
            .await
            .map_err(worker)?;
            match result {
                Ok(()) => {
                    engine
                        .store
                        .job_state(
                            &job.id,
                            if complete { "completed" } else { "rolled_back" },
                            None,
                        )
                        .await
                }
                Err(e) => {
                    engine
                        .store
                        .job_state(
                            &job.id,
                            if complete {
                                "completed"
                            } else {
                                "needs_recovery"
                            },
                            Some(&e),
                        )
                        .await?;
                    Err(e)
                }
            }
        })
        .await
        .map_err(worker)?
    }
    pub async fn post_session(&self, game: &str) -> Result<()> {
        if !self.store.settings().await?.auto_backup {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut failed = false;
        for profile in self
            .store
            .profiles()
            .await?
            .into_iter()
            .filter(|p| p.game_id == game && p.active && p.auto_backup)
        {
            if let Err(code) = self.backup(profile.id, "post_session").await {
                failed = true;
                tracing::warn!(event="save_profile_backup_failed", error_code=%code, "Other save profiles remain eligible");
            }
        }
        if failed {
            Err("save_some_profiles_backup_failed".into())
        } else {
            Ok(())
        }
    }
    pub async fn shutdown(&self) {
        self.cancel.store(true, Ordering::Release);
        let _guard = self.gate.lock().await;
    }
}
/// What a folder nobody approved yet has to pass: it is not one of the big places, and it fits the limits.
fn look(
    path: &Path,
    filters: &Filters,
    places: &Places,
    cap: Option<i64>,
    cancel: &AtomicBool,
) -> Result<fs::Measure> {
    places.check(path)?;
    let found = fs::measure(path, filters, cancel)?;
    match cap.and_then(|cap| u64::try_from(cap).ok()) {
        Some(cap) if found.bytes > cap => Err(format!("save_folder_over_game_cap:{}", found.bytes)),
        _ => Ok(found),
    }
}
fn reject_overlaps(roots: &[Root]) -> Result<()> {
    for (i, a) in roots.iter().enumerate() {
        for b in &roots[i + 1..] {
            let a = a.path.to_lowercase();
            let b = b.path.to_lowercase();
            if a == b || a.starts_with(&format!("{b}\\")) || b.starts_with(&format!("{a}\\")) {
                return Err("save_overlapping_roots".into());
            }
        }
    }
    Ok(())
}
fn remove_snapshot(base: &Path, m: &Manifest, cancel: &AtomicBool) -> Result<()> {
    fs::verify(base, m, cancel)?;
    let _base_guard = fs::guard(base)?;
    let dir = base.join(&m.id);
    let directory_guard = fs::guard(&dir)?;
    let expected: BTreeSet<_> = m
        .files
        .iter()
        .map(|e| e.hash.as_str())
        .chain(Some("manifest.json"))
        .collect();
    let names: Vec<_> = std::fs::read_dir(&dir)
        .map_err(|_| "save_retention_unavailable")?
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(|_| "save_retention_unavailable")?;
    if names.len() != expected.len()
        || names
            .iter()
            .any(|e| e.file_name().to_str().is_none_or(|s| !expected.contains(s)))
    {
        return Err("save_retention_unexpected_content".into());
    }
    let mut files = vec![];
    for entry in names {
        files.push(fs::movable(&entry.path(), false)?);
    }
    for f in files {
        fs::delete_handle(f)?;
    }
    drop(directory_guard);
    std::fs::remove_dir(dir).map_err(|_| "save_retention_cleanup_pending".into())
}
