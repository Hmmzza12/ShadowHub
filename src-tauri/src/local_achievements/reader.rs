//! No raw content escapes this reader/evaluator boundary into logs or audit text.
use super::rules::{Format, Observation, MAX_FILE_BYTES};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Read,
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApprovedFile {
    pub path: PathBuf,
    pub identity: String,
}
pub struct Evidence {
    pub value: Value,
    pub hash: String,
    pub modified_at: i64,
}

pub fn approve(path: &Path) -> Result<ApprovedFile, String> {
    validate_path(path)?;
    let file = open(path)?;
    let (resolved, identity) = identity(&file)?;
    validate_path(&resolved)?;
    if !file.metadata().map_err(|_| "file_unavailable")?.is_file() {
        return Err("not_regular_file".into());
    }
    // No evidence contents are read while asking for approval.
    Ok(ApprovedFile {
        path: resolved,
        identity,
    })
}
fn validate_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("absolute_exact_path_required".into());
    }
    #[cfg(windows)]
    super::windows::validate_local_path(path)?;
    crate::extensions::service::reject_links(path)
}
#[cfg(windows)]
fn open(path: &Path) -> Result<File, String> {
    super::windows::open(path)
}
#[cfg(not(windows))]
fn open(_path: &Path) -> Result<File, String> {
    Err("unsupported_os".into())
}
#[cfg(windows)]
fn identity(file: &File) -> Result<(PathBuf, String), String> {
    super::windows::identity(file)
}
#[cfg(not(windows))]
fn identity(_file: &File) -> Result<(PathBuf, String), String> {
    Err("unsupported_os".into())
}

