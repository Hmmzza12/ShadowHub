use super::{
    api::{Output, Request, Response},
    manifest::{Manifest, Package, Permission, MAX_EXTENSIONS, MAX_PACKAGE},
    runtime::{supervised, WorkerRequest},
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Mutex, Semaphore};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionRecord {
    pub id: String,
    pub manifest_json: String,
    pub package_hash: String,
    pub enabled: bool,
    pub grants_json: String,
    pub settings_json: String,
    pub generation: i64,
    pub failures: i64,
    pub status: String,
    pub error_code: Option<String>,
    pub updated_at: i64,
}
impl ExtensionRecord {
    pub fn manifest(&self) -> Result<Manifest, String> {
        let manifest: Manifest =
            serde_json::from_str(&self.manifest_json).map_err(|_| "invalid_manifest")?;
        manifest.validate()?;
        if self.id != manifest.id
            || self.package_hash.len() != 64
            || !self
                .package_hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("invalid_identity".into());
        }
        Ok(manifest)
    }
    pub fn grants(&self) -> Result<BTreeSet<Permission>, String> {
        serde_json::from_str(&self.grants_json).map_err(|_| "invalid_grants".into())
    }
    pub fn validate(&self) -> Result<(), String> {
        let manifest = self.manifest()?;
        if self.manifest_json.len() > 32768
            || self.grants_json.len() > 1024
            || self.settings_json.len() > 32768
            || !self.grants()?.is_subset(&manifest.permissions)
            || self.generation <= 0
            || !(0..=3).contains(&self.failures)
            || !matches!(
                self.status.as_str(),
                "disabled" | "ready" | "invalid" | "quarantined" | "restored"
            )
            || self.updated_at < 0
            || self.error_code.as_ref().is_some_and(|s| {
                s.len() > 80 || !s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            })
        {
            return Err("invalid_extension_record".into());
        }
        manifest.validate_settings(
            &serde_json::from_str(&self.settings_json).map_err(|_| "invalid_settings")?,
        )
    }
}

