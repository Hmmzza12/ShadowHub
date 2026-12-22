//! Settings › Advanced › Local achievement files: the on/off switch (on by default), the folders the person
//! added, and when the files were last read. Only this app's own tables are written.
use std::path::PathBuf;

use sqlx::SqlitePool;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stored {
    pub enabled: bool,
    pub folders: Vec<PathBuf>,
    pub last_read_at: Option<i64>,
}

fn read_error(_: sqlx::Error) -> String {
    "The local achievement file settings could not be read.".to_owned()
}

fn save_error(_: sqlx::Error) -> String {
    "The local achievement file settings could not be saved.".to_owned()
}

pub async fn load(pool: &SqlitePool) -> Result<Stored, String> {
    let row = sqlx::query_as::<_, (bool, Option<i64>)>(
        "SELECT enabled,last_read_at FROM achievement_file_settings WHERE singleton=1",
    )
    .fetch_optional(pool)
    .await
    .map_err(read_error)?;
    let (enabled, last_read_at) = row.unwrap_or((true, None));
    let folders = sqlx::query_scalar::<_, String>(
        "SELECT path FROM achievement_file_folders ORDER BY added_at,path",
    )
    .fetch_all(pool)
    .await
    .map_err(read_error)?
    .into_iter()
    .map(PathBuf::from)
    .collect();
    Ok(Stored {
        enabled,
        folders,
        last_read_at,
    })
}

pub async fn set_enabled(pool: &SqlitePool, enabled: bool, now: i64) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO achievement_file_settings(singleton,enabled,updated_at) VALUES(1,?,?) \
         ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at",
    )
    .bind(enabled)
    .bind(now)
    .execute(pool)
    .await
    .map_err(save_error)?;
    Ok(())
}

pub async fn note_read(pool: &SqlitePool, now: i64) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO achievement_file_settings(singleton,enabled,last_read_at,updated_at) VALUES(1,1,?,?) \
         ON CONFLICT(singleton) DO UPDATE SET last_read_at=excluded.last_read_at,updated_at=excluded.updated_at",
    )
    .bind(now)
    .bind(now)
    .execute(pool)
    .await
    .map_err(save_error)?;
    Ok(())
}

/// Adds a folder the person chose. It must exist; adding it twice keeps one.
pub async fn add_folder(pool: &SqlitePool, path: &std::path::Path, now: i64) -> Result<(), String> {
    if !path.is_dir() {
        return Err("That folder was not found.".into());
    }
    let text = path
        .to_str()
        .filter(|t| t.trim().len() >= 3)
        .ok_or("That folder can't be used.")?;
    sqlx::query("INSERT OR IGNORE INTO achievement_file_folders(path,added_at) VALUES(?,?)")
        .bind(text)
        .bind(now)
        .execute(pool)
        .await
        .map_err(save_error)?;
    Ok(())
}

pub async fn remove_folder(pool: &SqlitePool, path: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM achievement_file_folders WHERE path=?")
        .bind(path)
        .execute(pool)
        .await
        .map_err(save_error)?;
    Ok(())
}
