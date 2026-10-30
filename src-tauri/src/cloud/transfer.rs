use super::{
    crypto::{Key, CHUNK_BYTES, ENVELOPE_OVERHEAD},
    model::*,
    service::{db, CloudService},
    transport::{Remote, Result},
};
use crate::saves::{
    fs,
    model::{hash, id, json, valid_hash, valid_id, Manifest, MAX_SNAPSHOT_BYTES},
};
use reqwest::Method;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub(crate) fn context(account: &str, object: &str) -> String {
    format!("{account}/object/{object}")
}
fn cache_usage(data: &Path) -> Result<u64> {
    let base = data.join("cloud");
    if !base.exists() {
        return Ok(0);
    }
    let _guard = fs::guard(&base)?;
    let mut bytes = 0u64;
    let mut files = 0usize;
    for (index, dir) in std::fs::read_dir(&base)
        .map_err(|_| "cloud_cache_unavailable")?
        .enumerate()
    {
        let dir = dir.map_err(|_| "cloud_cache_unavailable")?;
        if index >= 256 || !dir.file_name().to_str().is_some_and(valid_id) {
            return Err("cloud_cache_limit_review_required".into());
        }
        let _child = fs::guard(&dir.path())?;
        for file in std::fs::read_dir(dir.path()).map_err(|_| "cloud_cache_unavailable")? {
            let file = file.map_err(|_| "cloud_cache_unavailable")?;
            files += 1;
            if files > 25000 {
                return Err("cloud_cache_limit_review_required".into());
            }
            bytes = bytes.saturating_add(
                fs::open_read(&file.path())?
                    .metadata()
                    .map_err(|_| "cloud_cache_unavailable")?
                    .len(),
            );
        }
    }
    Ok(bytes)
}
fn reserve_cache(data: &Path, required: u64) -> Result<()> {
    if cache_usage(data)?.saturating_add(required) > 4 * 1024 * 1024 * 1024 {
        Err("cloud_cache_limit_review_required".into())
    } else {
        Ok(())
    }
}

