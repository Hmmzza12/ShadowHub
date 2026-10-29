//! The library document: user decisions shared between PCs, encrypted end to end
//! like saves. Provider and source data never enter it; each PC re-derives them.
//! Unknown sections and fields written by a newer version round-trip untouched,
//! so an older PC never drops data it cannot interpret yet.
use super::keys;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const SCHEMA: &str = "shadowhub.library";
pub const VERSION: u32 = 1;
pub const MAX_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_VALUE: usize = 65_536;
pub const MAX_ENTRIES: usize = 100_000;
pub const MAX_SESSIONS: usize = 500_000;
/// Settings that follow the user between PCs. Controller, fullscreen, tile size,
/// local backup and every path or credential stay on each PC (D21).
pub const SETTINGS: &[&str] = &["theme", "libraryLayout", "reduceMotion"];

/// Edit time of one value: wall time in ms, a counter for edits within the same
/// millisecond, and the device that made it. Ordered by these three fields.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Stamp {
    pub time: i64,
    pub counter: u32,
    pub device: String,
}

/// A last-writer-wins value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Register<T> {
    pub value: T,
    pub at: Stamp,
}
impl<T> Register<T> {
    pub fn new(value: T, at: Stamp) -> Self {
        Self { value, at }
    }
}

/// A chosen provider image: each PC downloads and caches it itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Artwork {
    pub provider: String,
    pub url: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameEntry {
    /// Every portable key of the game; two entries sharing any key are one game.
    pub keys: BTreeSet<String>,
    /// The game's title as last seen, shown on PCs that do not have the game.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Register<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite: Option<Register<bool>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<Register<bool>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<Register<Option<String>>>,
    /// User-edited title and metadata fields (JSON text). `None` means the user
    /// cleared the field.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub fields: BTreeMap<String, Register<Option<String>>>,
    /// Chosen artwork per kind. `None` means "back to the default choice".
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub artwork: BTreeMap<String, Register<Option<Artwork>>>,
    /// Manual metadata matches per provider. `None` means "provider disabled".
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub matches: BTreeMap<String, Register<Option<String>>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// A finished play session. Sessions are only ever added.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Session {
    pub game: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub device: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub schema: String,
    pub version: u32,
    #[serde(default)]
    pub games: BTreeMap<String, GameEntry>,
    #[serde(default)]
    pub settings: BTreeMap<String, Register<Value>>,
    #[serde(default)]
    pub sessions: BTreeMap<String, Session>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}
impl Default for Document {
    fn default() -> Self {
        Self {
            schema: SCHEMA.into(),
            version: VERSION,
            games: BTreeMap::new(),
            settings: BTreeMap::new(),
            sessions: BTreeMap::new(),
            extra: BTreeMap::new(),
        }
    }
}

fn text(value: &str, max: usize) -> bool {
    value.len() <= max
        && !value
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
}
fn stamp(at: &Stamp) -> bool {
    at.time >= 0 && !at.device.is_empty() && text(&at.device, 128)
}

