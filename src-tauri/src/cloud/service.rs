use super::{
    crypto::Key,
    model::*,
    transport::{Remote, Result},
};
use crate::{
    edition::{Edition, CLOUD_CLOSED},
    infrastructure::{
        credentials::{CredentialStore, StoredCredential},
        diagnostics::identity_flow_failed,
    },
    saves::{
        model::{id, valid_id, MAX_ROOTS},
        service::SaveEngine,
    },
};
use reqwest::Method;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::sync::Mutex;

#[derive(Clone)]
pub struct CloudService {
    pub(crate) pool: sqlx::SqlitePool,
    pub(crate) saves: SaveEngine,
    pub(crate) data: PathBuf,
    pub(crate) credentials: Arc<dyn CredentialStore>,
    pub(crate) identity: Arc<Mutex<super::identity::Runtime>>,
    pub(crate) gate: Arc<Mutex<()>>,
    pub(crate) cancel: Arc<AtomicBool>,
    /// Applies synced artwork choices and matches on this PC (they need the network).
    pub(crate) metadata: Option<crate::application::metadata_service::MetadataService>,
    /// The beta closes every path that could reach the Cloud Worker, sign-in or Paddle.
    pub(crate) edition: Edition,
}
pub(crate) fn db(_: sqlx::Error) -> String {
    "cloud_database_failed".into()
}
pub(crate) fn now() -> i64 {
    crate::extensions::service::now()
}
impl CloudService {
    pub fn new(
        pool: sqlx::SqlitePool,
        saves: SaveEngine,
        data: &Path,
        credentials: Arc<dyn CredentialStore>,
    ) -> Self {
        Self {
            pool,
            saves,
            data: data.into(),
            credentials,
            identity: Arc::new(Mutex::new(super::identity::Runtime::default())),
            gate: Arc::new(Mutex::new(())),
            cancel: Arc::new(AtomicBool::new(false)),
            metadata: None,
            edition: Edition::Standard,
        }
    }
    pub fn with_edition(mut self, edition: Edition) -> Self {
        self.edition = edition;
        self
    }
    /// Every path that could touch the network starts here: the beta refuses before any
    /// connection, credential or request exists.
    pub(crate) fn require_cloud(&self) -> Result<()> {
        if self.edition.cloud_enabled() {
            Ok(())
        } else {
            Err(CLOUD_CLOSED.into())
        }
    }
    pub fn with_metadata(
        mut self,
        metadata: crate::application::metadata_service::MetadataService,
    ) -> Self {
        self.metadata = Some(metadata);
        self
    }
    pub async fn account(&self) -> Result<Option<AccountBinding>> {
        sqlx::query_as("SELECT endpoint,account_id,device_id,credential_ref,recovery_confirmed FROM cloud_account WHERE singleton=1").fetch_optional(&self.pool).await.map_err(db)
    }
    pub(crate) fn load(&self, account: &AccountBinding) -> Result<Credentials> {
        let stored = self
            .credentials
            .load(&account.credential_ref)
            .map_err(|_| "cloud_keychain_unavailable")?
            .ok_or("cloud_authentication_required")?;
        serde_json::from_str(stored.secret()).map_err(|_| "cloud_keychain_invalid".into())
    }
    pub(crate) fn store(&self, account: &AccountBinding, value: &Credentials) -> Result<()> {
        let encoded = zeroize::Zeroizing::new(
            if value.identity_managed {
                serde_json::to_string(&json!({"identity_managed":true,"token":"identity-managed","key":value.key,"pending_recovery":value.pending_recovery,"pending_wrapper":value.pending_wrapper}))
            }else{serde_json::to_string(value)}.map_err(|_| "cloud_encoding_failed")?,
        );
        self.credentials
            .save(
                &account.credential_ref,
                &StoredCredential::new(&account.account_id, encoded.as_str()),
            )
            .map_err(|_| "cloud_keychain_unavailable".into())
    }
    pub(crate) async fn connection(&self) -> Result<(AccountBinding, Credentials, Remote)> {
        self.require_cloud()?;
        let account = self.account().await?.ok_or("cloud_not_connected")?;
        let mut credentials = self.load(&account)?;
        let remote = self.identity_connection(&account, &mut credentials).await?;
        Ok((account, credentials, remote))
    }
    pub async fn view(&self) -> Result<View> {
        let bindings: Vec<Binding> =
            sqlx::query_as("SELECT * FROM cloud_bindings ORDER BY profile_id")
                .fetch_all(&self.pool)
                .await
                .map_err(db)?;
        let mut local_heads = BTreeMap::new();
        for binding in &bindings {
            local_heads.insert(
                binding.profile_id.clone(),
                self.observed_latest(&binding.profile_id)
                    .await?
                    .map(|s| s.id),
            );
        }
        let mut account = self.account().await?;
        if let Some(account) = &mut account {
            account.recovery_confirmed &= self.load(account).is_ok_and(|c| c.key.is_some());
        }
        Ok(View {
            account,
            bindings,
            local_heads,
            busy: self.gate.try_lock().is_err(),
            production_ready: false,
        })
    }
    pub async fn sign_in_fixture(
        &self,
        endpoint: &str,
        fixture: &str,
        device_name: &str,
        confirmed_synthetic: bool,
    ) -> Result<()> {
        self.require_cloud()?;
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        if !confirmed_synthetic {
            return Err("cloud_synthetic_confirmation_required".into());
        }
        let remote = Remote::new(endpoint, Arc::new(AtomicBool::new(false)))?;
        if !remote.loopback() {
            return Err("cloud_production_identity_not_configured".into());
        }
        let existing = self.account().await?;
        if existing.as_ref().is_some_and(|a| a.endpoint != endpoint) {
            return Err("cloud_disconnect_before_switching_account".into());
        }
        let device = existing.as_ref().map_or_else(id, |a| a.device_id.clone());
        let login: Login = remote.json(Method::POST, "/dev/login", None, Some(&json!({"proof":fixture,"deviceId":device,"deviceName":device_name,"platform":"windows"}))).await?;
        if !valid_id(&login.account_id) || login.device_id != device {
            return Err("cloud_invalid_response".into());
        }
        if existing
            .as_ref()
            .is_some_and(|a| a.account_id != login.account_id)
        {
            return Err("cloud_disconnect_before_switching_account".into());
        }
        let account = AccountBinding {
            endpoint: endpoint.into(),
            account_id: login.account_id,
            device_id: device,
            credential_ref: existing.as_ref().map_or_else(
                || format!("SHADOW-HUB/cloud/{}", id()),
                |a| a.credential_ref.clone(),
            ),
            recovery_confirmed: existing.as_ref().is_some_and(|a| a.recovery_confirmed),
        };
        let mut previous =
            existing
                .as_ref()
                .and_then(|a| self.load(a).ok())
                .unwrap_or(Credentials {
                    identity_managed: false,
                    token: String::new(),
                    key: None,
                    pending_recovery: None,
                    pending_wrapper: None,
                });
        previous.token = login.token;
        self.store(&account, &previous)?;
        sqlx::query("INSERT INTO cloud_account(singleton,endpoint,account_id,device_id,credential_ref,recovery_confirmed,created_at) VALUES(1,?,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET credential_ref=excluded.credential_ref").bind(&account.endpoint).bind(&account.account_id).bind(&account.device_id).bind(&account.credential_ref).bind(account.recovery_confirmed).bind(now()).execute(&self.pool).await.map_err(db)?;
        Ok(())
    }
    pub async fn status(&self) -> Result<RemoteAccount> {
        let (_, credentials, remote) = self.connection().await?;
        remote
            .json(
                Method::GET,
                "/v1/account",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await
    }
    pub async fn devices(&self) -> Result<Value> {
        let (_, credentials, remote) = self.connection().await?;
        remote
            .json(
                Method::GET,
                "/v1/devices",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await
    }
    pub async fn setup_recovery(&self) -> Result<String> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let (account, mut credentials, remote) = self.connection().await?;
        let status: RemoteAccount = remote
            .json(
                Method::GET,
                "/v1/key",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await?;
        if let Some(wrapped) = &status.wrapped_key {
            if credentials.pending_wrapper.as_ref() == Some(wrapped) {
                return credentials
                    .pending_recovery
                    .clone()
                    .ok_or("cloud_use_existing_recovery_key".into());
            }
            return Err("cloud_use_existing_recovery_key".into());
        }
        if let (Some(wrapped), Some(recovery)) =
            (&credentials.pending_wrapper, &credentials.pending_recovery)
        {
            let _: Value = remote
                .json(
                    Method::POST,
                    "/v1/key",
                    Some(&credentials.token),
                    Some(&json!({"wrappedKey":wrapped})),
                )
                .await?;
            return Ok(recovery.clone());
        }
        let key = Key::generate()?;
        let recovery = Key::generate()?;
        let wrapped = key.wrap(&account.account_id, &recovery)?;
        // Save the local data key before publishing its wrapper. Neither is logged.
        credentials.key = Some(key.encode_for_secure_store().to_string());
        credentials.pending_recovery = Some(recovery.encode_for_secure_store().to_string());
        credentials.pending_wrapper = Some(wrapped.clone());
        self.store(&account, &credentials)?;
        let _: Value = remote
            .json(
                Method::POST,
                "/v1/key",
                Some(&credentials.token),
                Some(&json!({"wrappedKey":wrapped})),
            )
            .await?;
        Ok(recovery.encode_for_secure_store().to_string())
    }
    pub async fn confirm_recovery(&self, saved: bool) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        if !saved {
            return Err("cloud_recovery_confirmation_required".into());
        }
        let (account, mut credentials, remote) = self.connection().await?;
        Key::decode(credentials.key.as_deref().ok_or("cloud_key_locked")?)?;
        let status: RemoteAccount = remote
            .json(
                Method::GET,
                "/v1/key",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await?;
        if !account.recovery_confirmed
            && (credentials.pending_wrapper.is_none()
                || status.wrapped_key != credentials.pending_wrapper)
        {
            return Err("cloud_recovery_confirmation_required".into());
        }
        sqlx::query("UPDATE cloud_account SET recovery_confirmed=1 WHERE account_id=?")
            .bind(&account.account_id)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        credentials.pending_recovery = None;
        credentials.pending_wrapper = None;
        self.store(&account, &credentials)?;
        Ok(())
    }
    pub async fn recover_key(&self, recovery: &str) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let (account, mut credentials, remote) = self.connection().await?;
        let status: RemoteAccount = remote
            .json(
                Method::GET,
                "/v1/key",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await?;
        let key = Key::recover(
            &account.account_id,
            status
                .wrapped_key
                .as_deref()
                .ok_or("cloud_key_not_initialized")?,
            &Key::decode(recovery)?,
        )?;
        credentials.key = Some(key.encode_for_secure_store().to_string());
        credentials.pending_recovery = None;
        credentials.pending_wrapper = None;
        self.store(&account, &credentials)?;
        sqlx::query("UPDATE cloud_account SET recovery_confirmed=1 WHERE account_id=?")
            .bind(account.account_id)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        Ok(())
    }
    /// Logs a failure with its stage and code only, never the device ID.
    pub async fn revoke_device(&self, device: &str, confirmed: bool) -> Result<()> {
        self.revoke_remote_device(device, confirmed)
            .await
            .inspect_err(|error| identity_flow_failed("revoke_device", error))
    }
    async fn revoke_remote_device(&self, device: &str, confirmed: bool) -> Result<()> {
        if !confirmed || !valid_id(device) {
            return Err("cloud_confirmation_required".into());
        }
        let (_, credentials, remote) = self.connection().await?;
        let _: Value = remote
            .json(
                Method::POST,
                &format!("/v1/devices/{device}/revoke"),
                Some(&credentials.token),
                Some(&json!({"confirm":true})),
            )
            .await?;
        Ok(())
    }
    pub async fn delete_account(&self, confirmed: bool) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        let (_, credentials, remote) = self.connection().await?;
        let _: Value = remote
            .json(
                Method::POST,
                "/v1/account/delete",
                Some(&credentials.token),
                Some(&json!({"confirm":true})),
            )
            .await?;
        self.disconnect_inner().await
    }
    /// Logs a failure, including an unconfirmed remote logout, with its stage and code only.
    pub async fn sign_out(&self, confirmed: bool) -> Result<()> {
        self.sign_out_and_disconnect(confirmed)
            .await
            .inspect_err(|error| identity_flow_failed("sign_out", error))
    }
    async fn sign_out_and_disconnect(&self, confirmed: bool) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        let mut remote_confirmed = false;
        if let Ok((_, credentials, remote)) = self.connection().await {
            let revoked: Result<Value> = remote
                .json(
                    Method::POST,
                    "/v1/session/revoke",
                    Some(&credentials.token),
                    None::<&Value>,
                )
                .await;
            remote_confirmed = revoked.is_ok();
        }
        let provider_confirmed = self.logout_provider().await.is_ok();
        self.disconnect_inner().await?;
        if !remote_confirmed || !provider_confirmed {
            return Err("auth_logout_remote_unconfirmed".into());
        }
        Ok(())
    }
    pub(crate) async fn disconnect_inner(&self) -> Result<()> {
        let jobs: Vec<String> = sqlx::query_scalar("SELECT id FROM cloud_jobs")
            .fetch_all(&self.pool)
            .await
            .map_err(db)?;
        for job in jobs {
            let path = super::transfer::stage(&self.data, &job)?;
            super::transfer::cleanup(&path)?;
        }
        let account = self.account().await?;
        if let Some(account) = account {
            self.clear_identity(&account).await?;
            self.credentials
                .remove(&account.credential_ref)
                .map_err(|_| "cloud_keychain_unavailable")?;
        }
        let mut tx = self.pool.begin().await.map_err(db)?;
        for sql in [
            "DELETE FROM cloud_imports",
            "DELETE FROM cloud_jobs",
            "DELETE FROM cloud_bindings",
            "DELETE FROM cloud_account",
        ] {
            sqlx::query(sql).execute(&mut *tx).await.map_err(db)?;
        }
        tx.commit().await.map_err(db)
    }
    pub async fn remote_profiles(&self) -> Result<Value> {
        let (_, credentials, remote) = self.connection().await?;
        remote
            .json(
                Method::GET,
                "/v1/profiles",
                Some(&credentials.token),
                None::<&Value>,
            )
            .await
    }
    pub async fn inspect_remote_profile(&self, profile: &str) -> Result<Inspection> {
        if !valid_id(profile) {
            return Err("cloud_invalid_profile".into());
        }
        let (account, credentials, remote) = self.connection().await?;
        let key = Key::decode(credentials.key.as_deref().ok_or("cloud_key_locked")?)?;
        let history: History = remote
            .json(
                Method::GET,
                &format!("/v1/profiles/{profile}/history"),
                Some(&credentials.token),
                None::<&Value>,
            )
            .await?;
        let snapshot = history.head_snapshot.ok_or("cloud_remote_unavailable")?;
        let descriptor = self
            .descriptor(&snapshot, &account, &credentials, &remote, &key)
            .await?;
        if descriptor.manifest.profile_id != profile {
            return Err("cloud_profile_mismatch".into());
        }
        Ok(Inspection {
            manifest: descriptor.manifest,
            roots: descriptor.roots,
        })
    }
    /// Applies the plan's history window now, including history kept after a downgrade.
    pub async fn trim_history(&self, confirmed: bool) -> Result<()> {
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        let (_, credentials, remote) = self.connection().await?;
        let _: Value = remote
            .json(
                Method::POST,
                "/v1/retention",
                Some(&credentials.token),
                Some(&json!({"confirm":true})),
            )
            .await?;
        Ok(())
    }
    pub async fn import_history(
        &self,
        profile: String,
        snapshot: String,
        confirmed: bool,
    ) -> Result<()> {
        if !confirmed || !valid_id(&snapshot) {
            return Err("cloud_confirmation_required".into());
        }
        let guard = self
            .gate
            .clone()
            .try_lock_owned()
            .map_err(|_| "cloud_busy")?;
        self.cancel.store(false, Ordering::Release);
        let service = self.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let binding = service.binding(&profile).await?;
            let (account, credentials, _) = service.connection().await?;
            if !account.recovery_confirmed {
                return Err("cloud_recovery_confirmation_required".into());
            }
            let remote = Remote::new(&account.endpoint, service.cancel.clone())?;
            let key = Key::decode(credentials.key.as_deref().ok_or("cloud_key_locked")?)?;
            let version: RemoteSnapshot = remote
                .json(
                    Method::GET,
                    &format!(
                        "/v1/profiles/{}/snapshots/{snapshot}",
                        binding.remote_profile_id
                    ),
                    Some(&credentials.token),
                    None::<&Value>,
                )
                .await?;
            let job = Job {
                profile_id: profile,
                id: id(),
                action: "sync".into(),
                review_local_id: None,
                review_remote_id: None,
                attempts: 0,
                transfer_json: None,
            };
            let result = service
                .download(
                    &version,
                    &binding,
                    &job,
                    &account,
                    &credentials,
                    &remote,
                    &key,
                )
                .await;
            let path = super::transfer::stage(&service.data, &job.id)?;
            // History imports never apply live files or acknowledge sync heads.
            let cleanup = super::transfer::cleanup(&path);
            result?;
            cleanup?;
            Ok(())
        })
        .await
        .map_err(|_| "cloud_worker_failed")?
    }
    pub async fn fixture_entitlement(&self, confirmed: bool) -> Result<()> {
        if !confirmed {
            return Err("cloud_synthetic_confirmation_required".into());
        }
        let (_, credentials, remote) = self.connection().await?;
        if !remote.loopback() {
            return Err("cloud_production_billing_not_configured".into());
        }
        let _:Value=remote.json(Method::POST,"/dev/entitlement",Some(&credentials.token),Some(&json!({"version":now(),"state":"active","periodEnd":now()+86_400_000,"quota":100*1024*1024}))).await?;
        Ok(())
    }
    pub async fn bind_profile(
        &self,
        local: &str,
        remote_id: Option<&str>,
        mapping: BTreeMap<String, String>,
        enabled: bool,
        confirmed: bool,
    ) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        if !confirmed {
            return Err("cloud_root_mapping_confirmation_required".into());
        }
        let (account, credentials, remote) = self.connection().await?;
        if !account.recovery_confirmed {
            return Err("cloud_recovery_confirmation_required".into());
        }
        let profile = self.saves.store.profile(local).await?;
        if !profile.active {
            return Err("save_profile_revalidation_required".into());
        }
        let roots = self.saves.store.roots(local).await?;
        let new = remote_id.is_none();
        let remote_id = remote_id.map(str::to_owned).unwrap_or_else(id);
        let mapping = if new {
            roots.iter().map(|r| (id(), r.id.clone())).collect()
        } else {
            mapping
        };
        if !valid_id(&remote_id)
            || mapping.is_empty()
            || mapping.len() > MAX_ROOTS
            || mapping.keys().any(|k| !valid_id(k))
            || mapping.values().any(|v| !roots.iter().any(|r| &r.id == v))
            || mapping
                .values()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != mapping.len()
        {
            return Err("cloud_root_mapping_invalid".into());
        }
        let exists: i64 =
            sqlx::query_scalar("SELECT count(*) FROM cloud_bindings WHERE profile_id=?")
                .bind(local)
                .fetch_one(&self.pool)
                .await
                .map_err(db)?;
        if exists != 0 {
            return Err("cloud_profile_already_bound".into());
        }
        if new {
            let _: Value = remote
                .json(
                    Method::POST,
                    "/v1/profiles",
                    Some(&credentials.token),
                    Some(&json!({"id":remote_id})),
                )
                .await?;
        } else {
            let _: History = remote
                .json(
                    Method::GET,
                    &format!("/v1/profiles/{remote_id}/history"),
                    Some(&credentials.token),
                    None::<&Value>,
                )
                .await?;
        }
        sqlx::query("INSERT INTO cloud_bindings(profile_id,remote_profile_id,root_map_json,enabled) VALUES(?,?,?,?)").bind(local).bind(remote_id).bind(serde_json::to_string(&mapping).map_err(|_| "cloud_encoding_failed")?).bind(enabled).execute(&self.pool).await.map_err(db)?;
        Ok(())
    }
    pub async fn toggle(&self, profile: &str, enabled: bool) -> Result<()> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        sqlx::query("UPDATE cloud_bindings SET enabled=? WHERE profile_id=?")
            .bind(enabled)
            .bind(profile)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        Ok(())
    }
    pub async fn history(&self, profile: &str) -> Result<History> {
        self.history_page(profile, None).await
    }
    pub async fn history_page(&self, profile: &str, before: Option<&str>) -> Result<History> {
        if before.is_some_and(|id| !valid_id(id)) {
            return Err("cloud_invalid_history_cursor".into());
        }
        let binding = self.binding(profile).await?;
        let (_, credentials, remote) = self.connection().await?;
        let cursor = before.map(|id| format!("?before={id}")).unwrap_or_default();
        remote
            .json(
                Method::GET,
                &format!("/v1/profiles/{}/history{cursor}", binding.remote_profile_id),
                Some(&credentials.token),
                None::<&Value>,
            )
            .await
    }
    pub(crate) async fn binding(&self, profile: &str) -> Result<Binding> {
        sqlx::query_as("SELECT * FROM cloud_bindings WHERE profile_id=?")
            .bind(profile)
            .fetch_one(&self.pool)
            .await
            .map_err(db)
    }
    pub(crate) async fn observed_latest(
        &self,
        profile: &str,
    ) -> Result<Option<crate::saves::model::Snapshot>> {
        sqlx::query_as("SELECT s.* FROM save_snapshots s WHERE profile_id=? AND state!='pruned' AND NOT EXISTS(SELECT 1 FROM cloud_imports c WHERE c.local_snapshot_id=s.id) ORDER BY created_at DESC,id DESC LIMIT 1").bind(profile).fetch_optional(&self.pool).await.map_err(db)
    }
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }
    pub async fn shutdown(&self) {
        self.cancel();
        let _guard = self.gate.lock().await;
    }
}
