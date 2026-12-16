use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::collections::BTreeMap;

#[derive(Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AccountBinding {
    pub endpoint: String,
    pub account_id: String,
    pub device_id: String,
    #[serde(skip)]
    pub credential_ref: String,
    pub recovery_confirmed: bool,
}
#[derive(Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    pub profile_id: String,
    pub remote_profile_id: String,
    pub root_map_json: String,
    pub enabled: bool,
    pub baseline_local_id: Option<String>,
    pub baseline_remote_id: Option<String>,
    pub remote_head: Option<String>,
    pub last_sync: Option<i64>,
    pub state: String,
    pub error_code: Option<String>,
}
#[derive(Clone, FromRow)]
pub struct Job {
    pub profile_id: String,
    pub id: String,
    pub action: String,
    pub review_local_id: Option<String>,
    pub review_remote_id: Option<String>,
    pub attempts: i64,
    pub transfer_json: Option<String>,
}
// Explicit secure-store serialization only; never Debug, logs or IPC results.
#[derive(Serialize, Deserialize)]
pub struct Credentials {
    #[serde(default)]
    pub identity_managed: bool,
    pub token: String,
    pub key: Option<String>,
    #[serde(default)]
    pub pending_recovery: Option<String>,
    #[serde(default)]
    pub pending_wrapper: Option<String>,
}
impl Drop for Credentials {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.token.zeroize();
        self.key.zeroize();
        self.pending_recovery.zeroize();
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub account_id: String,
    pub device_id: String,
    pub token: String,
    pub expires_at: i64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct RemoteAccount {
    #[serde(default)]
    pub identity: Option<serde_json::Value>,
    pub access_state: String,
    pub id: String,
    pub status: String,
    pub entitlement: String,
    pub period_end: i64,
    pub grace_days: i64,
    pub quota_bytes: i64,
    pub used_bytes: i64,
    pub keep_versions: i64,
    // Plan level and limits; older Workers omit them.
    #[serde(default)]
    pub level: Option<String>,
    #[serde(default)]
    pub tier: Option<String>,
    #[serde(default)]
    pub device_limit: i64,
    #[serde(default)]
    pub history_days: i64,
    #[serde(default)]
    pub history_protect_before: i64,
    #[serde(default)]
    pub devices_in_use: i64,
    #[serde(default)]
    pub download_only: bool,
    // A plan an administrator granted to this account; older Workers omit these.
    #[serde(default)]
    pub granted: bool,
    #[serde(default)]
    pub grant_ends_at: Option<i64>,
    #[serde(skip_serializing)]
    pub wrapped_key: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct RemoteSnapshot {
    pub id: String,
    pub device_id: String,
    pub parent_id: Option<String>,
    pub manifest_object: String,
    pub content_id: String,
    pub captured_at: i64,
    pub created_at: i64,
    pub preserved: i64,
    pub state: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct History {
    pub head: Option<String>,
    pub snapshots: Vec<RemoteSnapshot>,
    pub next: Option<String>,
    #[serde(default)]
    pub head_snapshot: Option<RemoteSnapshot>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObjectRef {
    pub id: String,
    pub size: usize,
    pub digest: String,
    pub plain_size: usize,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Descriptor {
    pub version: u32,
    pub roots: Vec<String>,
    pub manifest: crate::saves::model::Manifest,
    pub chunks: BTreeMap<String, Vec<ObjectRef>>,
}
#[derive(Serialize)]
pub struct Inspection {
    pub manifest: crate::saves::model::Manifest,
    pub roots: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UploadPlan {
    pub local_id: String,
    pub snapshot_id: String,
    pub parent: Option<String>,
    pub expected: Option<String>,
    pub advance: bool,
    pub preserved: bool,
    pub content_id: String,
    pub captured_at: i64,
    pub manifest_object: String,
    pub objects: Vec<ObjectRef>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub account: Option<AccountBinding>,
    pub bindings: Vec<Binding>,
    pub busy: bool,
    pub production_ready: bool,
    pub local_heads: BTreeMap<String, Option<String>>,
}