pub fn read(
    grant: &ApprovedFile,
    observation: &Observation,
    profile: &str,
    now: i64,
) -> Result<Evidence, String> {
    read_inner(grant, observation, profile, now, || {})
}
fn read_inner(
    grant: &ApprovedFile,
    observation: &Observation,
    profile: &str,
    now: i64,
    after_open: impl FnOnce(),
) -> Result<Evidence, String> {
    validate_path(&grant.path)?;
    let mut file = open(&grant.path)?;
    let (path, id) = identity(&file)?;
    if path != grant.path || id != grant.identity {
        return Err("file_replaced_reapprove".into());
    }
    let before = file.metadata().map_err(|_| "file_unavailable")?;
    if !before.is_file() || before.len() > MAX_FILE_BYTES as u64 {
        return Err("file_size_limit".into());
    }
    let modified = before.modified().map_err(|_| "file_time_unavailable")?;
    let modified_at = i64::try_from(
        modified
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "invalid_clock")?
            .as_millis(),
    )
    .map_err(|_| "invalid_clock")?;
    if now < modified_at
        || now.saturating_sub(modified_at) > i64::from(observation.max_age_seconds) * 1000
    {
        return Err("stale_or_future_evidence".into());
    }
    let mut bytes = Vec::new();
    after_open();
    (&mut file)
        .take((MAX_FILE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "file_read_failed")?;
    let after = file.metadata().map_err(|_| "file_unavailable")?;
    if bytes.len() > MAX_FILE_BYTES
        || before.len() != after.len()
        || after.len() != bytes.len() as u64
        || after.modified().ok() != Some(modified)
        || identity(&file)? != (path, id)
    {
        return Err("unstable_file".into());
    }
    // Reopening checks replacement at the path during a shared-handle read.
    if approve(&grant.path)? != *grant {
        return Err("file_replaced_reapprove".into());
    }
    let value = decode(&bytes, &observation.format)?;
    let matches_profile = match observation.format {
        Format::Json => {
            value
                .pointer(&observation.profile_selector)
                .and_then(Value::as_str)
                == Some(profile)
        }
        Format::Ini => {
            value
                .get(&observation.profile_selector)
                .and_then(Value::as_str)
                == Some(profile)
        }
        Format::Text | Format::Log => value.as_str().is_some_and(|s| {
            s.lines()
                .filter(|l| l.starts_with(&observation.profile_selector))
                .collect::<Vec<_>>()
                == vec![format!("{}{profile}", observation.profile_selector).as_str()]
        }),
    };
    if !matches_profile {
        return Err("profile_mismatch".into());
    }
    Ok(Evidence {
        value,
        hash: format!("{:x}", Sha256::digest(bytes)),
        modified_at,
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn path_replacement_during_shared_read_never_becomes_evidence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("save.json");
        std::fs::write(&path, br#"{"profile":"a","win":true}"#).unwrap();
        let grant = approve(&path).unwrap();
        let observation = Observation {
            id: "save".into(),
            label: "Save".into(),
            reason: "Fixture".into(),
            format: Format::Json,
            profile_selector: "/profile".into(),
            max_age_seconds: 60,
        };
        let result = read_inner(
            &grant,
            &observation,
            "a",
            crate::extensions::service::now(),
            || {
                std::fs::rename(&path, dir.path().join("previous.json")).unwrap();
                std::fs::write(&path, br#"{"profile":"a","win":true}"#).unwrap();
            },
        );
        assert!(matches!(
            result.err().as_deref(),
            Some("file_replaced_reapprove" | "unstable_file")
        ));
    }
}

pub fn decode(bytes: &[u8], format: &Format) -> Result<Value, String> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err("file_size_limit".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid_utf8")?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || text.lines().count() > 4096
        || text.lines().any(|l| l.len() > 16384)
    {
        return Err("text_limit_or_binary".into());
    }
    match format {
        Format::Json => {
            // Preflight depth before recursive serde parsing, respecting quoted strings.
            let (mut depth, mut quoted, mut escape) = (0usize, false, false);
            for c in text.chars() {
                if quoted {
                    if escape {
                        escape = false;
                    } else if c == '\\' {
                        escape = true;
                    } else if c == '"' {
                        quoted = false;
                    }
                } else {
                    match c {
                        '"' => quoted = true,
                        '{' | '[' => {
                            depth += 1;
                            if depth > 16 {
                                return Err("json_depth_limit".into());
                            }
                        }
                        '}' | ']' => depth = depth.saturating_sub(1),
                        _ => {}
                    }
                }
            }
            let value = serde_json::from_str::<UniqueJson>(text)
                .map_err(|_| "malformed_or_ambiguous_json")?
                .0;
            if !value.is_object() {
                return Err("json_object_required".into());
            }
            Ok(value)
        }
        Format::Text | Format::Log => Ok(Value::String(text.into())),
        Format::Ini => {
            let mut values = serde_json::Map::new();
            let mut section = String::new();
            for line in text.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with([';', '#']) {
                    continue;
                }
                if line.starts_with('[') && line.ends_with(']') {
                    section = line[1..line.len() - 1].to_owned();
                    if section.is_empty() || section.len() > 80 {
                        return Err("malformed_ini".into());
                    }
                    continue;
                }
                let (key, value) = line.split_once('=').ok_or("malformed_ini")?;
                let key = key.trim();
                if key.is_empty() || key.len() > 80 {
                    return Err("malformed_ini".into());
                }
                let key = if section.is_empty() {
                    key.into()
                } else {
                    format!("{section}.{key}")
                };
                let value = value.trim();
                // INI values remain strings: packs must opt into string comparisons.
                if values.insert(key, Value::String(value.into())).is_some() {
                    return Err("duplicate_ini_key".into());
                }
            }
            Ok(Value::Object(values))
        }
    }
}

// serde_json::Value normally keeps the last duplicate key. Evidence must not
// depend on an ambiguous producer/parser disagreement, including nested objects.
struct UniqueJson(Value);
impl<'de> Deserialize<'de> for UniqueJson {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = UniqueJson;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("unambiguous JSON")
            }
            fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Self::Value, E> {
                serde_json::Number::from_f64(v)
                    .map(|n| UniqueJson(Value::Number(n)))
                    .ok_or_else(|| E::custom("nonfinite"))
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(UniqueJson(v.into()))
            }
            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(UniqueJson(Value::Null))
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut a: A,
            ) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(v) = a.next_element::<UniqueJson>()? {
                    out.push(v.0);
                }
                Ok(UniqueJson(Value::Array(out)))
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut a: A,
            ) -> Result<Self::Value, A::Error> {
                let mut out = serde_json::Map::new();
                while let Some((k, v)) = a.next_entry::<String, UniqueJson>()? {
                    if out.insert(k, v.0).is_some() {
                        return Err(serde::de::Error::custom("duplicate key"));
                    }
                }
                Ok(UniqueJson(Value::Object(out)))
            }
        }
        d.deserialize_any(Visitor)
    }
}
