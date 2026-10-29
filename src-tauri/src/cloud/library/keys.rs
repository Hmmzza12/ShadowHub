//! Portable game keys. Local game IDs are random per PC, so a synced entry names
//! its game by store IDs, catalogue IDs, ROM identity or a generated personal ID.
use std::collections::{BTreeMap, BTreeSet};

/// Stores whose external IDs are stable across PCs. Folder sources are not:
/// their IDs depend on local paths, so those games get personal keys.
pub const STORES: &[&str] = &["steam", "epic", "gog", "ea", "ubisoft", "battle-net"];
pub const MAX_KEY: usize = 512;

fn clean(part: &str) -> Option<&str> {
    let part = part.trim();
    (!part.is_empty() && !part.chars().any(char::is_control)).then_some(part)
}
fn bounded(key: String) -> Option<String> {
    (key.len() <= MAX_KEY).then_some(key)
}

pub fn store(source_type: &str, external_id: &str) -> Option<String> {
    let store = STORES.iter().find(|s| **s == source_type.trim())?;
    bounded(format!("store:{store}:{}", clean(external_id)?))
}
pub fn catalogue(namespace: &str, value: &str) -> Option<String> {
    (namespace.trim() == "igdb").then_some(())?;
    bounded(format!("catalogue:igdb:{}", clean(value)?))
}
/// The path is last because it may contain ':'. Lowercased: ROM folders are
/// matched case-insensitively on Windows. A content hash is a later addition (D9).
pub fn rom(platform: &str, size: u64, normalized_path: &str) -> Option<String> {
    let platform = clean(platform)?;
    if platform.contains(':') {
        return None;
    }
    let path = clean(normalized_path)?.replace('\\', "/").to_lowercase();
    bounded(format!("rom:{}:{size}:{path}", platform.to_lowercase()))
}
pub fn personal(id: &str) -> Option<String> {
    uuid::Uuid::parse_str(id.trim())
        .ok()
        .map(|id| format!("personal:{}", id.hyphenated()))
}
pub fn valid(key: &str) -> bool {
    key.len() <= MAX_KEY
        && !key.chars().any(char::is_control)
        && ["store:", "catalogue:", "rom:", "personal:"]
            .iter()
            .any(|prefix| key.len() > prefix.len() && key.starts_with(prefix))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Resolution {
    Missing,
    Local(String),
    /// Two different local games carry these keys: never guessed.
    Ambiguous,
}

/// Local games by portable key.
#[derive(Default)]
pub struct Index {
    by_key: BTreeMap<String, BTreeSet<String>>,
}
impl Index {
    pub fn insert(&mut self, game: &str, keys: &BTreeSet<String>) {
        for key in keys {
            self.by_key
                .entry(key.clone())
                .or_default()
                .insert(game.to_owned());
        }
    }
    pub fn resolve(&self, keys: &BTreeSet<String>) -> Resolution {
        let games: BTreeSet<&String> = keys
            .iter()
            .filter_map(|key| self.by_key.get(key))
            .flatten()
            .collect();
        match games.len() {
            0 => Resolution::Missing,
            1 => Resolution::Local(games.into_iter().next().unwrap().clone()),
            _ => Resolution::Ambiguous,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(keys: &[&str]) -> BTreeSet<String> {
        keys.iter().map(|k| k.to_string()).collect()
    }

    #[test]
    fn keys_are_portable_and_reject_local_or_malformed_identities() {
        assert_eq!(
            store("steam", " 431960 ").as_deref(),
            Some("store:steam:431960")
        );
        assert_eq!(
            store("battle-net", "Pro:Fenris").as_deref(),
            Some("store:battle-net:Pro:Fenris")
        );
        assert_eq!(store("folder", "C:/Games/x"), None);
        assert_eq!(store("steam", " "), None);
        assert_eq!(store("steam", "a\nb"), None);
        assert_eq!(store("steam", &"9".repeat(600)), None);
        assert_eq!(
            catalogue("igdb", "1942").as_deref(),
            Some("catalogue:igdb:1942")
        );
        assert_eq!(catalogue("rawg", "1942"), None);
        assert_eq!(
            rom("SNES", 524288, r"Zelda\A Link to the Past (USA).sfc").as_deref(),
            Some("rom:snes:524288:zelda/a link to the past (usa).sfc")
        );
        assert_eq!(rom("ps:2", 1, "x.iso"), None);
        let id = uuid::Uuid::new_v4().to_string();
        assert_eq!(personal(&id), Some(format!("personal:{id}")));
        assert_eq!(personal("not-a-uuid"), None);
        for key in [
            "store:steam:1",
            "catalogue:igdb:2",
            "rom:snes:1:x",
            "personal:y",
        ] {
            assert!(valid(key), "{key}");
        }
        for key in ["steam:1", "store:", "", "store:steam:\u{7}"] {
            assert!(!valid(key), "{key}");
        }
    }

    #[test]
    fn any_shared_key_matches_and_two_local_games_are_never_guessed() {
        let mut index = Index::default();
        index.insert("game-a", &set(&["store:steam:1", "store:epic:x"]));
        index.insert("game-b", &set(&["store:gog:7"]));
        assert_eq!(
            index.resolve(&set(&["store:epic:x"])),
            Resolution::Local("game-a".into())
        );
        assert_eq!(
            index.resolve(&set(&["store:steam:1", "store:epic:x"])),
            Resolution::Local("game-a".into())
        );
        assert_eq!(index.resolve(&set(&["store:ea:9"])), Resolution::Missing);
        assert_eq!(
            index.resolve(&set(&["store:steam:1", "store:gog:7"])),
            Resolution::Ambiguous
        );
    }
}
