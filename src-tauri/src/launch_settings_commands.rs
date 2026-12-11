use crate::application::launch_settings::{LaunchSettings, LaunchSettingsService};
use tauri::State;

/// How a game is started (Game properties › Launch); the defaults when nothing was changed for it.
#[tauri::command]
pub async fn launch_settings_get(
    game_id: String,
    settings: State<'_, LaunchSettingsService>,
) -> Result<LaunchSettings, String> {
    settings.get(&game_id).await
}

/// Saves how a game is started. Every change is saved as it is made.
#[tauri::command]
pub async fn launch_settings_save(
    game_id: String,
    settings: LaunchSettings,
    service: State<'_, LaunchSettingsService>,
) -> Result<(), String> {
    let now = crate::persistence::playtime::now_ms().unwrap_or(0);
    service.save(&game_id, &settings, now).await
}
