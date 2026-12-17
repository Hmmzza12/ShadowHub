use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_FILES: usize = 4096;
pub const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
pub const MAX_SNAPSHOT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_ROOTS: usize = 16;
pub type Result<T> = std::result::Result<T, String>;
pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok() && id.len() == 36
}
pub fn valid_hash(h: &str) -> bool {
    h.len() == 64
        && h.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub fn json<T: Serialize>(v: &T) -> Result<String> {
    serde_json::to_string(v).map_err(|_| "save_encoding_failed".into())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    pub game_id: String,
    pub game_source_id: Option<String>,
    pub name: String,
    pub active: bool,
    pub auto_backup: bool,
    pub created_at: i64,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Root {
    pub id: String,
    pub profile_id: String,
    pub path: String,
    pub kind: String,
    pub identity: String,
    pub origin: String,
    pub confidence: String,
    pub filters_json: String,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filters {
    /// Simple suffixes (e.g. .sav), never scripts or recursive glob engines.
    pub extensions: Vec<String>,
    pub include: Vec<String>,
    pub exclude: Vec<String>,
}
impl Filters {
    pub fn validate(&self) -> Result<()> {
        if self.extensions.len() + self.include.len() + self.exclude.len() > 64 {
            return Err("save_filter_limit".into());
        }
        for extension in &self.extensions {
            if !extension.starts_with('.')
                || extension.len() > 16
                || !extension[1..].bytes().all(|b| b.is_ascii_alphanumeric())
            {
                return Err("invalid_save_extension".into());
            }
        }
        for pattern in self.include.iter().chain(&self.exclude) {
            let plain = pattern.strip_prefix('*').unwrap_or(pattern);
            if plain.is_empty()
                || plain.len() > 128
                || plain.contains(['*', '?', '/', '\\', ':'])
                || plain.chars().any(char::is_control)
            {
                return Err("unsupported_save_pattern".into());
            }
        }
        Ok(())
    }
    pub fn accepts(&self, path: &str) -> bool {
        let name = path.rsplit('/').next().unwrap_or(path).to_lowercase();
        let matches = |p: &String| {
            let p = p.to_lowercase();
            p.strip_prefix('*').map_or(name == p, |s| name.ends_with(s))
        };
        (self.extensions.is_empty()
            || self
                .extensions
                .iter()
                .any(|e| name.ends_with(&e.to_lowercase())))
            && (self.include.is_empty() || self.include.iter().any(matches))
            && !self.exclude.iter().any(matches)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub root_id: String,
    pub path: String,
    pub size: u64,
    pub hash: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub version: u32,
    pub id: String,
    pub game_id: String,
    pub profile_id: String,
    pub created_at: i64,
    pub reason: String,
    pub parent_id: Option<String>,
    pub content_hash: String,
    pub files: Vec<Entry>,
}
impl Manifest {
    pub fn content_identity(files: &[Entry]) -> Result<String> {
        Ok(hash(json(&files)?.as_bytes()))
    }
    pub fn validate(&self) -> Result<()> {
        if self.version != 1
            || !valid_id(&self.id)
            || !valid_id(&self.profile_id)
            || self.game_id.is_empty()
            || self.game_id.len() > 512
            || self.created_at < 0
            || self.files.len() > MAX_FILES
            || !valid_hash(&self.content_hash)
            || self.parent_id.as_ref().is_some_and(|s| !valid_id(s))
            || !matches!(
                self.reason.as_str(),
                "manual" | "post_session" | "pre_restore" | "external"
            )
        {
            return Err("invalid_save_manifest".into());
        }
        let mut keys = BTreeSet::new();
        let mut total = 0u64;
        for f in &self.files {
            if !valid_id(&f.root_id)
                || !valid_relative(&f.path)
                || !valid_hash(&f.hash)
                || f.size > MAX_FILE_BYTES
                || !keys.insert((&f.root_id, f.path.to_lowercase()))
            {
                return Err("invalid_save_entry".into());
            }
            total = total.checked_add(f.size).ok_or("save_size_limit")?;
        }
        if total > MAX_SNAPSHOT_BYTES || Self::content_identity(&self.files)? != self.content_hash {
            return Err("save_manifest_integrity".into());
        }
        Ok(())
    }
    pub fn changed(&self, other: Option<&Self>) -> usize {
        let old: BTreeMap<_, _> = other
            .into_iter()
            .flat_map(|m| m.files.iter())
            .map(|f| ((&f.root_id, &f.path), (&f.hash, f.size)))
            .collect();
        let new: BTreeMap<_, _> = self
            .files
            .iter()
            .map(|f| ((&f.root_id, &f.path), (&f.hash, f.size)))
            .collect();
        old.keys()
            .chain(new.keys())
            .collect::<BTreeSet<_>>()
            .iter()
            .filter(|k| old.get(**k) != new.get(**k))
            .count()
    }
}
pub fn valid_relative(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 2048
        && !path.contains(['\\', ':'])
        && path.split('/').all(|c| {
            !c.is_empty()
                && c != "."
                && c != ".."
                && !c.ends_with(['.', ' '])
                && !c.chars().any(|c| c.is_control() || "<>\"|?*".contains(c))
                && !matches!(
                    c.split('.')
                        .next()
                        .unwrap_or("")
                        .to_ascii_uppercase()
                        .as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                )
        })
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub id: String,
    pub profile_id: String,
    pub created_at: i64,
    pub reason: String,
    pub parent_id: Option<String>,
    pub content_hash: String,
    pub manifest_json: String,
    pub total_bytes: i64,
    pub changed_files: i64,
    pub pinned: bool,
    pub state: String,
}
#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotHeader {
    pub id: String,
    pub profile_id: String,
    pub created_at: i64,
    pub reason: String,
    pub parent_id: Option<String>,
    pub content_hash: String,
    pub total_bytes: i64,
    pub changed_files: i64,
    pub pinned: bool,
    pub state: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreJob {
    pub id: String,
    pub profile_id: String,
    pub snapshot_id: String,
    pub safety_id: String,
    pub created_at: i64,
    pub state: String,
    pub journal_json: String,
    pub error_code: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub auto_backup: bool,
    pub keep_latest: i64,
    pub daily_days: i64,
    pub cap_bytes: Option<i64>,
    /// Size limit per game (Settings redesign): a bigger save is skipped, and its Saves card says why.
    #[serde(default)]
    #[sqlx(default)]
    pub game_cap_bytes: Option<i64>,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            auto_backup: true,
            keep_latest: 10,
            daily_days: 30,
            cap_bytes: None,
            game_cap_bytes: None,
        }
    }
}
impl Settings {
    pub fn validate(&self) -> Result<()> {
        if !(2..=1000).contains(&self.keep_latest)
            || !(0..=3650).contains(&self.daily_days)
            || self.cap_bytes.is_some_and(|v| v < 1048576)
            || self.game_cap_bytes.is_some_and(|v| v < 1048576)
        {
            Err("invalid_save_policy".into())
        } else {
            Ok(())
        }
    }
}
