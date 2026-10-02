//! Narrow platform convention only: one app's remote save directory per local account.
use crate::saves::{
    discovery::{Candidate, SourceSaveDiscovery},
    fs,
    model::{Filters, Result},
};
use std::path::{Path, PathBuf};
pub struct SteamSaveDiscovery;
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
        tokio::task::spawn_blocking(move || {
            let root = super::LocalSteamScanner::new(None)
                .resolve_root()
                .map_err(|_| "save_steam_root_unavailable")?;
            discover_userdata(&root.join("userdata"), &apps, &data)
        })
        .await
        .map_err(|_| "save_discovery_worker_failed")?
    }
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
