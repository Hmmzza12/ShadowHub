//! Narrow platform convention only: one app's remote save directory per local account.
use crate::saves::{
    discovery::{Candidate, SourceSaveDiscovery},
    fs,
    model::{Filters, Result},
    suggestions::Found,
};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
/// Looks in Steam's own folder, or in the one it is given (tests).
#[derive(Default)]
pub struct SteamSaveDiscovery(pub Option<PathBuf>);

/// While developing, a synthetic Steam folder can stand in for the PC's own, so its real saves are left alone.
pub const TEST_ROOT_VARIABLE: &str = "SHADOW_HUB_STEAM_SAVES_ROOT";

impl SteamSaveDiscovery {
    /// Steam's folder on this PC; the test folder only while developing, never in a release build.
    pub fn this_pc() -> Self {
        if !cfg!(debug_assertions) {
            return Self(None);
        }
        Self(
            std::env::var_os(TEST_ROOT_VARIABLE)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
        )
    }
}
#[async_trait::async_trait]
impl SourceSaveDiscovery for SteamSaveDiscovery {
    async fn discover(
        &self,
        pool: &sqlx::SqlitePool,
        game: &str,
        data: &Path,
    ) -> Result<Vec<Candidate>> {
        let apps:Vec<String>=sqlx::query_scalar("SELECT gs.external_id FROM game_sources gs JOIN source_instances s ON s.id=gs.source_instance_id WHERE gs.game_id=? AND s.source_type_id='steam' LIMIT 17").bind(game).fetch_all(pool).await.map_err(|_|"save_discovery_database")?;
        if apps.is_empty() {
            return Ok(vec![]);
        }
        if apps.len() > 16 || apps.iter().any(|a| a.parse::<u32>().is_err()) {
            return Err("save_steam_identity_invalid".into());
        }
        let data = data.to_owned();
        let steam = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let root = userdata(steam).ok_or("save_steam_root_unavailable")?;
            discover_userdata(&root, &apps, &data)
        })
        .await
        .map_err(|_| "save_discovery_worker_failed")?
    }
    async fn suggest(&self, pool: &sqlx::SqlitePool, data: &Path) -> Result<Vec<Found>> {
        let games: BTreeMap<String, String> = sqlx::query_as::<_, (String, String)>(
            "SELECT gs.external_id,gs.game_id FROM game_sources gs \
             JOIN source_instances s ON s.id=gs.source_instance_id WHERE s.source_type_id='steam'",
        )
        .fetch_all(pool)
        .await
        .map_err(|_| "save_discovery_database")?
        .into_iter()
        .collect();
        if games.is_empty() {
            return Ok(vec![]);
        }
        let data = data.to_owned();
        let steam = self.0.clone();
        tokio::task::spawn_blocking(move || {
            // No Steam on this PC: nothing to suggest, and nothing wrong.
            userdata(steam)
                .map(|root| suggest_userdata(&root, &games, &data))
                .unwrap_or_default()
        })
        .await
        .map_err(|_| "save_discovery_worker_failed".into())
    }
}
/// Steam's folder of saves by account. Steam writes its own path with forward slashes ("e:/Shelf/steam"), which the
/// save engine refuses, so it is spelled the Windows way here.
fn userdata(steam: Option<PathBuf>) -> Option<PathBuf> {
    let root = super::LocalSteamScanner::new(steam).resolve_root().ok()?;
    Some(root.join("userdata").components().collect())
}
/// Every account's save folder of the games in `games` (app number to game) that has a file in it. A folder that
/// can't be read, or that may not be backed up, is left out.
pub fn suggest_userdata(root: &Path, games: &BTreeMap<String, String>, data: &Path) -> Vec<Found> {
    let mut found = vec![];
    for account in folders(root, 64) {
        let Some(number) = number(&account) else {
            continue;
        };
        for app in folders(&account, 8192) {
            let Some(game) = app
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| games.get(name))
            else {
                continue;
            };
            let remote = app.join("remote");
            if !remote.is_dir() {
                continue;
            }
            // The same check as an approval: links, protected places and SHADOW HUB's own data are refused.
            let Ok((path, _, _)) = fs::approve(&remote, data) else {
                continue;
            };
            let path = PathBuf::from(path);
            let Some(changed_at) = newest_file(&path) else {
                continue;
            };
            found.push(Found {
                game_id: game.clone(),
                profile: format!("Steam account {number}"),
                path,
                changed_at: (changed_at > 0).then_some(changed_at),
            });
        }
    }
    found
}
fn number(folder: &Path) -> Option<u32> {
    folder.file_name()?.to_str()?.parse().ok()
}
/// The real folders in `path`, never links.
fn folders(path: &Path, most: usize) -> Vec<PathBuf> {
    std::fs::read_dir(path)
        .into_iter()
        .flatten()
        .take(most)
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}
/// When the newest file under `folder` changed (Unix milliseconds, 0 when Windows doesn't say), or None when
/// there is no file. Names and times only; it stops after 2,000 entries.
fn newest_file(folder: &Path) -> Option<i64> {
    let mut left = 2_000;
    let mut waiting = vec![folder.to_owned()];
    let mut newest = None;
    while let Some(folder) = waiting.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            if left == 0 {
                return newest;
            }
            left -= 1;
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                waiting.push(entry.path());
            } else if kind.is_file() {
                let changed = entry
                    .metadata()
                    .and_then(|file| file.modified())
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |time| time.as_millis() as i64);
                newest = newest.max(Some(changed));
            }
        }
    }
    newest
}
pub fn discover_userdata(root: &Path, apps: &[String], data: &Path) -> Result<Vec<Candidate>> {
    if !root.exists() {
        return Ok(vec![]);
    }
    let _guard = fs::guard(root)?;
    let mut results = vec![];
    for (i, entry) in std::fs::read_dir(root)
        .map_err(|_| "save_steam_userdata_unavailable")?
        .enumerate()
    {
        if i >= 64 {
            return Err("save_steam_account_limit".into());
        }
        let entry = entry.map_err(|_| "save_steam_userdata_unavailable")?;
        let account = entry
            .file_name()
            .into_string()
            .map_err(|_| "save_path_encoding")?;
        if account.parse::<u32>().is_err() {
            continue;
        }
        for app in apps {
            if app.parse::<u32>().is_err() {
                return Err("save_steam_identity_invalid".into());
            }
            let path: PathBuf = entry.path().join(app).join("remote");
            if !path.exists() {
                continue;
            }
            let available = fs::approve(&path, data);
            results.push(Candidate{definition_id:"steam-userdata-remote-v1".into(),profile:format!("Steam account {account}"),path,available:available.is_ok(),message:available.err().unwrap_or("Exact Steam app/account remote directory; confirm the intended account. Other game save locations may exist.".into()),filters:Filters::default()});
            if results.len() > 128 {
                return Err("save_discovery_candidate_limit".into());
            }
        }
    }
    Ok(results)
}