pub(crate) fn stage(data: &Path, job: &str) -> Result<PathBuf> {
    if !valid_id(job) {
        return Err("cloud_invalid_job".into());
    }
    let _guard = fs::guard(data)?;
    let base = data.join("cloud");
    if !base.exists() {
        std::fs::create_dir(&base).map_err(|_| "cloud_cache_unavailable")?;
    }
    let _base = fs::guard(&base)?;
    let path = base.join(job);
    if !path.exists() {
        std::fs::create_dir(&path).map_err(|_| "cloud_cache_unavailable")?;
    }
    fs::guard(&path)?;
    Ok(path)
}
fn write_cipher(path: &Path, account: &str, key: &Key, plain: &[u8]) -> Result<ObjectRef> {
    let object_id = id();
    let bytes = key.seal(&context(account, &object_id), plain)?;
    let _guard = fs::guard(path)?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path.join(&object_id))
        .map_err(|_| "cloud_cache_write_failed")?;
    file.write_all(&bytes)
        .map_err(|_| "cloud_cache_write_failed")?;
    file.sync_all().map_err(|_| "cloud_cache_write_failed")?;
    Ok(ObjectRef {
        id: object_id,
        size: bytes.len(),
        digest: hash(&bytes),
        plain_size: plain.len(),
    })
}
fn validate_object(object: &ObjectRef) -> Result<()> {
    if !valid_id(&object.id)
        || !valid_hash(&object.digest)
        || object.plain_size > CHUNK_BYTES
        || object.size != object.plain_size + ENVELOPE_OVERHEAD
    {
        return Err("cloud_invalid_descriptor".into());
    }
    Ok(())
}
pub(super) fn canonical_manifest(mut m: Manifest, binding: &Binding) -> Result<Manifest> {
    let mapping: BTreeMap<String, String> =
        serde_json::from_str(&binding.root_map_json).map_err(|_| "cloud_root_mapping_invalid")?;
    for entry in &mut m.files {
        entry.root_id = mapping
            .iter()
            .find(|(_, local)| *local == &entry.root_id)
            .map(|(remote, _)| remote.clone())
            .ok_or("cloud_root_mapping_invalid")?;
    }
    m.files
        .sort_by(|a, b| (&a.root_id, &a.path).cmp(&(&b.root_id, &b.path)));
    m.profile_id = binding.remote_profile_id.clone();
    m.game_id = binding.remote_profile_id.clone();
    m.content_hash = Manifest::content_identity(&m.files)?;
    m.validate()?;
    Ok(m)
}
impl CloudService {
    pub(crate) async fn local_identity(
        &self,
        binding: &Binding,
        snapshot: &str,
        key: &Key,
    ) -> Result<String> {
        let m = canonical_manifest(self.saves.manifest(snapshot).await?, binding)?;
        Ok(key.content_identity(&m.content_hash))
    }
    pub(crate) async fn prepare_upload(
        &self,
        account: &AccountBinding,
        binding: &Binding,
        job: &Job,
        snapshot: &str,
        expected: Option<String>,
        key: Key,
    ) -> Result<UploadPlan> {
        if let Some(plan) = &job.transfer_json {
            let plan: UploadPlan =
                serde_json::from_str(plan).map_err(|_| "cloud_invalid_transfer")?;
            if plan.local_id != snapshot || plan.expected != expected {
                return Err("cloud_stale_transfer_review_required".into());
            }
            return Ok(plan);
        }
        self.saves.verify(snapshot.into()).await?;
        let original = self.saves.manifest(snapshot).await?;
        let mut files = BTreeMap::new();
        for entry in &original.files {
            if !files.contains_key(&entry.hash) {
                files.insert(
                    entry.hash.clone(),
                    self.saves.verified_content(snapshot, &entry.hash).await?,
                );
            }
        }
        let manifest = canonical_manifest(original, binding)?;
        let roots: BTreeMap<String, String> = serde_json::from_str(&binding.root_map_json)
            .map_err(|_| "cloud_root_mapping_invalid")?;
        let roots: Vec<String> = roots.into_keys().collect();
        let data = self.data.clone();
        let cancel = self.cancel.clone();
        let account_id = account.account_id.clone();
        let job_id = job.id.clone();
        let local_id = snapshot.to_owned();
        let parent = binding
            .baseline_remote_id
            .clone()
            .or_else(|| expected.clone());
        let advance = job.action != "keep_both";
        let preserved = job.action != "sync";
        let plan = tokio::task::spawn_blocking(move || {
            let path = stage(&data, &job_id)?;
            // A single transfer is bounded by the Phase 11 snapshot cap; an
            // interrupted preparation is cleared before retry, never appended.
            cleanup(&path)?;
            reserve_cache(
                &data,
                manifest.files.iter().map(|f| f.size).sum::<u64>() + 8 * 1024 * 1024,
            )?;
            let path = stage(&data, &job_id)?;
            let _guard = fs::guard(&path)?;
            let mut descriptor = Descriptor {
                version: 1,
                roots,
                manifest,
                chunks: BTreeMap::new(),
            };
            let mut objects = vec![];
            for (digest, mut file) in files {
                fs::check_cancel(&cancel)?;
                let mut chunks = vec![];
                loop {
                    let mut buffer = zeroize::Zeroizing::new(vec![0; CHUNK_BYTES]);
                    let mut size = 0;
                    while size < CHUNK_BYTES {
                        let read = file
                            .read(&mut buffer[size..])
                            .map_err(|_| "cloud_snapshot_read_failed")?;
                        if read == 0 {
                            break;
                        }
                        size += read;
                    }
                    if size == 0 {
                        break;
                    }
                    fs::check_cancel(&cancel)?;
                    let object = write_cipher(&path, &account_id, &key, &buffer[..size])?;
                    chunks.push(object.clone());
                    objects.push(object);
                }
                descriptor.chunks.insert(digest, chunks);
            }
            let encoded = zeroize::Zeroizing::new(json(&descriptor)?);
            let object = write_cipher(&path, &account_id, &key, encoded.as_bytes())?;
            let manifest_object = object.id.clone();
            objects.push(object);
            Ok::<_, String>(UploadPlan {
                local_id,
                snapshot_id: job_id,
                parent,
                expected,
                advance,
                preserved,
                content_id: key.content_identity(&descriptor.manifest.content_hash),
                captured_at: descriptor.manifest.created_at,
                manifest_object,
                objects,
            })
        })
        .await
        .map_err(|_| "cloud_worker_failed")??;
        sqlx::query("UPDATE cloud_jobs SET transfer_json=? WHERE id=?")
            .bind(json(&plan)?)
            .bind(&job.id)
            .execute(&self.pool)
            .await
            .map_err(db)?;
        Ok(plan)
    }
    pub(crate) async fn upload(
        &self,
        account: &AccountBinding,
        credentials: &Credentials,
        remote: &Remote,
        binding: &Binding,
        job: &Job,
        plan: &UploadPlan,
    ) -> Result<()> {
        let path = stage(&self.data, &job.id)?;
        for object in &plan.objects {
            remote.check()?;
            validate_object(object)?;
            let reserve:Value=remote.json(Method::POST,"/v1/objects/reserve",Some(&credentials.token),Some(&serde_json::json!({"id":object.id,"size":object.size,"digest":object.digest}))).await?;
            if reserve.get("state").and_then(Value::as_str) == Some("ready") {
                continue;
            }
            let grant: Value = remote
                .json(
                    Method::POST,
                    "/v1/grants",
                    Some(&credentials.token),
                    Some(&serde_json::json!({"objectId":object.id,"operation":"put"})),
                )
                .await?;
            let grant = grant
                .get("grant")
                .and_then(Value::as_str)
                .ok_or("cloud_invalid_response")?;
            let bytes = {
                let _guard = fs::guard(&path)?;
                let mut bytes = vec![];
                fs::open_read(&path.join(&object.id))?
                    .take((CHUNK_BYTES + ENVELOPE_OVERHEAD + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "cloud_cache_read_failed")?;
                bytes
            };
            if bytes.len() != object.size || hash(&bytes) != object.digest {
                return Err("cloud_cache_corrupt".into());
            }
            remote
                .request(
                    Method::PUT,
                    &format!("/v1/objects/{}", object.id),
                    Some(&credentials.token),
                    Some(grant),
                    Some(bytes),
                    4096,
                )
                .await?;
        }
        let _:Value=remote.json(Method::POST,"/v1/snapshots",Some(&credentials.token),Some(&serde_json::json!({"id":plan.snapshot_id,"profileId":binding.remote_profile_id,"parentId":plan.parent,"expectedHead":plan.expected,"advance":plan.advance,"preserved":plan.preserved,"manifestObject":plan.manifest_object,"contentId":plan.content_id,"capturedAt":plan.captured_at,"objects":plan.objects.iter().map(|o| &o.id).collect::<Vec<_>>()}))).await?;
        let _ = account; // Account binding is also authenticated by each scoped token/grant.
        Ok(())
    }
    pub(crate) async fn download_object(
        &self,
        account: &AccountBinding,
        credentials: &Credentials,
        remote: &Remote,
        key: &Key,
        object_id: &str,
        expected: Option<&ObjectRef>,
    ) -> Result<zeroize::Zeroizing<Vec<u8>>> {
        if !valid_id(object_id) {
            return Err("cloud_invalid_descriptor".into());
        }
        if let Some(expected) = expected {
            validate_object(expected)?;
        }
        let grant: Value = remote
            .json(
                Method::POST,
                "/v1/grants",
                Some(&credentials.token),
                Some(&serde_json::json!({"objectId":object_id,"operation":"get"})),
            )
            .await?;
        let grant = grant
            .get("grant")
            .and_then(Value::as_str)
            .ok_or("cloud_invalid_response")?;
        let bytes = remote
            .request(
                Method::GET,
                &format!("/v1/objects/{object_id}"),
                Some(&credentials.token),
                Some(grant),
                None,
                CHUNK_BYTES + ENVELOPE_OVERHEAD,
            )
            .await?;
        if expected.is_some_and(|o| bytes.len() != o.size || hash(&bytes) != o.digest) {
            return Err("cloud_ciphertext_mismatch".into());
        }
        key.open(&context(&account.account_id, object_id), &bytes)
    }
    pub(crate) async fn descriptor(
        &self,
        snapshot: &RemoteSnapshot,
        account: &AccountBinding,
        credentials: &Credentials,
        remote: &Remote,
        key: &Key,
    ) -> Result<Descriptor> {
        let bytes = self
            .download_object(
                account,
                credentials,
                remote,
                key,
                &snapshot.manifest_object,
                None,
            )
            .await?;
        let descriptor: Descriptor =
            serde_json::from_slice(&bytes).map_err(|_| "cloud_invalid_descriptor")?;
        descriptor.manifest.validate()?;
        if descriptor.version != 1
            || key.content_identity(&descriptor.manifest.content_hash) != snapshot.content_id
            || descriptor.chunks.len() > 4096
        {
            return Err("cloud_invalid_descriptor".into());
        }
        if descriptor.roots.is_empty()
            || descriptor.roots.len() > crate::saves::model::MAX_ROOTS
            || descriptor.roots.iter().any(|r| !valid_id(r))
            || descriptor.roots.iter().collect::<BTreeSet<_>>().len() != descriptor.roots.len()
            || descriptor
                .manifest
                .files
                .iter()
                .any(|f| !descriptor.roots.contains(&f.root_id))
        {
            return Err("cloud_invalid_descriptor".into());
        }
        let mut objects = BTreeSet::new();
        let mut total = 0u64;
        let expected: BTreeSet<_> = descriptor.manifest.files.iter().map(|e| &e.hash).collect();
        if expected != descriptor.chunks.keys().collect() {
            return Err("cloud_invalid_descriptor".into());
        }
        for (hash, chunks) in &descriptor.chunks {
            let mut size = 0u64;
            for chunk in chunks {
                validate_object(chunk)?;
                if !objects.insert(&chunk.id) || objects.len() > 8192 {
                    return Err("cloud_invalid_descriptor".into());
                }
                size = size
                    .checked_add(chunk.plain_size as u64)
                    .ok_or("cloud_size_limit")?;
            }
            if descriptor
                .manifest
                .files
                .iter()
                .any(|f| &f.hash == hash && f.size != size)
            {
                return Err("cloud_invalid_descriptor".into());
            }
            total = total.checked_add(size).ok_or("cloud_size_limit")?;
        }
        if total > MAX_SNAPSHOT_BYTES {
            return Err("cloud_size_limit".into());
        }
        Ok(descriptor)
    }
    // Explicit trust inputs: account/token, authenticated key, immutable source
    // snapshot and approved destination binding. Avoid an ambient global context.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn download(
        &self,
        snapshot: &RemoteSnapshot,
        binding: &Binding,
        job: &Job,
        account: &AccountBinding,
        credentials: &Credentials,
        remote: &Remote,
        key: &Key,
    ) -> Result<String> {
        let existing:Option<String>=sqlx::query_scalar("SELECT c.local_snapshot_id FROM cloud_imports c JOIN save_snapshots s ON s.id=c.local_snapshot_id WHERE c.remote_snapshot_id=? AND c.profile_id=? AND s.state!='pruned'").bind(&snapshot.id).bind(&binding.profile_id).fetch_optional(&self.pool).await.map_err(db)?;
        if let Some(existing) = existing {
            self.saves.verify(existing.clone()).await?;
            return Ok(existing);
        }
        let descriptor = self
            .descriptor(snapshot, account, credentials, remote, key)
            .await?;
        if descriptor.manifest.profile_id != binding.remote_profile_id {
            return Err("cloud_profile_mismatch".into());
        }
        reserve_cache(
            &self.data,
            descriptor
                .manifest
                .files
                .iter()
                .map(|f| f.size)
                .sum::<u64>(),
        )?;
        let path = stage(&self.data, &job.id)?;
        let _guard = fs::guard(&path)?;
        let mut files = BTreeMap::<String, File>::new();
        for (hash, chunks) in &descriptor.chunks {
            let target = path.join(format!("plain-{hash}"));
            // Previous interrupted downloads are verified before reuse. No arbitrary path input.
            if target.exists() {
                let mut file = fs::open_read(&target)?;
                let size = chunks.iter().map(|c| c.plain_size as u64).sum();
                if fs::hash_file(&mut file, size, &self.cancel).is_ok_and(|digest| digest == *hash)
                {
                    files.insert(hash.clone(), file);
                    continue;
                }
                drop(file);
                remote.check()?;
                fs::delete_handle(fs::movable(&target, false)?)?;
            }
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&target)
                .map_err(|_| "cloud_cache_write_failed")?;
            for chunk in chunks {
                remote.check()?;
                let plain = self
                    .download_object(account, credentials, remote, key, &chunk.id, Some(chunk))
                    .await?;
                file.write_all(&plain)
                    .map_err(|_| "cloud_cache_write_failed")?;
            }
            file.sync_all().map_err(|_| "cloud_cache_write_failed")?;
            drop(file);
            files.insert(hash.clone(), fs::open_read(&target)?);
        }
        let mapping = serde_json::from_str(&binding.root_map_json)
            .map_err(|_| "cloud_root_mapping_invalid")?;
        let imported = self
            .saves
            .import_verified(
                binding.profile_id.clone(),
                job.id.clone(),
                descriptor.manifest,
                mapping,
                files,
            )
            .await?;
        sqlx::query("INSERT INTO cloud_imports(remote_snapshot_id,local_snapshot_id,profile_id) VALUES(?,?,?) ON CONFLICT(remote_snapshot_id) DO UPDATE SET local_snapshot_id=excluded.local_snapshot_id WHERE cloud_imports.profile_id=excluded.profile_id").bind(&snapshot.id).bind(&imported).bind(&binding.profile_id).execute(&self.pool).await.map_err(db)?;
        Ok(imported)
    }
}

/// Remove only this generated, flat staging directory after validating every child.
pub(crate) fn cleanup(path: &Path) -> Result<()> {
    let guard = fs::guard(path)?;
    let mut files = vec![];
    for entry in std::fs::read_dir(path)
        .map_err(|_| "cloud_cache_unavailable")?
        .take(16385)
    {
        let entry = entry.map_err(|_| "cloud_cache_unavailable")?;
        let name = entry.file_name();
        let name = name.to_str().ok_or("cloud_cache_unexpected_entry")?;
        if !(valid_id(name) || name.strip_prefix("plain-").is_some_and(valid_hash))
            || files.len() >= 16384
        {
            return Err("cloud_cache_unexpected_entry".into());
        }
        files.push(fs::movable(&entry.path(), false)?);
    }
    for file in files {
        fs::delete_handle(file)?;
    }
    drop(guard);
    std::fs::remove_dir(path).map_err(|_| "cloud_cache_cleanup_failed".into())
}