#[derive(Clone)]
pub struct ExtensionService {
    inner: Arc<Inner>,
}
struct Inner {
    pool: SqlitePool,
    root: PathBuf,
    executable: PathBuf,
    slots: Arc<Semaphore>,
    active: Mutex<BTreeMap<String, Arc<AtomicBool>>>,
    stopping: AtomicBool,
}
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
pub fn reject_links(path: &Path) -> Result<(), String> {
    for parent in path.ancestors() {
        if parent.as_os_str().is_empty() {
            continue;
        }
        let metadata = std::fs::symlink_metadata(parent).map_err(|_| "path_unavailable")?;
        if metadata.file_type().is_symlink() {
            return Err("linked_path_denied".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err("linked_path_denied".into());
            }
        }
    }
    Ok(())
}
fn read_bounded(path: &Path) -> Result<Vec<u8>, String> {
    reject_links(path)?;
    let file = std::fs::File::open(path).map_err(|_| "package_unavailable")?;
    if !file
        .metadata()
        .map_err(|_| "package_unavailable")?
        .is_file()
    {
        return Err("package_not_regular".into());
    }
    let mut bytes = Vec::new();
    file.take((MAX_PACKAGE + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "package_read")?;
    if bytes.len() > MAX_PACKAGE {
        return Err("package_limit".into());
    }
    Ok(bytes)
}
impl ExtensionService {
    pub fn new(pool: SqlitePool, data_root: &Path, executable: PathBuf) -> Self {
        Self {
            inner: Arc::new(Inner {
                pool,
                root: data_root.join("extensions"),
                executable,
                slots: Arc::new(Semaphore::new(2)),
                active: Mutex::new(BTreeMap::new()),
                stopping: AtomicBool::new(false),
            }),
        }
    }
    pub async fn list(&self) -> Result<Vec<ExtensionRecord>, String> {
        sqlx::query_as("SELECT * FROM extension_settings ORDER BY id LIMIT 33")
            .fetch_all(&self.inner.pool)
            .await
            .map_err(|_| "extension_database".into())
    }
    pub(crate) async fn record(&self, id: &str) -> Result<ExtensionRecord, String> {
        sqlx::query_as("SELECT * FROM extension_settings WHERE id=?")
            .bind(id)
            .fetch_optional(&self.inner.pool)
            .await
            .map_err(|_| "extension_database")?
            .ok_or("extension_missing".into())
    }
    fn package_path(&self, record: &ExtensionRecord) -> Result<PathBuf, String> {
        record.validate()?;
        Ok(self
            .inner
            .root
            .join(&record.package_hash)
            .join("package.shadowext"))
    }
    fn load_package(&self, record: &ExtensionRecord) -> Result<Vec<u8>, String> {
        let bytes = read_bounded(&self.package_path(record)?)?;
        let (package, wasm, hash) = Package::parse(&bytes)?;
        if hash != record.package_hash
            || serde_json::to_string(&package.manifest).map_err(|_| "invalid_manifest")?
                != record.manifest_json
        {
            return Err("package_changed".into());
        }
        Ok(wasm)
    }
    pub async fn install(
        &self,
        path: PathBuf,
        replace_id: Option<String>,
    ) -> Result<ExtensionRecord, String> {
        if !path.is_absolute() {
            return Err("absolute_package_path_required".into());
        }
        let bytes = tokio::task::spawn_blocking(move || read_bounded(&path))
            .await
            .map_err(|_| "package_worker")??;
        let (package, wasm, hash) = Package::parse(&bytes)?;
        let executable = self.inner.executable.clone();
        let permit = self
            .inner
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| "extension_busy")?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            supervised(
                &executable,
                WorkerRequest {
                    wasm: STANDARD.encode(wasm),
                    input: "{}".into(),
                    validate_only: true,
                },
                Arc::new(AtomicBool::new(false)),
            )
        })
        .await
        .map_err(|_| "worker_failed")??;
        let active = self.inner.active.lock().await;
        let existing = self.list().await?;
        if replace_id
            .as_deref()
            .is_some_and(|id| id != package.manifest.id)
        {
            return Err("update_identity_mismatch".into());
        }
        if replace_id.is_none() && existing.iter().any(|e| e.id == package.manifest.id) {
            return Err("duplicate_extension".into());
        }
        if replace_id.is_some() && !existing.iter().any(|e| e.id == package.manifest.id) {
            return Err("update_target_missing".into());
        }
        if replace_id.is_none() && existing.len() >= MAX_EXTENSIONS {
            return Err("extension_limit".into());
        }
        if self.inner.stopping.load(Ordering::Acquire) {
            return Err("shutting_down".into());
        }
        reject_links(self.inner.root.parent().ok_or("extension_directory")?)?;
        match std::fs::create_dir(&self.inner.root) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("extension_directory".into()),
        }
        reject_links(&self.inner.root)?;
        let stage = self
            .inner
            .root
            .join(format!("stage-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&stage).map_err(|_| "extension_staging")?;
        let staged = stage.join("package.shadowext");
        let publish = || -> Result<(), String> {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&staged)
                .map_err(|_| "extension_staging")?;
            file.write_all(&bytes)
                .and_then(|_| file.sync_all())
                .map_err(|_| "extension_staging")?;
            drop(file); // Windows cannot rename the containing directory with this handle open.
            let target = self.inner.root.join(&hash);
            if target.exists() {
                if read_bounded(&target.join("package.shadowext"))? != bytes {
                    return Err("package_changed".into());
                }
            } else {
                std::fs::rename(&stage, target).map_err(|_| "extension_publish")?;
            }
            Ok(())
        };
        let result = publish();
        // Only our uniquely created staging leaf, never a user-supplied path.
        let _ = std::fs::remove_file(&staged);
        let _ = std::fs::remove_dir(&stage);
        result?;
        if let Some(cancel) = active.get(&package.manifest.id) {
            cancel.store(true, Ordering::Release);
        }
        let manifest = serde_json::to_string(&package.manifest).map_err(|_| "invalid_manifest")?;
        sqlx::query("INSERT INTO extension_settings(id,manifest_json,package_hash,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET manifest_json=excluded.manifest_json,package_hash=excluded.package_hash,enabled=0,grants_json='[]',settings_json='{}',generation=generation+1,failures=0,status='disabled',error_code=NULL,updated_at=excluded.updated_at")
            .bind(&package.manifest.id).bind(manifest).bind(hash).bind(now()).execute(&self.inner.pool).await.map_err(|_| "extension_database")?;
        self.record(&package.manifest.id).await
    }
    pub async fn configure(
        &self,
        id: &str,
        grants: BTreeSet<Permission>,
        settings: BTreeMap<String, String>,
        enabled: bool,
        confirmed: bool,
    ) -> Result<(), String> {
        let active = self.inner.active.lock().await;
        let record = self.record(id).await?;
        let manifest = record.manifest()?;
        if !grants.is_subset(&manifest.permissions) {
            return Err("undeclared_permission".into());
        }
        if !grants.is_subset(&record.grants()?) && !confirmed {
            return Err("permission_confirmation_required".into());
        }
        manifest.validate_settings(&settings)?;
        if enabled {
            self.load_package(&record)?;
            if !manifest.permissions.is_subset(&grants) {
                return Err("required_permissions_missing".into());
            }
        }
        if let Some(cancel) = active.get(id) {
            cancel.store(true, Ordering::Release);
        }
        sqlx::query("UPDATE extension_settings SET enabled=?,grants_json=?,settings_json=?,generation=generation+1,failures=0,status=?,error_code=NULL,updated_at=? WHERE id=?")
            .bind(enabled).bind(serde_json::to_string(&grants).map_err(|_| "invalid_grants")?).bind(serde_json::to_string(&settings).map_err(|_| "invalid_settings")?)
            .bind(if enabled { "ready" } else { "disabled" }).bind(now()).bind(id).execute(&self.inner.pool).await.map_err(|_| "extension_database")?;
        Ok(())
    }
    pub async fn remove(&self, id: &str) -> Result<(), String> {
        let active = self.inner.active.lock().await;
        if let Some(cancel) = active.get(id) {
            cancel.store(true, Ordering::Release);
        }
        sqlx::query("DELETE FROM extension_settings WHERE id=?")
            .bind(id)
            .execute(&self.inner.pool)
            .await
            .map_err(|_| "extension_database")?;
        // Imported data is deliberately retained. Inert content-addressed packages
        // may be reused on reinstall; no untrusted recursive deletion.
        Ok(())
    }
    pub async fn availability(&self, id: &str) -> Result<(), String> {
        let record = self.record(id).await?;
        if !record.enabled || record.failures >= 3 {
            return Err("extension_disabled_or_quarantined".into());
        }
        let manifest = record.manifest()?;
        if !manifest.permissions.is_subset(&record.grants()?) {
            return Err("permission_revoked".into());
        }
        self.load_package(&record).map(|_| ())
    }
    pub async fn execute(
        &self,
        id: &str,
        expected_hash: &str,
        request: Request,
    ) -> Result<Output, String> {
        // Dropping a caller future must not strand a worker or its active entry.
        let service = self.clone();
        let id = id.to_owned();
        let hash = expected_hash.to_owned();
        tokio::spawn(async move { service.execute_inner(&id, &hash, request).await })
            .await
            .map_err(|_| "worker_failed".to_owned())?
    }
    async fn execute_inner(
        &self,
        id: &str,
        expected_hash: &str,
        request: Request,
    ) -> Result<Output, String> {
        let permit = self
            .inner
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| "extension_busy")?;
        let record;
        let cancel = Arc::new(AtomicBool::new(false));
        let wasm;
        let input;
        {
            let mut active = self.inner.active.lock().await;
            if self.inner.stopping.load(Ordering::Acquire) {
                return Err("shutting_down".into());
            }
            if active.contains_key(id) {
                return Err("extension_busy".into());
            }
            record = self.record(id).await?;
            let grants = record.grants()?;
            if !record.enabled
                || !record.manifest()?.permissions.is_subset(&grants)
                || record.failures >= 3
                || !grants.contains(&request.permission())
                || (request.reveals_selection() && !grants.contains(&Permission::SelectedGame))
            {
                return Err("permission_denied_or_disabled".into());
            }
            if record.package_hash != expected_hash {
                return Err("restart_required".into());
            }
            let settings: serde_json::Value = if grants.contains(&Permission::Storage) {
                serde_json::from_str(&record.settings_json).map_err(|_| "invalid_settings")?
            } else {
                serde_json::json!({})
            };
            input = serde_json::to_string(
                &serde_json::json!({"apiVersion":1,"request":request,"settings":settings}),
            )
            .map_err(|_| "invalid_input")?;
            if input.len() > super::runtime::MAX_INPUT {
                return Err("input_limit".into());
            }
            wasm = self.load_package(&record)?;
            active.insert(id.to_owned(), cancel.clone());
        }
        let executable = self.inner.executable.clone();
        let worker_cancel = cancel.clone();
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            supervised(
                &executable,
                WorkerRequest {
                    wasm: STANDARD.encode(wasm),
                    input,
                    validate_only: false,
                },
                worker_cancel,
            )
        })
        .await
        .map_err(|_| "worker_failed".to_owned())
        .and_then(|r| r)
        .and_then(|value| {
            let response: Response =
                serde_json::from_str(&value).map_err(|_| "invalid_provider_output")?;
            response.validate(&request, &record.manifest()?)?;
            Ok(response)
        });
        let mut active = self.inner.active.lock().await;
        active.remove(id);
        let current = self.record(id).await?;
        if cancel.load(Ordering::Acquire)
            || current.generation != record.generation
            || !current.enabled
        {
            return Err("execution_revoked".into());
        }
        match result {
            Ok(response) => {
                let settings = response
                    .settings
                    .map(|s| serde_json::to_string(&s))
                    .transpose()
                    .map_err(|_| "invalid_settings")?;
                sqlx::query("UPDATE extension_settings SET failures=0,error_code=NULL,settings_json=COALESCE(?,settings_json) WHERE id=?")
                    .bind(settings)
                    .bind(id)
                    .execute(&self.inner.pool)
                    .await
                    .map_err(|_| "extension_database")?;
                Ok(response.result)
            }
            Err(code) => {
                sqlx::query("UPDATE extension_settings SET failures=MIN(3,failures+1),enabled=CASE WHEN failures>=2 THEN 0 ELSE enabled END,status=CASE WHEN failures>=2 THEN 'quarantined' ELSE status END,error_code=? WHERE id=?")
                    .bind(&code).bind(id).execute(&self.inner.pool).await.map_err(|_| "extension_database")?;
                tracing::warn!(event="extension_execution_failed",code=%code,"Extension failed without affecting built-in services");
                Err(code)
            }
        }
    }
    pub async fn cancel(&self, id: &str) {
        if let Some(cancel) = self.inner.active.lock().await.get(id) {
            cancel.store(true, Ordering::Release);
        }
    }
    pub async fn is_active(&self, id: &str) -> bool {
        self.inner.active.lock().await.contains_key(id)
    }
    pub async fn shutdown(&self) {
        self.inner.stopping.store(true, Ordering::Release);
        for cancel in self.inner.active.lock().await.values() {
            cancel.store(true, Ordering::Release);
        }
        // Workers retain permits until killed/reaped. Closing never strands pipes.
        if let Ok(permit) = self.inner.slots.acquire_many(2).await {
            drop(permit);
        }
        while !self.inner.active.lock().await.is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }
}
