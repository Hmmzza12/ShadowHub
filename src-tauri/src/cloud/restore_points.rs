//! Restore points (Step 3B): pinned Cloud versions with labels encrypted on this
//! PC, and the Cloud side of "whole PC at a date". Both are Plus (D16); pins stay
//! readable, restorable and deletable after a downgrade (D3). Restoring the whole
//! PC from this PC's own history is free and lives in `saves::batch`.
use super::{
    crypto::Key,
    model::{Binding, Job, RemoteSnapshot},
    service::{db, CloudService},
    transfer::canonical_manifest,
    transport::{Remote, Result},
};
use crate::saves::{
    batch::{Batch, Change, PreviewItem, Target},
    model::{id, valid_id},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const LABEL_CHARS: usize = 80;
/// How long "Create restore point" waits for its new version to upload.
const UPLOAD_WAIT_MS: u64 = 120_000;

#[derive(Deserialize)]
struct PinRow {
    #[serde(flatten)]
    snapshot: RemoteSnapshot,
    profile_id: String,
    pinned_at: Option<i64>,
    label_ct: Option<String>,
}
#[derive(Deserialize)]
struct PinList {
    pins: Vec<PinRow>,
    read_only: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub snapshot_id: String,
    /// The save profile on this PC, when this PC has the game.
    pub profile_id: Option<String>,
    pub game_title: Option<String>,
    pub label: Option<String>,
    pub captured_at: i64,
    pub pinned_at: i64,
    pub this_pc: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pins {
    pub pins: Vec<Pin>,
    /// After a downgrade or in grace: restore and delete only.
    pub read_only: bool,
}
#[derive(Deserialize)]
struct Plan {
    versions: Vec<PinRow>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPreview {
    pub items: Vec<PreviewItem>,
    /// Games with Cloud saves that this PC does not have: skipped.
    pub not_on_this_pc: usize,
}
/// Where a profile's version comes from.
enum Source {
    Local(String),
    Cloud(Box<RemoteSnapshot>, Binding),
}

fn label_context(account: &str, snapshot: &str) -> String {
    format!("{account}/pin-label/{snapshot}")
}
fn valid_label(label: &str) -> Result<&str> {
    let label = label.trim();
    if label.is_empty()
        || label.chars().count() > LABEL_CHARS
        || label.chars().any(char::is_control)
    {
        return Err("cloud_pin_label_invalid".into());
    }
    Ok(label)
}

impl CloudService {
    async fn pin_link(&self) -> Result<(String, String, Remote, Key)> {
        let (account, credentials, remote) = self.connection().await?;
        let key = Key::decode(credentials.key.as_deref().ok_or("cloud_key_locked")?)?;
        Ok((account.account_id, credentials.token.clone(), remote, key))
    }
    fn seal_label(key: &Key, account: &str, snapshot: &str, label: &str) -> Result<String> {
        let sealed = key.seal(
            &label_context(account, snapshot),
            valid_label(label)?.as_bytes(),
        )?;
        Ok(URL_SAFE_NO_PAD.encode(sealed))
    }
    /// Every pin of the account, labels opened on this PC.
    pub async fn pins(&self) -> Result<Pins> {
        let (account, token, remote, key) = self.pin_link().await?;
        let list: PinList = remote
            .json(Method::GET, "/v1/pins", Some(&token), None::<&Value>)
            .await?;
        let device = self
            .account()
            .await?
            .map(|a| a.device_id)
            .unwrap_or_default();
        let local: BTreeMap<String, (String, String)> = sqlx::query_as::<_, (String, String, String)>("SELECT b.remote_profile_id,b.profile_id,g.title FROM cloud_bindings b JOIN save_profiles p ON p.id=b.profile_id JOIN games g ON g.id=p.game_id")
            .fetch_all(&self.pool)
            .await
            .map_err(db)?
            .into_iter()
            .map(|(remote, profile, title)| (remote, (profile, title)))
            .collect();
        let pins = list
            .pins
            .into_iter()
            .map(|row| {
                // A label that does not open (tampered or another key) is shown as none.
                let label = row.label_ct.as_deref().and_then(|ct| {
                    let sealed = URL_SAFE_NO_PAD.decode(ct).ok()?;
                    let plain = key
                        .open(&label_context(&account, &row.snapshot.id), &sealed)
                        .ok()?;
                    String::from_utf8(plain.to_vec()).ok()
                });
                let here = local.get(&row.profile_id);
                Pin {
                    this_pc: row.snapshot.device_id == device,
                    snapshot_id: row.snapshot.id,
                    profile_id: here.map(|h| h.0.clone()),
                    game_title: here.map(|h| h.1.clone()),
                    label,
                    captured_at: row.snapshot.captured_at,
                    pinned_at: row.pinned_at.unwrap_or_default(),
                }
            })
            .collect();
        Ok(Pins {
            pins,
            read_only: list.read_only,
        })
    }
    /// Pins a Cloud version of `profile`. Without `snapshot` it creates a restore
    /// point now: a fresh local snapshot is uploaded first, then pinned.
    pub async fn pin_create(
        &self,
        profile: &str,
        snapshot: Option<String>,
        label: &str,
    ) -> Result<String> {
        valid_label(label)?;
        if snapshot.as_deref().is_some_and(|s| !valid_id(s)) {
            return Err("cloud_invalid_snapshot".into());
        }
        let (account, token, remote, key) = self.pin_link().await?;
        let list: PinList = remote
            .json(Method::GET, "/v1/pins", Some(&token), None::<&Value>)
            .await?;
        if list.read_only {
            return Err("cloud_pin_plus_only".into());
        }
        let snapshot = match snapshot {
            Some(snapshot) => snapshot,
            None => self.upload_now(profile).await?,
        };
        let label_ct = Self::seal_label(&key, &account, &snapshot, label)?;
        let _: Value = remote
            .json(
                Method::POST,
                &format!("/v1/snapshots/{snapshot}/pin"),
                Some(&token),
                Some(&json!({ "labelCt": label_ct })),
            )
            .await?;
        Ok(snapshot)
    }
    /// Backs up `profile` and waits until that version is the Cloud head.
    async fn upload_now(&self, profile: &str) -> Result<String> {
        self.saves.backup(profile.to_owned(), "manual").await?;
        let latest = self
            .observed_latest(profile)
            .await?
            .ok_or("cloud_pin_nothing_to_pin")?;
        let synced = |b: &Binding| {
            b.state == "synced" && b.baseline_local_id.as_deref() == Some(latest.id.as_str())
        };
        if !synced(&self.binding(profile).await?) {
            // The queue worker holds the Cloud gate while it runs a job.
            let mut tries = 0;
            loop {
                match self.enqueue(profile, "sync", true, None, None).await {
                    Err(e) if e == "cloud_busy" && tries < 40 => tries += 1,
                    other => break other?,
                }
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
        }
        let started = std::time::Instant::now();
        loop {
            let binding = self.binding(profile).await?;
            if synced(&binding) {
                return binding.remote_head.ok_or("cloud_pin_upload_pending".into());
            }
            if matches!(
                binding.state.as_str(),
                "failed" | "conflict" | "entitlement_inactive" | "paused" | "deleted_remotely"
            ) {
                return Err(binding
                    .error_code
                    .unwrap_or_else(|| "cloud_pin_upload_failed".into()));
            }
            if started.elapsed().as_millis() as u64 > UPLOAD_WAIT_MS {
                return Err("cloud_pin_upload_pending".into());
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
    }
    pub async fn pin_rename(&self, snapshot: &str, label: &str) -> Result<()> {
        if !valid_id(snapshot) {
            return Err("cloud_invalid_snapshot".into());
        }
        let (account, token, remote, key) = self.pin_link().await?;
        let label_ct = Self::seal_label(&key, &account, snapshot, label)?;
        let _: Value = remote
            .json(
                Method::PATCH,
                &format!("/v1/snapshots/{snapshot}/pin"),
                Some(&token),
                Some(&json!({ "labelCt": label_ct })),
            )
            .await?;
        Ok(())
    }
    /// Unpins. The version then follows normal history pruning.
    pub async fn pin_delete(&self, snapshot: &str, confirmed: bool) -> Result<()> {
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        if !valid_id(snapshot) {
            return Err("cloud_invalid_snapshot".into());
        }
        let (_, token, remote, _) = self.pin_link().await?;
        let _: Value = remote
            .json(
                Method::DELETE,
                &format!("/v1/snapshots/{snapshot}/pin"),
                Some(&token),
                None::<&Value>,
            )
            .await?;
        Ok(())
    }
    /// Restores this PC's save from a pinned version (downloaded and verified
    /// into local history first, then the journaled restore with its safety
    /// snapshot). Works after a downgrade and in grace.
    pub async fn pin_restore(&self, snapshot: &str, confirmed: bool) -> Result<String> {
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        let pin = self
            .pins()
            .await?
            .pins
            .into_iter()
            .find(|p| p.snapshot_id == snapshot)
            .ok_or("cloud_pin_unavailable")?;
        let profile = pin.profile_id.ok_or("cloud_pin_not_on_this_pc")?;
        let local = self.import_version(&profile, snapshot).await?;
        self.saves.restore(local, true).await
    }
    /// Downloads one Cloud version of `profile` into local history.
    async fn import_version(&self, profile: &str, snapshot: &str) -> Result<String> {
        let binding = self.binding(profile).await?;
        let (_, token, remote, _) = self.pin_link().await?;
        let version: RemoteSnapshot = remote
            .json(
                Method::GET,
                &format!(
                    "/v1/profiles/{}/snapshots/{snapshot}",
                    binding.remote_profile_id
                ),
                Some(&token),
                None::<&Value>,
            )
            .await?;
        self.import_remote(&binding, &version).await
    }
    async fn import_remote(&self, binding: &Binding, version: &RemoteSnapshot) -> Result<String> {
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let (account, credentials, remote) = self.connection().await?;
        if !account.recovery_confirmed {
            return Err("cloud_recovery_confirmation_required".into());
        }
        let key = Key::decode(credentials.key.as_deref().ok_or("cloud_key_locked")?)?;
        let job = Job {
            profile_id: binding.profile_id.clone(),
            id: id(),
            action: "sync".into(),
            review_local_id: None,
            review_remote_id: None,
            attempts: 0,
            transfer_json: None,
        };
        let result = self
            .download(
                version,
                binding,
                &job,
                &account,
                &credentials,
                &remote,
                &key,
            )
            .await;
        let path = super::transfer::stage(&self.data, &job.id)?;
        // Imports only add to local history; they never apply files or move heads.
        let cleanup = super::transfer::cleanup(&path);
        let imported = result?;
        cleanup?;
        Ok(imported)
    }
    /// For each profile on this PC: the newest version at or before `at` from
    /// this PC's history or the Cloud's (Plus), whichever is newer.
    /// `latest`: the newest Cloud version of every save (Cloud and Plus), not
    /// Cloud history at a date (Plus, D16). The local side uses now.
    async fn cloud_plan(
        &self,
        at: i64,
        latest: bool,
    ) -> Result<(Vec<(PreviewItem, Option<Source>)>, usize)> {
        let local = self.saves.restore_at_preview(at).await?;
        let bindings: BTreeMap<String, Binding> =
            sqlx::query_as::<_, Binding>("SELECT * FROM cloud_bindings")
                .fetch_all(&self.pool)
                .await
                .map_err(db)?
                .into_iter()
                .map(|b| (b.profile_id.clone(), b))
                .collect();
        let (_, token, remote, key) = self.pin_link().await?;
        let remote_profiles: Vec<Value> = remote
            .json(Method::GET, "/v1/profiles", Some(&token), None::<&Value>)
            .await?;
        let bound: Vec<&String> = local
            .iter()
            .filter_map(|i| bindings.get(&i.profile_id))
            .map(|b| &b.remote_profile_id)
            .collect();
        let not_on_this_pc = remote_profiles
            .iter()
            .filter_map(|p| p.get("id").and_then(Value::as_str))
            .filter(|id| !bindings.values().any(|b| b.remote_profile_id == *id))
            .count();
        let plan: Plan = remote
            .json(
                Method::POST,
                "/v1/restore-plan",
                Some(&token),
                Some(&if latest {
                    json!({ "latest": true, "profiles": bound })
                } else {
                    json!({ "at": at, "profiles": bound })
                }),
            )
            .await?;
        let versions: BTreeMap<String, RemoteSnapshot> = plan
            .versions
            .into_iter()
            .map(|v| (v.profile_id, v.snapshot))
            .collect();
        let mut items = Vec::new();
        for item in local {
            let cloud = bindings
                .get(&item.profile_id)
                .and_then(|b| versions.get(&b.remote_profile_id).map(|v| (b, v)));
            match cloud {
                Some((binding, version))
                    if item
                        .target_at
                        .is_none_or(|local_at| version.captured_at > local_at) =>
                {
                    let live = self.saves.live_manifest(&item.profile_id).await?;
                    let live_hash = live.as_ref().map(|m| m.content_hash.clone());
                    let same = match live {
                        Some(live) => canonical_manifest(live, binding)
                            .map(|m| key.content_identity(&m.content_hash) == version.content_id)
                            .unwrap_or(false),
                        None => false,
                    };
                    let profile = self.saves.store.profile(&item.profile_id).await?;
                    let item = self
                        .saves
                        .preview_item(
                            &profile,
                            Some((version.id.clone(), version.captured_at)),
                            same,
                            live_hash.as_deref(),
                        )
                        .await?;
                    items.push((
                        item,
                        Some(Source::Cloud(Box::new(version.clone()), binding.clone())),
                    ));
                }
                _ => {
                    let source = item.target_id.clone().map(Source::Local);
                    items.push((item, source));
                }
            }
        }
        Ok((items, not_on_this_pc))
    }
    pub async fn restore_at_preview(&self, at: i64, latest: bool) -> Result<CloudPreview> {
        let (items, not_on_this_pc) = self.cloud_plan(at, latest).await?;
        Ok(CloudPreview {
            items: items.into_iter().map(|(item, _)| item).collect(),
            not_on_this_pc,
        })
    }
    /// Whole PC at a date with Cloud history (Plus). Cloud versions are
    /// downloaded and verified into local history first; then the local batch
    /// restore takes every safety snapshot before touching a save.
    pub async fn restore_at(&self, at: i64, latest: bool, confirmed: bool) -> Result<Batch> {
        if !confirmed {
            return Err("cloud_confirmation_required".into());
        }
        let (items, _) = self.cloud_plan(at, latest).await?;
        let mut targets = Vec::new();
        for (item, source) in items {
            if !matches!(item.change, Change::Change | Change::Running) {
                continue;
            }
            let snapshot_id = match source {
                Some(Source::Local(id)) => id,
                Some(Source::Cloud(version, binding)) => {
                    self.import_remote(&binding, &version).await?
                }
                None => continue,
            };
            targets.push(Target {
                profile_id: item.profile_id,
                snapshot_id,
            });
        }
        self.saves.restore_batch(at, targets, None).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_bound_to_their_version_and_limited_to_80_characters() {
        let key = Key::generate().unwrap();
        let sealed =
            CloudService::seal_label(&key, "acct", "snap-1", " Before final boss ").unwrap();
        let bytes = URL_SAFE_NO_PAD.decode(&sealed).unwrap();
        assert_eq!(
            &**key.open(&label_context("acct", "snap-1"), &bytes).unwrap(),
            b"Before final boss"
        );
        // A label copied onto another version does not open.
        assert!(key.open(&label_context("acct", "snap-2"), &bytes).is_err());
        // The longest label still fits the server's 512-character limit.
        let longest = "\u{1F3AE}".repeat(80);
        assert!(
            CloudService::seal_label(&key, "acct", "s", &longest)
                .unwrap()
                .len()
                <= 512
        );
        for bad in ["", "   ", &"x".repeat(81), "line\nbreak"] {
            assert_eq!(
                CloudService::seal_label(&key, "acct", "s", bad).unwrap_err(),
                "cloud_pin_label_invalid"
            );
        }
    }
}
