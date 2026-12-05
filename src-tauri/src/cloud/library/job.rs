//! One library sync pass: download the Cloud document, merge it with this PC,
//! apply what changed, and publish the result with head compare-and-swap.
//! A first sync or a large change is only previewed until the user confirms.
use super::apply::{self, Current, FollowUp, Plan, Summary};
use super::collect::{collect, local_keys};
use super::document::{Document, Register, MAX_BYTES, SETTINGS};
use super::merge::{clamp_future, merge, next};
use crate::cloud::{
    crypto::{Key, CHUNK_BYTES},
    model::{AccountBinding, Credentials, ObjectRef},
    service::{db, now, CloudService},
    transfer::context,
    transport::{Remote, Result},
};
use crate::saves::model::{hash, id, valid_hash, valid_id};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Read;

pub const UNDO_DAYS_MS: i64 = 7 * 86_400_000;
const ATTEMPTS: usize = 3;
/// Network follow-ups (artwork downloads, provider fetches) per sync pass.
const MAX_FOLLOWUPS: usize = 20;
const FORMAT: &str = "shadowhub.library.chunks/1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingsChoice {
    KeepLocal,
    UseCloud,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirm {
    /// Required on a first sync when settings differ.
    #[serde(default)]
    pub settings: Option<SettingsChoice>,
    /// The user reviewed the preview and accepts the changes.
    #[serde(default)]
    pub accept: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Outcome {
    Synced {
        summary: Summary,
        uploaded: bool,
        #[serde(rename = "downloadOnly")]
        download_only: bool,
    },
    /// Nothing changed on this PC: the user must confirm first.
    Review {
        summary: Summary,
        #[serde(rename = "firstSync")]
        first_sync: bool,
        #[serde(rename = "settingsDiffer")]
        settings_differ: bool,
    },
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub first_sync_done: bool,
    pub pending_review: bool,
    pub last_sync: Option<i64>,
    pub undo_until: Option<i64>,
    pub error_code: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Chunks {
    format: String,
    plain_size: usize,
    plain_hash: String,
    chunks: Vec<ObjectRef>,
}

/// Sealed objects (reference and bytes) plus the plaintext hash.
pub(crate) type Packed = (Vec<(ObjectRef, Vec<u8>)>, String);

/// One authenticated Cloud connection with the unlocked data key.
struct Link {
    account: AccountBinding,
    credentials: Credentials,
    remote: Remote,
    key: Key,
}

/// Compressed, chunked and sealed objects for one document. The last object is
/// the chunk list (the snapshot's manifest).
pub(crate) fn pack(account: &str, key: &Key, plain: &[u8]) -> Result<Packed> {
    let compressed = zstd::bulk::compress(plain, 9).map_err(|_| "cloud_library_invalid")?;
    let mut objects = Vec::new();
    for part in compressed.chunks(CHUNK_BYTES) {
        let object = id();
        let sealed = key.seal(&context(account, &object), part)?;
        objects.push((
            ObjectRef {
                id: object,
                size: sealed.len(),
                digest: hash(&sealed),
                plain_size: part.len(),
            },
            sealed,
        ));
    }
    let plain_hash = hash(plain);
    let list = Chunks {
        format: FORMAT.into(),
        plain_size: plain.len(),
        plain_hash: plain_hash.clone(),
        chunks: objects.iter().map(|(o, _)| o.clone()).collect(),
    };
    let list = serde_json::to_vec(&list).map_err(|_| "cloud_library_invalid")?;
    if list.len() > CHUNK_BYTES {
        return Err("cloud_library_too_large".into());
    }
    let object = id();
    let sealed = key.seal(&context(account, &object), &list)?;
    objects.push((
        ObjectRef {
            id: object,
            size: sealed.len(),
            digest: hash(&sealed),
            plain_size: list.len(),
        },
        sealed,
    ));
    Ok((objects, plain_hash))
}

fn read_list(plain: &[u8]) -> Result<Chunks> {
    let list: Chunks = serde_json::from_slice(plain).map_err(|_| "cloud_library_invalid")?;
    if list.format != FORMAT
        || list.plain_size > MAX_BYTES
        || !valid_hash(&list.plain_hash)
        || list.chunks.is_empty()
        || list.chunks.len() > MAX_BYTES / 1024 + 1
        || list
            .chunks
            .iter()
            .any(|c| !valid_id(&c.id) || c.plain_size > CHUNK_BYTES || !valid_hash(&c.digest))
    {
        return Err("cloud_library_invalid".into());
    }
    Ok(list)
}

/// Decompresses at most `MAX_BYTES`, so a hostile object cannot exhaust memory.
fn unpack(compressed: &[u8], list: &Chunks) -> Result<Vec<u8>> {
    let mut plain = Vec::new();
    zstd::stream::read::Decoder::new(compressed)
        .map_err(|_| "cloud_library_invalid")?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut plain)
        .map_err(|_| "cloud_library_invalid")?;
    if plain.len() != list.plain_size || hash(&plain) != list.plain_hash {
        return Err("cloud_library_invalid".into());
    }
    Ok(plain)
}

/// First sync: keep this PC's settings (they win over the Cloud's) or take the
/// Cloud's (this PC's are left out of the merge).
pub(crate) fn choose_settings(
    local: &mut Document,
    remote: &Document,
    current: &Current,
    choice: SettingsChoice,
    device: &str,
    now: i64,
) {
    match choice {
        SettingsChoice::UseCloud => local
            .settings
            .retain(|key, _| !remote.settings.contains_key(key)),
        SettingsChoice::KeepLocal => {
            for key in SETTINGS {
                if let (Some(theirs), Some(value)) =
                    (remote.settings.get(*key), current.settings.get(*key))
                {
                    let seen = local
                        .settings
                        .get(*key)
                        .map(|r| r.at.clone())
                        .max(Some(theirs.at.clone()));
                    local.settings.insert(
                        (*key).into(),
                        Register::new(value.clone(), next(seen.as_ref(), now, device)),
                    );
                }
            }
        }
    }
}
pub(crate) fn settings_differ(remote: &Document, current: &Current) -> bool {
    SETTINGS.iter().any(|key| {
        remote
            .settings
            .get(*key)
            .is_some_and(|r| current.settings.get(*key) != Some(&r.value))
    })
}

/// Seconds between scheduler checks, after a local change before syncing, and
/// between automatic syncs.
const TICK_SECS: u64 = 10;
const DEBOUNCE_MS: i64 = 10_000;
const MIN_GAP_MS: i64 = 60_000;
const PULL_MS: i64 = 300_000;

/// What changes when this PC's library, settings or playtime change.
async fn marker(pool: &sqlx::SqlitePool) -> Option<(i64, i64, i64)> {
    sqlx::query_as("SELECT (SELECT library_revision FROM library_meta WHERE singleton=1),(SELECT updated_at FROM presentation_settings WHERE singleton=1),(SELECT count(*) FROM play_sessions WHERE ended_at IS NOT NULL)")
        .fetch_one(pool)
        .await
        .ok()
}

type Marker = Option<(i64, i64, i64)>;

/// When the scheduler syncs: 10 s after a local change (at most once a minute)
/// and every 5 minutes for other PCs' changes.
#[derive(Debug, Default)]
struct Pacing {
    seen: Marker,
    changed_at: Option<i64>,
    last_run: i64,
    /// The next local-change pass may skip the once-a-minute gap.
    follow_up: bool,
    running_follow_up: bool,
}
impl Pacing {
    fn observe(&mut self, marker: Marker, now: i64) {
        if marker != self.seen {
            self.seen = marker;
            self.changed_at = Some(now);
        }
    }
    fn due(&self, now: i64) -> bool {
        let local_due = self.changed_at.is_some_and(|at| now - at >= DEBOUNCE_MS);
        local_due && (self.follow_up || now - self.last_run >= MIN_GAP_MS)
            || now - self.last_run >= PULL_MS
    }
    fn started(&mut self, now: i64) {
        self.last_run = now;
        self.changed_at = None;
        self.running_follow_up = std::mem::take(&mut self.follow_up);
    }
    /// The marker moved during the pass: either this pass applied changes or the
    /// user edited while it ran. An edit made after the pass collected would wait
    /// for the 5-minute pull (F29), so one follow-up pass runs after the debounce;
    /// with nothing local it publishes nothing. Follow-ups never chain.
    fn finished(&mut self, before: Marker, after: Marker, now: i64) {
        self.seen = after;
        if after != before {
            self.changed_at = Some(now);
            self.follow_up = !self.running_follow_up;
        }
    }
}

/// Background library sync after the first sync (see `Pacing`). A first sync
/// or a large change is never applied here; it waits for the user's review.
pub async fn run_scheduler(cloud: CloudService) {
    if !cloud.edition.cloud_enabled() {
        return;
    }
    let mut pacing = Pacing {
        seen: marker(&cloud.pool).await,
        ..Default::default()
    };
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(TICK_SECS)).await;
        let Ok(status) = cloud.library_status().await else {
            continue;
        };
        pacing.observe(marker(&cloud.pool).await, now());
        if !status.enabled || !status.first_sync_done || status.pending_review {
            continue;
        }
        if !pacing.due(now()) {
            continue;
        }
        let before = pacing.seen;
        pacing.started(now());
        if let Err(code) = cloud.library_sync(None).await {
            if code != "cloud_busy" {
                tracing::warn!(event = "cloud_library_sync_failed", code = %crate::infrastructure::diagnostics::safe_code(&code));
            }
        }
        pacing.finished(before, marker(&cloud.pool).await, now());
    }
}

