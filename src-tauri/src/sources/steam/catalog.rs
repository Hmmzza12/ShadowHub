//! What Steam's public store says about an app: whether it is a game, and its name. A person's play is
//! in Steam's own files for every app they have used, installed or not; the store tells the games from the
//! tools, soundtracks and software among them, and gives a game its name, so the library can list the ones
//! that are not installed.

use async_trait::async_trait;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AppKind {
    /// A game, or a demo (it only matters when it was played).
    Game,
    /// The store lists it, but it is not a game: an add-on, software, a soundtrack, a video.
    Other,
    /// The store has no page for it (Steam's runtimes and redistributables, delisted apps).
    Unlisted,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CatalogEntry {
    pub kind: AppKind,
    /// Set for games only.
    pub name: Option<String>,
}

/// The store's answers about the apps asked, from `IStoreBrowseService/GetItems`: `type` 0 is a game and
/// 1 a demo; every other number (4 add-on, 6 software, 11 music, ...) is not a game. An app that is not
/// visible, has no name, or is missing from the answer is unlisted.
pub fn parse_items(value: &serde_json::Value, asked: &[u32]) -> Option<HashMap<u32, CatalogEntry>> {
    let mut answers: HashMap<u32, CatalogEntry> = HashMap::new();
    // An answer of another shape is a failed question, not "none of these is a game".
    let items = value.get("response")?.get("store_items")?.as_array()?;
    for item in items {
        let Some(id) = item
            .get("id")
            .and_then(|id| id.as_u64())
            .and_then(|id| u32::try_from(id).ok())
            .filter(|id| asked.contains(id))
        else {
            continue;
        };
        let listed = item.get("success").and_then(|s| s.as_i64()) == Some(1)
            && item.get("visible").and_then(|v| v.as_bool()) == Some(true);
        let name = item
            .get("name")
            .and_then(|n| n.as_str())
            .map(|n| n.trim().chars().take(200).collect::<String>())
            .filter(|n| !n.is_empty());
        let entry = match (listed, name, item.get("type").and_then(|t| t.as_i64())) {
            (true, Some(name), Some(0 | 1)) => CatalogEntry {
                kind: AppKind::Game,
                name: Some(name),
            },
            (true, Some(_), Some(_)) => CatalogEntry {
                kind: AppKind::Other,
                name: None,
            },
            _ => CatalogEntry {
                kind: AppKind::Unlisted,
                name: None,
            },
        };
        answers.insert(id, entry);
    }
    for id in asked {
        answers.entry(*id).or_insert(CatalogEntry {
            kind: AppKind::Unlisted,
            name: None,
        });
    }
    Some(answers)
}

/// The store's answers, kept between asks. The Steam source reads only what was already asked (it never
/// waits for the network); the worker that looks for played games asks.
#[async_trait]
pub trait SteamCatalog: Send + Sync {
    /// The games among these apps that the store was already asked about, with their names. No network.
    async fn games(&self, app_ids: &[u32]) -> HashMap<u32, String>;
    /// Which of these apps the store has not been asked about yet, or whose answer is too old.
    async fn unasked(&self, app_ids: &[u32]) -> Vec<u32>;
    /// Asks the store about these apps and keeps its answers.
    async fn ask(&self, app_ids: &[u32]) -> Result<(), String>;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_games_and_demos_are_games_and_what_the_store_does_not_list_is_unlisted() {
        let answer = json!({"response": {"store_items": [
            {"id": 440, "success": 1, "visible": true, "name": "A Game", "type": 0},
            {"id": 441, "success": 1, "visible": true, "name": "A Demo", "type": 1},
            {"id": 442, "success": 1, "visible": true, "name": "Some Software", "type": 6},
            {"id": 443, "success": 1, "visible": true, "name": "A Soundtrack", "type": 11},
            {"id": 444, "success": 1, "visible": true, "name": "An Add-on", "type": 4},
            {"id": 228980, "success": 15, "visible": false, "name": "", "appid": 0},
            {"id": 445, "success": 1, "visible": true, "name": "  ", "type": 0},
            {"id": 999, "success": 1, "visible": true, "name": "Not asked", "type": 0}
        ]}});
        let asked = [440, 441, 442, 443, 444, 228980, 445, 446];
        let parsed = parse_items(&answer, &asked).unwrap();
        let kind = |id: u32| parsed[&id].kind;
        assert_eq!(kind(440), AppKind::Game);
        assert_eq!(parsed[&440].name.as_deref(), Some("A Game"));
        assert_eq!(kind(441), AppKind::Game);
        for other in [442, 443, 444] {
            assert_eq!(kind(other), AppKind::Other);
            assert_eq!(parsed[&other].name, None);
        }
        // No page, no name, or missing from the answer: unlisted. Apps that were not asked are ignored.
        for unlisted in [228980, 445, 446] {
            assert_eq!(kind(unlisted), AppKind::Unlisted);
        }
        assert!(!parsed.contains_key(&999));
    }

    #[test]
    fn an_answer_of_another_shape_is_a_failed_question_not_a_list_of_non_games() {
        assert!(parse_items(&json!({"unexpected": true}), &[1, 2]).is_none());
        assert!(parse_items(&json!({"response": {"store_items": "x"}}), &[1]).is_none());
        // An empty list is a real answer: every app asked about is unlisted.
        let parsed = parse_items(&json!({"response": {"store_items": []}}), &[1, 2]).unwrap();
        assert_eq!(parsed.len(), 2);
        assert!(parsed.values().all(|e| e.kind == AppKind::Unlisted));
    }
}
