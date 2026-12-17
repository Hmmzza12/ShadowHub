//! When each saved service key was last checked (Settings redesign). Only times are stored here: the
//! keys stay in Windows Credential Manager, and the page only ever sees their last four characters.
use serde::Serialize;
use sqlx::SqlitePool;

/// The services whose keys the Settings pages show.
pub const PROVIDERS: [&str; 3] = ["steam", "steamgriddb", "igdb"];

/// One key's state for the page: never the key itself.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub provider_id: String,
    /// "missing", "saved" or "unavailable" (Credential Manager could not be read).
    pub state: String,
    /// The key's last four characters ("Key ending in 4f2a").
    pub ending: Option<String>,
    pub saved_at: Option<i64>,
    /// When the service last accepted the key; None while it was saved without a check.
    pub checked_at: Option<i64>,
}

/// The last four characters of a key, for "Key ending in …". Shorter keys show nothing.
pub fn ending(secret: &str) -> Option<String> {
    let characters: Vec<char> = secret.chars().collect();
    (characters.len() >= 8).then(|| characters[characters.len() - 4..].iter().collect())
}

fn known(provider: &str) -> Result<(), String> {
    if PROVIDERS.contains(&provider) {
        Ok(())
    } else {
        Err("That service is not known.".into())
    }
}

/// A key was saved: `checked` says whether its service accepted it (false: it could not be reached).
pub async fn record(
    pool: &SqlitePool,
    provider: &str,
    checked: bool,
    now: i64,
) -> Result<(), String> {
    known(provider)?;
    sqlx::query(
        "INSERT INTO provider_key_checks(provider_id,saved_at,checked_at) VALUES(?,?,?) \
         ON CONFLICT(provider_id) DO UPDATE SET saved_at=excluded.saved_at,checked_at=excluded.checked_at",
    )
    .bind(provider)
    .bind(now)
    .bind(checked.then_some(now))
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|_| "The key's check time could not be saved.".to_owned())
}

/// What a service said about a saved key when it was checked again ("Check now").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyCheck {
    Accepted,
    Refused,
    Unreachable,
}

/// A saved key was checked again: accepted moves its "checked" time to now, refused clears it (the key
/// stays saved until the person changes or removes it), and an unreachable service changes nothing.
pub async fn mark_checked(
    pool: &SqlitePool,
    provider: &str,
    outcome: KeyCheck,
    now: i64,
) -> Result<(), String> {
    known(provider)?;
    let checked_at = match outcome {
        KeyCheck::Accepted => Some(now),
        KeyCheck::Refused => None,
        KeyCheck::Unreachable => return Ok(()),
    };
    sqlx::query(
        "INSERT INTO provider_key_checks(provider_id,saved_at,checked_at) VALUES(?,?,?) \
         ON CONFLICT(provider_id) DO UPDATE SET checked_at=excluded.checked_at",
    )
    .bind(provider)
    .bind(now)
    .bind(checked_at)
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|_| "The key's check time could not be saved.".to_owned())
}

/// A key was removed: its times go too.
pub async fn forget(pool: &SqlitePool, provider: &str) -> Result<(), String> {
    known(provider)?;
    sqlx::query("DELETE FROM provider_key_checks WHERE provider_id=?")
        .bind(provider)
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|_| "The key's check time could not be removed.".to_owned())
}

/// The saved and checked times of one service's key.
pub async fn times(
    pool: &SqlitePool,
    provider: &str,
) -> Result<(Option<i64>, Option<i64>), String> {
    known(provider)?;
    Ok(sqlx::query_as::<_, (i64, Option<i64>)>(
        "SELECT saved_at,checked_at FROM provider_key_checks WHERE provider_id=?",
    )
    .bind(provider)
    .fetch_optional(pool)
    .await
    .map_err(|_| "The key's check time could not be read.".to_owned())?
    .map_or((None, None), |(saved, checked)| (Some(saved), checked)))
}