/// Undo on this PC only (F25). This PC's values from before the first sync or a
/// large change come back, library sync is paused here, and the saved pre-apply
/// document becomes the base again: the restored values keep their old stamps,
/// so they are never published as edits. A title or field the undo cannot put
/// back keeps its synced register (F26). Turning sync back on runs the normal
/// review, which offers the other PCs' values again.
pub(crate) async fn undo_local(pool: &sqlx::SqlitePool, device: &str) -> Result<Summary> {
    let (undo, until, base): (Option<String>, Option<i64>, Option<String>) = sqlx::query_as(
        "SELECT undo_json,undo_until,base_json FROM library_sync_state WHERE singleton=1",
    )
    .fetch_one(pool)
    .await
    .map_err(db)?;
    let undo = match (undo, until) {
        (Some(undo), Some(until)) if until > now() => Document::decode(undo.as_bytes())?,
        _ => return Err("cloud_library_undo_expired".into()),
    };
    let base = base
        .map(|b| Document::decode(b.as_bytes()))
        .transpose()?
        .unwrap_or_default();
    let keys = local_keys(pool).await?;
    let mut attempts = 0;
    let plan = loop {
        let current = apply::current(pool).await?;
        let local = collect(pool, &base, device).await?;
        let plan = apply::restore_plan(&local, &undo, &keys, &current);
        match apply::apply(pool, &plan, now()).await {
            Ok(_) => break plan,
            Err(error) if error == apply::LOCAL_CHANGED && attempts + 1 < ATTEMPTS => attempts += 1,
            Err(error) if error == apply::LOCAL_CHANGED => return Err("cloud_busy".into()),
            Err(error) => return Err(error),
        }
    };
    let after = collect(pool, &base, device).await?;
    let undo = apply::keep_unreverted(undo, &base, &after, &keys);
    sqlx::query("UPDATE library_sync_state SET enabled=0,first_sync_done=0,pending_review=0,base_json=?,undo_json=NULL,undo_until=NULL,error_code=NULL WHERE singleton=1")
        .bind(String::from_utf8(undo.encode()?).map_err(|_| "cloud_library_invalid")?)
        .execute(pool)
        .await
        .map_err(db)?;
    Ok(plan.summary)
}

