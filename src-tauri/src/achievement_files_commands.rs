//! Settings › Advanced › Local achievement files. The files are only ever read; only this app's own tables
//! are written.
use std::sync::Arc;

use tauri::State;

use crate::{
    application::achievement_service::AchievementService,
    providers::achievement_files::{AchievementFilesProvider, FilesSettingsView},
};

type Files<'a> = State<'a, Arc<AchievementFilesProvider>>;

/// Reads the files of every game that has one or had one before, then works out what each game shows again.
pub async fn read_all(provider: &AchievementFilesProvider, achievements: &AchievementService) {
    for game in provider.games_to_read().await {
        if let Err(error) = achievements.refresh_overlays(&game).await {
            tracing::info!(event = "achievement_files_read_skipped", game_id = %game, message = %error, "Local achievement files were not read for a game");
        }
    }
}

/// After the switch was turned off: games that had unlocks from local files count without them again.
async fn recount(provider: &AchievementFilesProvider, achievements: &AchievementService) {
    for game in provider.games_read().await {
        let _ = achievements.details(&game).await;
    }
}

#[tauri::command]
pub async fn achievement_files_status(files: Files<'_>) -> Result<FilesSettingsView, String> {
    files.settings_view().await
}

#[tauri::command]
pub async fn achievement_files_set_enabled(
    files: Files<'_>,
    achievements: State<'_, AchievementService>,
    enabled: bool,
) -> Result<FilesSettingsView, String> {
    files
        .set_enabled(enabled, crate::extensions::service::now())
        .await?;
    let provider = files.inner().clone();
    let service = achievements.inner().clone();
    tauri::async_runtime::spawn(async move {
        if enabled {
            read_all(&provider, &service).await;
        } else {
            recount(&provider, &service).await;
        }
    });
    files.settings_view().await
}

#[tauri::command]
pub async fn achievement_files_add_folder(
    files: Files<'_>,
    achievements: State<'_, AchievementService>,
    path: String,
) -> Result<FilesSettingsView, String> {
    let path = path.trim();
    if path.is_empty() || path.len() > 4096 {
        return Err("That folder can't be used.".into());
    }
    files
        .add_folder(
            std::path::Path::new(path),
            crate::extensions::service::now(),
        )
        .await?;
    let provider = files.inner().clone();
    let service = achievements.inner().clone();
    tauri::async_runtime::spawn(async move { read_all(&provider, &service).await });
    files.settings_view().await
}

#[tauri::command]
pub async fn achievement_files_remove_folder(
    files: Files<'_>,
    path: String,
) -> Result<FilesSettingsView, String> {
    files.remove_folder(&path).await?;
    files.settings_view().await
}

/// "Read now": every game's files, then the settings again (with the new last read time).
#[tauri::command]
pub async fn achievement_files_read_now(
    files: Files<'_>,
    achievements: State<'_, AchievementService>,
) -> Result<FilesSettingsView, String> {
    read_all(files.inner(), achievements.inner()).await;
    files.settings_view().await
}

/// Whether a game's local setup saves the game but isn't recording its achievements.
#[tauri::command]
pub async fn achievement_files_not_recording(
    files: Files<'_>,
    game_id: String,
) -> Result<bool, String> {
    Ok(files.not_recording(&game_id).await)
}
