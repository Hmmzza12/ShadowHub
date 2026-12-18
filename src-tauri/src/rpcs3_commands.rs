//! RPCS3 on Settings › Connected accounts and a PS3 game's Achievements tab (Achievements everywhere,
//! part A). RPCS3's folders are only read; only this app's own tables are written.
use serde::Serialize;
use tauri::State;

use crate::{
    application::achievement_service::{AchievementDetails, AchievementService},
    persistence::Database,
    sources::ps3::{
        provider::{self, TrophyMatch, TrophySetChoice},
        settings,
    },
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rpcs3Status {
    #[serde(flatten)]
    pub settings: settings::Rpcs3Settings,
    /// How many trophy lists RPCS3 keeps on this PC (one per game played).
    pub trophy_lists: usize,
}

/// RPCS3's folder (found on this PC or chosen), whether trophies are read, and how many lists it has.
#[tauri::command]
pub async fn rpcs3_status(database: State<'_, Database>) -> Result<Rpcs3Status, String> {
    let pool = database.pool();
    let folder = settings::folder(pool, crate::extensions::service::now()).await;
    let current = settings::load(pool).await?;
    let trophy_lists = match folder {
        Some(folder) => tokio::task::spawn_blocking(move || {
            crate::sources::ps3::rpcs3::trophy_sets(&folder).len()
        })
        .await
        .unwrap_or(0),
        None => 0,
    };
    Ok(Rpcs3Status {
        settings: current,
        trophy_lists,
    })
}

/// Saves RPCS3's folder (it must hold rpcs3.exe) and whether its trophies are read.
#[tauri::command]
pub async fn rpcs3_save(
    database: State<'_, Database>,
    folder: Option<String>,
    enabled: bool,
) -> Result<Rpcs3Status, String> {
    let folder = folder.map(|folder| folder.trim().to_owned());
    if folder.as_ref().is_some_and(|folder| folder.len() > 4096) {
        return Err("That folder path is too long.".into());
    }
    settings::save(
        database.pool(),
        folder.as_deref().filter(|folder| !folder.is_empty()),
        enabled,
        crate::extensions::service::now(),
    )
    .await?;
    rpcs3_status(database).await
}

/// The trophy lists RPCS3 has, for "Choose trophy list…".
#[tauri::command]
pub async fn rpcs3_trophy_lists(
    database: State<'_, Database>,
) -> Result<Vec<TrophySetChoice>, String> {
    Ok(provider::trophy_sets(database.pool()).await)
}

/// How a game's trophy list was found.
#[tauri::command]
pub async fn rpcs3_trophy_match(
    database: State<'_, Database>,
    game_id: String,
) -> Result<TrophyMatch, String> {
    provider::trophy_match(database.pool(), &game_id).await
}

/// The person's pick for a game: "auto" (find it on its own), "none" (no trophies) or a list id. The
/// game's trophies are read again at once.
#[tauri::command]
pub async fn rpcs3_choose_trophy_list(
    database: State<'_, Database>,
    achievements: State<'_, AchievementService>,
    game_id: String,
    choice: String,
) -> Result<AchievementDetails, String> {
    let now = crate::extensions::service::now();
    match choice.as_str() {
        "auto" => provider::set_trophy_match(database.pool(), &game_id, None, true, now).await?,
        "none" => provider::set_trophy_match(database.pool(), &game_id, None, false, now).await?,
        id => provider::set_trophy_match(database.pool(), &game_id, Some(id), false, now).await?,
    }
    // The read's own failure (no trophies yet, RPCS3 missing) is shown by the tab; the pick is saved.
    let _ = achievements
        .refresh(&game_id, Some(provider::PROVIDER_ID))
        .await;
    achievements.details(&game_id).await
}