impl CloudService {
    pub async fn library_status(&self) -> Result<Status> {
        sqlx::query_as("SELECT enabled,first_sync_done,pending_review,last_sync,CASE WHEN undo_until>? THEN undo_until END AS undo_until,error_code FROM library_sync_state WHERE singleton=1")
            .bind(now())
            .fetch_one(&self.pool)
            .await
            .map_err(db)
    }
    pub async fn library_enable(&self, enabled: bool) -> Result<()> {
        self.require_cloud()?;
        sqlx::query("UPDATE library_sync_state SET enabled=?,pending_review=0,error_code=NULL WHERE singleton=1")
            .bind(enabled)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        Ok(())
    }

    async fn link(&self) -> Result<Link> {
        let (account, credentials, remote) = self.connection().await?;
        let key = Key::decode(
            credentials
                .key
                .as_deref()
                .ok_or("cloud_library_key_required")?,
        )?;
        Ok(Link {
            account,
            credentials,
            remote,
            key,
        })
    }

    async fn remote_document(&self, link: &Link, head: &Value) -> Result<Document> {
        let field = |name| {
            head.get(name)
                .and_then(Value::as_str)
                .ok_or("cloud_invalid_response")
        };
        let (manifest, content) = (field("manifest_object")?, field("content_id")?);
        let Link {
            account,
            credentials,
            remote,
            key,
        } = link;
        let list = read_list(
            &self
                .download_object(account, credentials, remote, key, manifest, None)
                .await?,
        )?;
        if key.content_identity(&list.plain_hash) != content {
            return Err("cloud_library_invalid".into());
        }
        let mut compressed = Vec::new();
        for chunk in &list.chunks {
            let part = self
                .download_object(account, credentials, remote, key, &chunk.id, Some(chunk))
                .await?;
            if part.len() != chunk.plain_size {
                return Err("cloud_library_invalid".into());
            }
            compressed.extend_from_slice(&part);
        }
        let mut document = Document::decode(&unpack(&compressed, &list)?)?;
        clamp_future(&mut document, now());
        Ok(document)
    }

