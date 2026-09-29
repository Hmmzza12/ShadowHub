use tauri::State;

use crate::application::achievement_service::{AchievementDetails, AchievementService};

#[tauri::command]
pub async fn achievement_details(
    game_id: String,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    achievements.details(&game_id).await
}

#[tauri::command]
pub async fn set_achievement_provider(
    game_id: String,
    provider_id: Option<String>,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    achievements
        .set_preference(&game_id, provider_id.as_deref())
        .await
}

#[tauri::command]
pub async fn refresh_achievements(
    game_id: String,
    provider_id: Option<String>,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    achievements.refresh(&game_id, provider_id.as_deref()).await
}

#[tauri::command]
pub async fn cancel_achievement_refresh(
    game_id: String,
    provider_id: String,
    achievements: State<'_, AchievementService>,
) -> Result<(), String> {
    achievements.cancel(&game_id, &provider_id).await
}

#[tauri::command]
pub async fn correct_local_achievement(
    game_id: String,
    provider_id: String,
    achievement_id: String,
    unlocked: bool,
    reason: String,
    confirmed: bool,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    if !confirmed {
        return Err("Confirm the local achievement correction.".into());
    }
    achievements
        .correct(&game_id, &provider_id, &achievement_id, unlocked, &reason)
        .await
}

#[tauri::command]
pub fn achievement_icon_bytes(
    relative_path: String,
    achievements: State<'_, AchievementService>,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(
        achievements.icon_bytes(&relative_path)?,
    ))
}