impl Document {
    /// Canonical bytes: struct fields in declaration order, every map sorted.
    pub fn encode(&self) -> Result<Vec<u8>, &'static str> {
        self.validate()?;
        let bytes = serde_json::to_vec(self).map_err(|_| "cloud_library_invalid")?;
        if bytes.len() > MAX_BYTES {
            return Err("cloud_library_too_large");
        }
        Ok(bytes)
    }
    pub fn decode(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() > MAX_BYTES {
            return Err("cloud_library_too_large");
        }
        let header: Value = serde_json::from_slice(bytes).map_err(|_| "cloud_library_invalid")?;
        if header.get("schema").and_then(Value::as_str) != Some(SCHEMA) {
            return Err("cloud_library_invalid");
        }
        // A newer major version may change meanings: download only, never merge.
        match header.get("version").and_then(Value::as_u64) {
            Some(v) if v > u64::from(VERSION) => return Err("cloud_library_newer_version"),
            Some(_) => {}
            None => return Err("cloud_library_invalid"),
        }
        let document: Document =
            serde_json::from_value(header).map_err(|_| "cloud_library_invalid")?;
        document.validate()?;
        Ok(document)
    }
    pub fn validate(&self) -> Result<(), &'static str> {
        let invalid = Err("cloud_library_invalid");
        if self.schema != SCHEMA || self.version != VERSION {
            return invalid;
        }
        if self.games.len() > MAX_ENTRIES || self.sessions.len() > MAX_SESSIONS {
            return Err("cloud_library_too_large");
        }
        for (key, entry) in &self.games {
            if !entry.keys.contains(key) || !entry.keys.iter().all(|k| keys::valid(k)) {
                return invalid;
            }
            let registers_ok = entry
                .name
                .as_ref()
                .is_none_or(|r| stamp(&r.at) && text(&r.value, 1024))
                && entry.favorite.as_ref().is_none_or(|r| stamp(&r.at))
                && entry.hidden.as_ref().is_none_or(|r| stamp(&r.at))
                && entry.status.as_ref().is_none_or(|r| {
                    stamp(&r.at)
                        && r.value.as_deref().is_none_or(|s| {
                            ["wanted", "backlog", "playing", "completed"].contains(&s)
                        })
                })
                && entry.fields.iter().all(|(name, r)| {
                    text(name, 128)
                        && stamp(&r.at)
                        && r.value.as_deref().is_none_or(|v| text(v, MAX_VALUE))
                })
                && entry.artwork.iter().all(|(kind, r)| {
                    text(kind, 32)
                        && stamp(&r.at)
                        && r.value
                            .as_ref()
                            .is_none_or(|a| text(&a.provider, 128) && text(&a.url, 4096))
                })
                && entry.matches.iter().all(|(provider, r)| {
                    text(provider, 128)
                        && stamp(&r.at)
                        && r.value.as_deref().is_none_or(|m| text(m, 512))
                });
            if !registers_ok {
                return invalid;
            }
        }
        for (key, register) in &self.settings {
            if !text(key, 64) || !stamp(&register.at) {
                return invalid;
            }
        }
        for (id, session) in &self.sessions {
            if !text(id, 128)
                || !keys::valid(&session.game)
                || session.ended_at < session.started_at
                || session.started_at < 0
                || !text(&session.device, 128)
            {
                return invalid;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(time: i64, device: &str) -> Stamp {
        Stamp {
            time,
            counter: 0,
            device: device.into(),
        }
    }
    fn sample() -> Document {
        let mut document = Document::default();
        let key = "store:steam:431960".to_string();
        document.games.insert(
            key.clone(),
            GameEntry {
                keys: [key.clone(), "store:epic:x".into()].into(),
                name: Some(Register::new("Hades".into(), at(1, "pc-a"))),
                favorite: Some(Register::new(true, at(2, "pc-a"))),
                status: Some(Register::new(Some("playing".into()), at(3, "pc-b"))),
                fields: [(
                    "title".to_string(),
                    Register::new(Some("\"Hades II\"".into()), at(4, "pc-a")),
                )]
                .into(),
                ..Default::default()
            },
        );
        document.settings.insert(
            "theme".into(),
            Register::new(json!("obsidian"), at(5, "pc-b")),
        );
        document.sessions.insert(
            "s1".into(),
            Session {
                game: key,
                started_at: 10,
                ended_at: 20,
                device: "pc-a".into(),
            },
        );
        document
    }

    #[test]
    fn encoding_is_canonical_and_round_trips() {
        let document = sample();
        let bytes = document.encode().unwrap();
        assert_eq!(Document::decode(&bytes).unwrap(), document);
        assert_eq!(Document::decode(&bytes).unwrap().encode().unwrap(), bytes);
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.starts_with(r#"{"schema":"shadowhub.library","version":1,"games":"#));
        assert!(!text.contains("hidden"), "absent registers are not written");
    }

    #[test]
    fn unknown_sections_and_fields_from_newer_versions_survive_a_round_trip() {
        let mut value = serde_json::to_value(sample()).unwrap();
        value["collections"] = json!({"c1": {"name": "RPGs"}});
        value["games"]["store:steam:431960"]["notes"] =
            json!({"value": "boss at 3", "at": {"time": 9, "counter": 0, "device": "pc-c"}});
        let document = Document::decode(&serde_json::to_vec(&value).unwrap()).unwrap();
        let again: Value = serde_json::from_slice(&document.encode().unwrap()).unwrap();
        assert_eq!(again["collections"], value["collections"]);
        assert_eq!(
            again["games"]["store:steam:431960"]["notes"],
            value["games"]["store:steam:431960"]["notes"]
        );
    }

    #[test]
    fn malformed_newer_or_oversized_documents_are_refused() {
        let good = serde_json::to_value(sample()).unwrap();
        let check = |change: &dyn Fn(&mut Value)| {
            let mut value = good.clone();
            change(&mut value);
            Document::decode(&serde_json::to_vec(&value).unwrap()).unwrap_err()
        };
        assert_eq!(
            check(&|v| v["version"] = json!(2)),
            "cloud_library_newer_version"
        );
        assert_eq!(
            check(&|v| v["schema"] = json!("other")),
            "cloud_library_invalid"
        );
        assert_eq!(
            check(&|v| v
                .as_object_mut()
                .unwrap()
                .remove("version")
                .map(|_| ())
                .unwrap()),
            "cloud_library_invalid"
        );
        // The map key must be one of the entry's keys, and keys must be portable.
        assert_eq!(
            check(&|v| v["games"]["store:steam:431960"]["keys"] = json!(["store:epic:x"])),
            "cloud_library_invalid"
        );
        assert_eq!(
            check(&|v| v["games"]["store:steam:431960"]["keys"] =
                json!(["store:steam:431960", "C:/x"])),
            "cloud_library_invalid"
        );
        assert_eq!(
            check(&|v| v["games"]["store:steam:431960"]["status"]["value"] = json!("deleted")),
            "cloud_library_invalid"
        );
        assert_eq!(
            check(&|v| v["sessions"]["s1"]["endedAt"] = json!(1)),
            "cloud_library_invalid"
        );
        assert_eq!(
            check(&|v| v["games"]["store:steam:431960"]["favorite"]["at"]["device"] = json!("")),
            "cloud_library_invalid"
        );
        assert_eq!(
            check(&|v| v["games"]["store:steam:431960"]["favorite"]["value"] = json!("yes")),
            "cloud_library_invalid"
        );
        assert_eq!(
            Document::decode(&vec![b' '; MAX_BYTES + 1]).unwrap_err(),
            "cloud_library_too_large"
        );
        assert_eq!(
            Document::decode(b"not json").unwrap_err(),
            "cloud_library_invalid"
        );
    }
}