    async fn publish(
        &self,
        link: &Link,
        profile: &str,
        parent: Option<&str>,
        document: &Document,
    ) -> Result<String> {
        let Link {
            account,
            credentials,
            remote,
            key,
        } = link;
        let (objects, plain_hash) = pack(&account.account_id, key, &document.encode()?)?;
        for (object, bytes) in &objects {
            remote.check()?;
            let reserve: Value = remote
                .json(
                    Method::POST,
                    "/v1/objects/reserve",
                    Some(&credentials.token),
                    Some(&json!({"id": object.id, "size": object.size, "digest": object.digest, "kind": "library"})),
                )
                .await?;
            if reserve.get("state").and_then(Value::as_str) == Some("ready") {
                continue;
            }
            let grant: Value = remote
                .json(
                    Method::POST,
                    "/v1/grants",
                    Some(&credentials.token),
                    Some(&json!({"objectId": object.id, "operation": "put"})),
                )
                .await?;
            let grant = grant
                .get("grant")
                .and_then(Value::as_str)
                .ok_or("cloud_invalid_response")?;
            remote
                .request(
                    Method::PUT,
                    &format!("/v1/objects/{}", object.id),
                    Some(&credentials.token),
                    Some(grant),
                    Some(bytes.clone()),
                    4096,
                )
                .await?;
        }
        let snapshot = id();
        let manifest = &objects.last().ok_or("cloud_library_invalid")?.0.id;
        let _: Value = remote
            .json(
                Method::POST,
                "/v1/snapshots",
                Some(&credentials.token),
                Some(&json!({
                    "id": snapshot, "profileId": profile, "parentId": parent, "expectedHead": parent,
                    "advance": true, "preserved": false, "manifestObject": manifest,
                    "contentId": key.content_identity(&plain_hash), "capturedAt": now(),
                    "objects": objects.iter().map(|(o, _)| &o.id).collect::<Vec<_>>(),
                })),
            )
            .await?;
        Ok(snapshot)
    }

    /// One sync pass. `confirm` answers a previous `Outcome::Review`.
    pub async fn library_sync(&self, confirm: Option<Confirm>) -> Result<Outcome> {
        self.require_cloud()?;
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let mut followups = Vec::new();
        let result = self.library_pass(confirm, &mut followups).await;
        let code = result.as_ref().err().cloned();
        let review = matches!(result, Ok(Outcome::Review { .. }));
        sqlx::query(
            "UPDATE library_sync_state SET error_code=?,pending_review=? WHERE singleton=1",
        )
        .bind(code)
        .bind(review)
        .execute(&self.pool)
        .await
        .map_err(db)?;
        if let Some(metadata) = &self.metadata {
            for followup in followups.into_iter().take(MAX_FOLLOWUPS) {
                let kind = match &followup {
                    FollowUp::Artwork { .. } => "artwork",
                    FollowUp::Match { .. } => "match",
                };
                if self.follow_up(metadata, followup).await.is_err() {
                    tracing::warn!(event = "cloud_library_followup_failed", kind);
                }
            }
        }
        result
    }

