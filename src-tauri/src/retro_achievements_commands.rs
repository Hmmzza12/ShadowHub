//! RetroAchievements on Settings › Connected accounts and an emulator game's Achievements tab
//! (Achievements everywhere, part A). The web API key is typed by the person, checked with
//! RetroAchievements, and kept in Windows Credential Manager only: never returned, logged or stored here.
use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use crate::{
    application::achievement_service::{AchievementDetails, AchievementService},
    domain::ProviderError,
    persistence::{achievements::AchievementStore, Database},
    providers::{
        retroachievements::{self as ra, RaCandidate, RaMatch, RetroAchievementsProvider},
        settings::ProviderSettings,
    },
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RaStatus {
    /// "connected", "not_connected" or "unavailable" (Credential Manager can't be read).
    pub state: String,
    pub username: Option<String>,
    pub connected_at: Option<i64>,
    pub checked_at: Option<i64>,
}

fn code(error: &ProviderError) -> &'static str {
    match error {
        ProviderError::Safe { code } => code,
        _ => "provider_unavailable",
    }
}

fn message(error: &ProviderError) -> String {
    match code(error) {
        "credentials_rejected" => {
            "RetroAchievements didn't accept that username and key. Check both and try again."
        }
        "rate_limited" => "RetroAchievements asked for a pause. Try again in a few minutes.",
        "network_unavailable" => "RetroAchievements can't be reached. Check your connection.",
        "credentials_missing" => ra::NOT_CONNECTED,
        "keychain_unavailable" => "Windows Credential Manager can't be used right now.",
        "invalid_credentials" => "That username or key doesn't look right.",
        "not_found" => "That game wasn't found on RetroAchievements.",
        _ => "RetroAchievements couldn't be read. Try again later.",
    }
    .into()
}

#[tauri::command]
pub async fn ra_status(
    database: State<'_, Database>,
    settings: State<'_, ProviderSettings>,
) -> Result<RaStatus, String> {
    let account = sqlx::query_as::<_, (i64, Option<i64>)>(
        "SELECT connected_at,checked_at FROM retro_achievements_account WHERE singleton=1",
    )
    .fetch_optional(database.pool())
    .await
    .map_err(|_| "RetroAchievements' settings could not be read.".to_owned())?;
    Ok(match settings.load(ra::CREDENTIAL) {
        Ok(credential) => RaStatus {
            state: "connected".into(),
            username: Some(credential.username().to_owned()),
            connected_at: account.map(|(at, _)| at),
            checked_at: account.and_then(|(_, at)| at),
        },
        Err(ProviderError::Safe {
            code: "credentials_missing",
        }) => RaStatus {
            state: "not_connected".into(),
            username: None,
            connected_at: None,
            checked_at: None,
        },
        Err(_) => RaStatus {
            state: "unavailable".into(),
            username: None,
            connected_at: None,
            checked_at: None,
        },
    })
}

/// "Check and connect": the username and key are checked with RetroAchievements first, and saved only
/// when it accepts them.
#[tauri::command]
pub async fn ra_connect(
    database: State<'_, Database>,
    settings: State<'_, ProviderSettings>,
    provider: State<'_, Arc<RetroAchievementsProvider>>,
    username: String,
    key: String,
) -> Result<RaStatus, String> {
    let (username, key) = (username.trim().to_owned(), key.trim().to_owned());
    if username.is_empty()
        || username.len() > 64
        || !username
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
    {
        return Err("Type your RetroAchievements username.".into());
    }
    if key.len() < 8 || key.len() > 128 || !key.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Err(
            "That web API key doesn't look right. Copy it from your RetroAchievements settings."
                .into(),
        );
    }
    provider
        .api()
        .check(&username, &key)
        .await
        .map_err(|error| message(&error))?;
    settings
        .save(ra::CREDENTIAL, &username, &key)
        .map_err(|error| message(&error))?;
    let now = ra::now();
    sqlx::query(
        "INSERT INTO retro_achievements_account(singleton,connected_at,checked_at) VALUES(1,?,?) \
         ON CONFLICT(singleton) DO UPDATE SET connected_at=excluded.connected_at,checked_at=excluded.checked_at",
    )
    .bind(now)
    .bind(now)
    .execute(database.pool())
    .await
    .map_err(|_| "RetroAchievements was connected, but the time could not be saved.".to_owned())?;
    ra_status(database, settings).await
}

/// Removes the username and key from Windows Credential Manager. Matches and cached lists stay.
#[tauri::command]
pub async fn ra_disconnect(
    database: State<'_, Database>,
    settings: State<'_, ProviderSettings>,
) -> Result<RaStatus, String> {
    settings
        .remove(ra::CREDENTIAL)
        .map_err(|error| message(&error))?;
    let _ = sqlx::query("DELETE FROM retro_achievements_account WHERE singleton=1")
        .execute(database.pool())
        .await;
    ra_status(database, settings).await
}

#[tauri::command]
pub async fn ra_match(database: State<'_, Database>, game_id: String) -> Result<RaMatch, String> {
    ra::current_match(database.pool(), &game_id).await
}

/// "Change match…": games of the game's system on RetroAchievements whose title has these words.
#[tauri::command]
pub async fn ra_search(
    database: State<'_, Database>,
    provider: State<'_, Arc<RetroAchievementsProvider>>,
    game_id: String,
    query: String,
) -> Result<Vec<RaCandidate>, String> {
    if query.chars().count() > 120 {
        return Err("Type fewer words.".into());
    }
    let game = AchievementStore::new(database.pool().clone())
        .game_identity(&game_id)
        .await?;
    provider
        .search(&game, &query)
        .await
        .map_err(|error| message(&error))
}

/// The person's pick ("auto", "none" or a RetroAchievements game id); the game is read again at once.
#[tauri::command]
pub async fn ra_choose_match(
    database: State<'_, Database>,
    provider: State<'_, Arc<RetroAchievementsProvider>>,
    achievements: State<'_, AchievementService>,
    game_id: String,
    choice: String,
) -> Result<AchievementDetails, String> {
    let game = AchievementStore::new(database.pool().clone())
        .game_identity(&game_id)
        .await?;
    provider
        .choose(&game, &choice)
        .await
        .map_err(|error| message(&error))?;
    let _ = achievements.refresh(&game_id, Some(ra::PROVIDER_ID)).await;
    achievements.details(&game_id).await
}
