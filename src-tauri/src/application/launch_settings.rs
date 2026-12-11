//! D97: how one game is started (Game properties › Launch). Stored per game; applied when SHADOW HUB starts the
//! game's program itself (a game file, an added program, an emulator). A store that starts the game through its own
//! launcher keeps its own way of doing it.
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::{ffi::OsString, path::Path};

/// The most words that can be added to a start.
const MAX_ARGUMENTS: usize = 64;
/// The longest the added words can be.
const MAX_OPTIONS: usize = 1024;

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSettings {
    /// Extra words added when the game starts, as they would be typed after the program's name.
    pub launch_options: String,
    /// The folder the game starts from; `None` is the program's own folder.
    pub start_in: Option<String>,
    pub run_as_admin: bool,
    /// SHADOW HUB goes to the tray while the game runs and comes back when it ends.
    pub close_to_tray: bool,
}

/// Splits what the person typed into words: spaces separate them, double quotes keep spaces inside one.
pub fn split_arguments(text: &str) -> Vec<OsString> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut started = false;
    for c in text.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    words.push(OsString::from(std::mem::take(&mut current)));
                    started = false;
                }
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if started {
        words.push(OsString::from(current));
    }
    words
}

#[derive(Clone)]
pub struct LaunchSettingsService {
    pool: SqlitePool,
}

impl LaunchSettingsService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn get(&self, game: &str) -> Result<LaunchSettings, String> {
        get(&self.pool, game).await
    }

    /// Saves what the person set, after checking it: the words are few and clean, and the folder is there.
    pub async fn save(
        &self,
        game: &str,
        settings: &LaunchSettings,
        now: i64,
    ) -> Result<(), String> {
        let options = settings.launch_options.trim();
        if options.chars().count() > MAX_OPTIONS {
            return Err("Those launch options are too long.".into());
        }
        if options.chars().any(|c| c.is_control()) {
            return Err("Launch options can only be plain text on one line.".into());
        }
        if split_arguments(options).len() > MAX_ARGUMENTS {
            return Err("There are too many launch options.".into());
        }
        let start_in = settings
            .start_in
            .as_deref()
            .map(str::trim)
            .filter(|folder| !folder.is_empty());
        if let Some(folder) = start_in {
            let path = Path::new(folder);
            if !path.is_absolute() || !path.is_dir() {
                return Err("That folder is not there.".into());
            }
        }
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM games WHERE id=?")
            .bind(game)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| "The launch settings could not be saved.".to_owned())?;
        if exists.is_none() {
            return Err("That game is not in the library.".into());
        }
        sqlx::query(
            "INSERT INTO game_launch_settings (game_id,launch_options,start_in,run_as_admin,close_to_tray,updated_at) \
             VALUES (?,?,?,?,?,?) \
             ON CONFLICT(game_id) DO UPDATE SET launch_options=excluded.launch_options, start_in=excluded.start_in, \
             run_as_admin=excluded.run_as_admin, close_to_tray=excluded.close_to_tray, updated_at=excluded.updated_at",
        )
        .bind(game)
        .bind(options)
        .bind(start_in)
        .bind(settings.run_as_admin)
        .bind(settings.close_to_tray)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(|_| "The launch settings could not be saved.".to_owned())?;
        Ok(())
    }
}

/// The game's launch settings; the defaults when nothing was changed for it.
pub async fn get(pool: &SqlitePool, game: &str) -> Result<LaunchSettings, String> {
    let row: Option<(String, Option<String>, bool, bool)> = sqlx::query_as(
        "SELECT launch_options,start_in,run_as_admin,close_to_tray FROM game_launch_settings WHERE game_id=?",
    )
    .bind(game)
    .fetch_optional(pool)
    .await
    .map_err(|_| "The launch settings could not be read.".to_owned())?;
    Ok(row
        .map(
            |(launch_options, start_in, run_as_admin, close_to_tray)| LaunchSettings {
                launch_options,
                start_in,
                run_as_admin,
                close_to_tray,
            },
        )
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::split_arguments;

    fn words(text: &str) -> Vec<String> {
        split_arguments(text)
            .into_iter()
            .map(|word| word.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn spaces_separate_words_and_quotes_keep_them_together() {
        assert_eq!(words("-dx12 -skipintro"), ["-dx12", "-skipintro"]);
        assert_eq!(
            words(r#"-config "My Saves\one.ini" -windowed"#),
            ["-config", r"My Saves\one.ini", "-windowed"]
        );
        assert!(words("   ").is_empty());
        assert_eq!(words(r#""" x"#), ["", "x"]);
    }
}