    /// Applies one synced choice that needs the network, through the same
    /// metadata paths as the UI. A failure leaves it for a later sync.
    async fn follow_up(
        &self,
        metadata: &crate::application::metadata_service::MetadataService,
        followup: FollowUp,
    ) -> Result<()> {
        match followup {
            FollowUp::Artwork { asset } => metadata.select_artwork(&asset).await,
            FollowUp::Match { game, provider, id } => {
                let revision: i64 = sqlx::query_scalar(
                    "SELECT library_revision FROM library_meta WHERE singleton=1",
                )
                .fetch_one(&self.pool)
                .await
                .map_err(db)?;
                metadata
                    .choose(&game, &provider, id.as_deref(), revision, true)
                    .await
            }
        }
    }

    async fn library_pass(
        &self,
        confirm: Option<Confirm>,
        followups: &mut Vec<FollowUp>,
    ) -> Result<Outcome> {
        let (enabled, profile): (bool, Option<String>) = sqlx::query_as(
            "SELECT enabled,remote_profile_id FROM library_sync_state WHERE singleton=1",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(db)?;
        if !enabled {
            return Err("cloud_library_disabled".into());
        }
        let link = self.link().await?;
        let token = Some(link.credentials.token.as_str());
        // Grace is download-only: the library profile cannot be created then.
        let created = match link
            .remote
            .json::<Value>(
                Method::POST,
                "/v1/library",
                token,
                Some(&json!({"id": profile.unwrap_or_else(id)})),
            )
            .await
        {
            Ok(created) => Some(created),
            Err(error) if error == "cloud_entitlement_inactive" => None,
            Err(error) => return Err(error),
        };
        let mut profile = created
            .as_ref()
            .and_then(|l| l.get("id"))
            .and_then(Value::as_str)
            .filter(|p| valid_id(p))
            .map(str::to_owned);
        for _ in 0..ATTEMPTS {
            let (first_done, base_json): (bool, Option<String>) = sqlx::query_as(
                "SELECT first_sync_done,base_json FROM library_sync_state WHERE singleton=1",
            )
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
            let base = match base_json {
                Some(json) => Document::decode(json.as_bytes())?,
                None => Document::default(),
            };
            let library: Value = link
                .remote
                .json(Method::GET, "/v1/library", token, None::<&Value>)
                .await?;
            profile = profile.or_else(|| {
                library
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|p| valid_id(p))
                    .map(str::to_owned)
            });
            let head = library
                .get("head")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let remote_document = match library.get("head_snapshot").filter(|h| !h.is_null()) {
                Some(snapshot) => Some(self.remote_document(&link, snapshot).await?),
                None => None,
            };
            let device = link.account.device_id.as_str();
            let keys = local_keys(&self.pool).await?;
            let current = apply::current(&self.pool).await?;
            let mut local = collect(&self.pool, &base, device).await?;
            let saved = local.clone();
            let first_sync = !first_done && remote_document.is_some();
            let theirs = remote_document.clone().unwrap_or_default();
            let settings_differ = first_sync && settings_differ(&theirs, &current);
            if settings_differ {
                match confirm.and_then(|c| c.settings) {
                    Some(choice) => {
                        choose_settings(&mut local, &theirs, &current, choice, device, now())
                    }
                    None => {
                        let preview = apply::plan(&local, &merge(&local, &theirs), &keys, &current);
                        return Ok(Outcome::Review {
                            summary: preview.summary,
                            first_sync,
                            settings_differ,
                        });
                    }
                }
            }
            let merged = merge(&local, &theirs);
            let plan: Plan = apply::plan(&local, &merged, &keys, &current);
            let review = first_sync || plan.needs_review();
            if review && !confirm.is_some_and(|c| c.accept) {
                return Ok(Outcome::Review {
                    summary: plan.summary,
                    first_sync,
                    settings_differ,
                });
            }
            if review {
                sqlx::query(
                    "UPDATE library_sync_state SET undo_json=?,undo_until=? WHERE singleton=1",
                )
                .bind(String::from_utf8(saved.encode()?).map_err(|_| "cloud_library_invalid")?)
                .bind(now() + UNDO_DAYS_MS)
                .execute(&self.pool)
                .await
                .map_err(db)?;
            }
            match apply::apply(&self.pool, &plan, now()).await {
                Ok(_) => {}
                // A local edit landed while this pass collected: collect again.
                Err(error) if error == apply::LOCAL_CHANGED => continue,
                Err(error) => return Err(error),
            }
            super::collect::mark_synced(&self.pool, &merged).await?;
            // The merged document is what this PC now holds. Saving it before the
            // upload means a failed upload cannot turn applied values into new edits.
            sqlx::query("UPDATE library_sync_state SET remote_profile_id=coalesce(?,remote_profile_id),base_json=?,first_sync_done=1 WHERE singleton=1")
                .bind(profile.as_deref())
                .bind(String::from_utf8(merged.encode()?).map_err(|_| "cloud_library_invalid")?)
                .execute(&self.pool)
                .await
                .map_err(db)?;
            let (new_head, uploaded, download_only) = if remote_document.as_ref() == Some(&merged) {
                (head, false, false)
            } else {
                let profile = profile.as_deref().ok_or("cloud_library_unavailable")?;
                match self.publish(&link, profile, head.as_deref(), &merged).await {
                    Ok(snapshot) => (Some(snapshot), true, false),
                    Err(error) if error == "cloud_conflict" => continue,
                    Err(error) if error == "cloud_entitlement_inactive" => (head, false, true),
                    Err(error) => return Err(error),
                }
            };
            sqlx::query(
                "UPDATE library_sync_state SET remote_head=?,last_sync=? WHERE singleton=1",
            )
            .bind(new_head)
            .bind(now())
            .execute(&self.pool)
            .await
            .map_err(db)?;
            crate::events::notify("cloud");
            *followups = plan.followups;
            return Ok(Outcome::Synced {
                summary: plan.summary,
                uploaded,
                download_only,
            });
        }
        Err("cloud_library_conflict_retry".into())
    }

