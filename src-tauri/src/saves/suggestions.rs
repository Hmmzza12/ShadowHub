//! Save folders suggested after a library scan. Looking only lists folders: nothing is copied, approved or
//! backed up until the person says so, and then through the same `create_profile` as any other save profile.
use super::{model::*, service::*};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

/// The most folders one answer can name.
const MAX_PICKS: usize = 1024;

/// A folder a source knows a game keeps its saves in.
#[derive(Clone, Debug)]
pub struct Found {
    pub game_id: String,
    /// Whose saves these are, in words: it becomes the save profile's name.
    pub profile: String,
    pub path: PathBuf,
    pub changed_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub game_id: String,
    pub game_title: String,
    pub profile: String,
    pub path: PathBuf,
    /// When the newest file in it changed (Unix milliseconds).
    pub changed_at: Option<i64>,
    /// The person said "Not now".
    pub later: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pick {
    pub game_id: String,
    pub path: PathBuf,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotApproved {
    pub game_id: String,
    pub path: PathBuf,
    pub code: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approved {
    pub approved: usize,
    pub failed: Vec<NotApproved>,
}

/// One spelling for one Windows folder.
fn key(path: &str) -> String {
    path.replace('/', "\\")
        .trim_start_matches(r"\\?\")
        .trim_end_matches('\\')
        .to_lowercase()
}
/// Whether one of these folders is the other, or holds it.
fn overlaps(a: &str, b: &str) -> bool {
    a == b || a.starts_with(&format!("{b}\\")) || b.starts_with(&format!("{a}\\"))
}
fn db(_: sqlx::Error) -> String {
    "save_database_failed".into()
}

impl SaveEngine {
    /// Folders worth suggesting, by game title: of games that are in the library and not hidden, and not
    /// covered by a save profile yet.
    pub async fn suggestions(&self) -> Result<Vec<Suggestion>> {
        let mut found = vec![];
        for source in self.discoveries() {
            found.extend(source.suggest(&self.store.0, &self.data).await?);
        }
        if found.is_empty() {
            return Ok(vec![]);
        }
        let titles: BTreeMap<String, String> = sqlx::query_as::<_, (String, String)>(
            "SELECT g.id,g.title FROM games g \
             WHERE NOT EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=g.id AND c.hidden=1) \
             AND NOT EXISTS(SELECT 1 FROM removed_games r WHERE r.game_id=g.id)",
        )
        .fetch_all(&self.store.0)
        .await
        .map_err(db)?
        .into_iter()
        .collect();
        let used: Vec<String> = sqlx::query_scalar::<_, String>("SELECT path FROM save_roots")
            .fetch_all(&self.store.0)
            .await
            .map_err(db)?
            .iter()
            .map(|path| key(path))
            .collect();
        let later: BTreeSet<String> =
            sqlx::query_scalar::<_, String>("SELECT folder FROM save_suggestions_later")
                .fetch_all(&self.store.0)
                .await
                .map_err(db)?
                .into_iter()
                .collect();
        let mut seen = BTreeSet::new();
        let mut suggestions: Vec<Suggestion> = found
            .into_iter()
            .filter_map(|found| {
                let folder = key(found.path.to_str()?);
                let title = titles.get(&found.game_id)?;
                if used.iter().any(|root| overlaps(root, &folder)) || !seen.insert(folder.clone()) {
                    return None;
                }
                Some(Suggestion {
                    game_title: title.clone(),
                    later: later.contains(&folder),
                    game_id: found.game_id,
                    profile: found.profile,
                    path: found.path,
                    changed_at: found.changed_at,
                })
            })
            .collect();
        suggestions.sort_by_cached_key(|s| (s.game_title.to_lowercase(), s.profile.clone()));
        Ok(suggestions)
    }

    /// Makes a save profile for each picked folder. Only a folder that is suggested right now can be picked,
    /// one that fails says why, and the others go on. Nothing is backed up here.
    pub async fn approve_suggestions(&self, picks: Vec<Pick>, confirmed: bool) -> Result<Approved> {
        if !confirmed {
            return Err("save_scope_confirmation_required".into());
        }
        let mut result = Approved::default();
        for (pick, suggestion) in self.picked(picks).await? {
            let done = match suggestion {
                Some(s) => self
                    .create_profile(
                        s.game_id,
                        None,
                        s.profile,
                        vec![RootInput {
                            path: s.path,
                            filters: Filters::default(),
                        }],
                        true,
                    )
                    .await
                    .map(|_| ()),
                None => Err("save_path_missing".into()),
            };
            match done {
                Ok(()) => result.approved += 1,
                Err(code) => result.failed.push(NotApproved {
                    game_id: pick.game_id,
                    path: pick.path,
                    code,
                }),
            }
        }
        Ok(result)
    }

    /// Remembers "Not now" for these folders: they aren't suggested again, only listed as put off.
    pub async fn put_off_suggestions(&self, picks: Vec<Pick>) -> Result<()> {
        let folders: Vec<String> = self
            .picked(picks)
            .await?
            .into_iter()
            .filter_map(|(_, suggestion)| Some(key(suggestion?.path.to_str()?)))
            .collect();
        let mut tx = self.store.0.begin().await.map_err(db)?;
        for folder in folders {
            sqlx::query(
                "INSERT INTO save_suggestions_later(folder,decided_at) VALUES(?,?) \
                 ON CONFLICT(folder) DO UPDATE SET decided_at=excluded.decided_at",
            )
            .bind(folder)
            .bind(crate::extensions::service::now())
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        }
        tx.commit().await.map_err(db)
    }

    /// Each pick with the suggestion it names, as it is right now.
    async fn picked(&self, picks: Vec<Pick>) -> Result<Vec<(Pick, Option<Suggestion>)>> {
        if picks.is_empty() || picks.len() > MAX_PICKS {
            return Err("save_profile_changed".into());
        }
        let now = self.suggestions().await?;
        Ok(picks
            .into_iter()
            .map(|pick| {
                let suggestion = now
                    .iter()
                    .find(|s| s.game_id == pick.game_id && s.path == pick.path)
                    .cloned();
                (pick, suggestion)
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_folder_has_one_spelling_and_a_neighbour_is_not_inside_it() {
        assert_eq!(key(r"\\?\C:\Steam\42\Remote\"), key("c:/steam/42/remote"));
        assert!(overlaps(r"c:\steam\42\remote", r"c:\steam\42"));
        assert!(overlaps(r"c:\steam\42", r"c:\steam\42\remote"));
        assert!(!overlaps(r"c:\steam\42", r"c:\steam\420"));
    }
}
