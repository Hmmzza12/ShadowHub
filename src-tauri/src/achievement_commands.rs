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

/// Unlocks found since the page last asked, each announced once (the page shows them as toasts).
#[tauri::command]
pub fn achievement_take_unlocks(
    achievements: State<'_, AchievementService>,
) -> Vec<crate::application::achievement_service::UnlockNotice> {
    achievements.take_unlocks()
}

/// Ticks or unticks an achievement by hand (a game tracked manually, or a custom achievement).
/// `at` is the unlock time in milliseconds (none: now).
#[tauri::command]
pub async fn achievement_tick(
    game_id: String,
    achievement_id: String,
    unlocked: bool,
    at: Option<i64>,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    achievements
        .tick(&game_id, &achievement_id, unlocked, at)
        .await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomAchievementInput {
    name: String,
    description: Option<String>,
    hidden: bool,
    icon_kind: String,
    icon_ref: Option<String>,
}

impl From<CustomAchievementInput> for crate::persistence::achievement_tracking::CustomInput {
    fn from(input: CustomAchievementInput) -> Self {
        Self {
            name: input.name,
            description: input.description,
            hidden: input.hidden,
            icon_kind: input.icon_kind,
            icon_ref: input.icon_ref,
        }
    }
}

#[tauri::command]
pub async fn achievement_custom_create(
    game_id: String,
    input: CustomAchievementInput,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    achievements.create_custom(&game_id, input.into()).await
}

#[tauri::command]
pub async fn achievement_custom_update(
    game_id: String,
    achievement_id: String,
    input: CustomAchievementInput,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    achievements
        .update_custom(&game_id, &achievement_id, input.into())
        .await
}

#[tauri::command]
pub async fn achievement_custom_delete(
    game_id: String,
    achievement_id: String,
    confirmed: bool,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    if !confirmed {
        return Err("Confirm deleting the custom achievement.".into());
    }
    achievements.delete_custom(&game_id, &achievement_id).await
}

#[tauri::command]
pub async fn achievement_custom_reorder(
    game_id: String,
    order: Vec<String>,
    achievements: State<'_, AchievementService>,
) -> Result<AchievementDetails, String> {
    if order.len() > 500 {
        return Err("The new order must list every custom achievement once.".into());
    }
    achievements.reorder_custom(&game_id, &order).await
}

/// A picture file chosen with `pick_cover_image`, for a custom achievement's icon: checked again,
/// converted and kept. Returns the reference to save as its icon.
#[tauri::command]
pub async fn achievement_custom_icon_from_file(
    path: String,
    achievements: State<'_, AchievementService>,
) -> Result<String, String> {
    achievements
        .store_custom_icon(std::path::Path::new(&path))
        .await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamAchievementAccounts {
    /// The accounts that signed in to Steam on this PC (their friend names only).
    accounts: Vec<crate::sources::steam::SteamLoginAccount>,
    /// The account chosen in Settings (none: the most recent login).
    selected: Option<u64>,
    /// The account of the Steam key, when a key is set: it is the one read.
    key_account: Option<u64>,
}

#[tauri::command]
pub async fn achievement_steam_accounts(
    achievements: State<'_, AchievementService>,
    steam_settings: State<'_, crate::application::SteamSettingsService>,
) -> Result<SteamAchievementAccounts, String> {
    let accounts = tauri::async_runtime::spawn_blocking(|| {
        crate::sources::steam::LocalSteamScanner::default().login_accounts()
    })
    .await
    .unwrap_or_default();
    let key_account = steam_settings
        .credentials()
        .ok()
        .flatten()
        .and_then(|credentials| credentials.steam_id().trim().parse::<u64>().ok())
        .and_then(|id| id.checked_sub(crate::sources::steam::STEAM_ID64_BASE))
        .filter(|account| *account > 0);
    Ok(SteamAchievementAccounts {
        accounts,
        selected: achievements.tracking().steam_account().await?,
        key_account,
    })
}

/// Which Steam account's own files are read for achievements (none: the most recent login).
#[tauri::command]
pub async fn set_achievement_steam_account(
    account_id: Option<u64>,
    achievements: State<'_, AchievementService>,
) -> Result<(), String> {
    let now = crate::persistence::playtime::now_ms().map_err(|e| e.to_string())?;
    achievements
        .tracking()
        .set_steam_account(account_id, now)
        .await
}