    /// Games the last synced document knows that are not on this PC.
    pub async fn library_remote_games(&self) -> Result<Vec<super::collect::RemoteGame>> {
        self.require_cloud()?;
        let base: Option<String> =
            sqlx::query_scalar("SELECT base_json FROM library_sync_state WHERE singleton=1")
                .fetch_one(&self.pool)
                .await
                .map_err(db)?;
        let Some(base) = base else {
            return Ok(Vec::new());
        };
        let document = Document::decode(base.as_bytes())?;
        Ok(super::collect::remote_only(
            &document,
            &local_keys(&self.pool).await?,
        ))
    }

    /// Undo (F25): puts this PC back to its state before the first sync or a large
    /// change and pauses library sync on this PC only. Nothing is published.
    pub async fn library_undo(&self) -> Result<Summary> {
        self.require_cloud()?;
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let account = self.account().await?.ok_or("cloud_not_connected")?;
        undo_local(&self.pool, &account.device_id).await
    }
}

#[cfg(test)]
mod tests {
    use super::super::document::{Register, Stamp};
    use super::*;
    use serde_json::Value;

    #[test]
    fn an_edit_made_during_a_sync_is_uploaded_after_the_debounce_not_the_pull() {
        let m = |revision| Some((revision, 0, 0));
        let start = 10_000_000;
        let mut pacing = Pacing {
            seen: m(1),
            ..Default::default()
        };
        // The 5-minute pull runs; the user edits while it runs.
        assert!(pacing.due(start));
        let before = pacing.seen;
        pacing.started(start);
        pacing.finished(before, m(2), start + 2_000);
        pacing.observe(m(2), start + 10_000);
        assert!(!pacing.due(start + 10_000), "the debounce still applies");
        assert!(
            pacing.due(start + 12_000),
            "due 10 s after the pass, not at the next pull"
        );

        // The follow-up does not chain: its own writes wait for the usual gap.
        let before = pacing.seen;
        pacing.started(start + 12_000);
        pacing.finished(before, m(3), start + 13_000);
        assert!(!pacing.due(start + 23_000));
        assert!(pacing.due(start + 72_000));

        // A pass that changed nothing leaves the next one to the pull.
        let before = pacing.seen;
        pacing.started(start + 72_000);
        pacing.finished(before, m(3), start + 73_000);
        assert!(!pacing.due(start + 300_000));
        assert!(pacing.due(start + 372_000));
    }

