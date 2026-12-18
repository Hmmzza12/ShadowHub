//! Where RPCS3 is on this PC and whether its trophies are read (Settings › Connected accounts). Only this
//! app's own table is written; RPCS3's folders are only ever read.
use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::SqlitePool;

use super::rpcs3::is_rpcs3_folder;

/// RPCS3's settings as the page sees them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rpcs3Settings {
    /// The folder RPCS3 runs from, chosen by the person or found on this PC; None when unknown.
    pub folder: Option<String>,
    /// Whether that folder still holds rpcs3.exe.
    pub found: bool,
    /// Whether RPCS3's trophies are read.
    pub enabled: bool,
}

pub async fn load(pool: &SqlitePool) -> Result<Rpcs3Settings, String> {
    let row = sqlx::query_as::<_, (Option<String>, bool)>(
        "SELECT folder,enabled FROM rpcs3_settings WHERE singleton=1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|_| "RPCS3's settings could not be read.".to_owned())?;
    let (folder, enabled) = row.unwrap_or((None, true));
    let found = folder
        .as_deref()
        .is_some_and(|folder| is_rpcs3_folder(Path::new(folder)));
    Ok(Rpcs3Settings {
        folder,
        found,
        enabled,
    })
}

/// Saves the folder (it must hold rpcs3.exe) and the on/off switch.
pub async fn save(
    pool: &SqlitePool,
    folder: Option<&str>,
    enabled: bool,
    now: i64,
) -> Result<(), String> {
    if let Some(folder) = folder {
        let path = Path::new(folder);
        if !crate::sources::local_support::safe_absolute(path) || !is_rpcs3_folder(path) {
            return Err(
                "That folder doesn't have RPCS3 in it. Choose the folder with rpcs3.exe.".into(),
            );
        }
    }
    sqlx::query(
        "INSERT INTO rpcs3_settings(singleton,folder,enabled,updated_at) VALUES(1,?,?,?) \
         ON CONFLICT(singleton) DO UPDATE SET folder=excluded.folder,enabled=excluded.enabled,updated_at=excluded.updated_at",
    )
    .bind(folder)
    .bind(enabled)
    .bind(now)
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|_| "RPCS3's settings could not be saved.".to_owned())
}

/// RPCS3's folder: the saved one while it still holds RPCS3, else one found on this PC (and remembered).
pub async fn folder(pool: &SqlitePool, now: i64) -> Option<PathBuf> {
    let settings = load(pool).await.ok()?;
    if settings.found {
        return settings.folder.map(PathBuf::from);
    }
    let found = tokio::task::spawn_blocking(|| {
        crate::sources::emulation::detect::detect()
            .into_iter()
            .find(|emulator| emulator.preset_id == "rpcs3")
            .and_then(|emulator| {
                Path::new(&emulator.executable_path)
                    .parent()
                    .map(Path::to_path_buf)
            })
    })
    .await
    .ok()
    .flatten()?;
    let _ = save(pool, found.to_str(), settings.enabled, now).await;
    Some(found)
}
