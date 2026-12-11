//! D104: the launch animation (and its sound) and whether the first-launch intro has been seen.
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPrefs {
    /// "hexfold" (Hex Fold → Star Bloom), "warp" (Star Warp) or "off".
    pub style: String,
    pub sound: bool,
    pub intro_seen: bool,
}

#[derive(Clone)]
pub struct LaunchPrefsService {
    pool: SqlitePool,
}

fn failed(_: sqlx::Error) -> String {
    "The launch settings could not be saved.".to_owned()
}

impl LaunchPrefsService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn get(&self) -> Result<LaunchPrefs, String> {
        let (style, sound, intro_seen): (String, bool, bool) =
            sqlx::query_as("SELECT style,sound,intro_seen FROM launch_prefs WHERE singleton=1")
                .fetch_one(&self.pool)
                .await
                .map_err(|_| "The launch settings could not be read.".to_owned())?;
        Ok(LaunchPrefs {
            style,
            sound,
            intro_seen,
        })
    }

    pub async fn save(&self, style: &str, sound: bool) -> Result<(), String> {
        if !matches!(style, "hexfold" | "warp" | "off") {
            return Err("That launch animation is not available.".into());
        }
        sqlx::query("UPDATE launch_prefs SET style=?, sound=? WHERE singleton=1")
            .bind(style)
            .bind(sound)
            .execute(&self.pool)
            .await
            .map_err(failed)?;
        Ok(())
    }

    /// The first-launch intro has started: it never plays by itself again.
    pub async fn mark_intro_seen(&self) -> Result<(), String> {
        sqlx::query("UPDATE launch_prefs SET intro_seen=1 WHERE singleton=1")
            .execute(&self.pool)
            .await
            .map_err(failed)?;
        Ok(())
    }
}