    #[test]
    fn a_local_edit_syncs_after_the_debounce_at_most_once_a_minute() {
        let m = |revision| Some((revision, 0, 0));
        let start = 10_000_000;
        let mut pacing = Pacing {
            seen: m(1),
            ..Default::default()
        };
        pacing.started(start);
        pacing.finished(m(1), m(1), start + 1_000);
        pacing.observe(m(2), start + 20_000);
        assert!(!pacing.due(start + 25_000));
        assert!(
            !pacing.due(start + 30_000),
            "less than a minute since the last pass"
        );
        assert!(pacing.due(start + 60_000));
    }

    #[test]
    fn documents_pack_into_sealed_chunks_and_unpack_only_when_intact() {
        let key = Key::generate().unwrap();
        let plain = vec![b'x'; 3 * CHUNK_BYTES];
        let (objects, plain_hash) = pack("account", &key, &plain).unwrap();
        let list_object = objects.last().unwrap();
        let list = read_list(
            &key.open(&context("account", &list_object.0.id), &list_object.1)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(list.plain_hash, plain_hash);
        let mut compressed = Vec::new();
        for chunk in &list.chunks {
            let (_, sealed) = objects.iter().find(|(o, _)| o.id == chunk.id).unwrap();
            assert_eq!(hash(sealed), chunk.digest);
            compressed.extend(
                key.open(&context("account", &chunk.id), sealed)
                    .unwrap()
                    .iter(),
            );
        }
        assert_eq!(unpack(&compressed, &list).unwrap(), plain);
        // Another account's context, a changed hash or a decompression bomb fail.
        assert!(key
            .open(&context("other", &list_object.0.id), &list_object.1)
            .is_err());
        let mut wrong = Chunks {
            plain_hash: hash(b"other"),
            ..read_list(&serde_json::to_vec(&list).unwrap()).unwrap()
        };
        assert_eq!(
            unpack(&compressed, &wrong).unwrap_err(),
            "cloud_library_invalid"
        );
        let bomb = zstd::bulk::compress(&vec![0u8; MAX_BYTES + 10], 1).unwrap();
        wrong.plain_size = MAX_BYTES;
        assert_eq!(unpack(&bomb, &wrong).unwrap_err(), "cloud_library_invalid");
        assert_eq!(
            read_list(br#"{"format":"x","plainSize":1,"plainHash":"0","chunks":[]}"#)
                .err()
                .unwrap(),
            "cloud_library_invalid"
        );
    }

    #[test]
    fn the_first_sync_settings_choice_decides_which_settings_win() {
        let at = |time| Stamp {
            time,
            counter: 0,
            device: "pc-b".into(),
        };
        let mut remote = Document::default();
        remote.settings.insert(
            "theme".into(),
            Register::new(Value::from("cloud-theme"), at(9_000)),
        );
        let current = Current {
            settings: [("theme".to_string(), Value::from("local-theme"))].into(),
            ..Default::default()
        };
        assert!(settings_differ(&remote, &current));
        let mut keep = Document::default();
        choose_settings(
            &mut keep,
            &remote,
            &current,
            SettingsChoice::KeepLocal,
            "pc-a",
            10,
        );
        assert_eq!(
            merge(&keep, &remote).settings["theme"].value,
            Value::from("local-theme")
        );
        let mut cloud = keep.clone();
        choose_settings(
            &mut cloud,
            &remote,
            &current,
            SettingsChoice::UseCloud,
            "pc-a",
            10,
        );
        assert_eq!(
            merge(&cloud, &remote).settings["theme"].value,
            Value::from("cloud-theme")
        );
    }
}
