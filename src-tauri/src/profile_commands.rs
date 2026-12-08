//! The profile's commands (round 2, part 3). The Open dialog runs here, in Rust: the page never gets a general
//! file-picking API, and the chosen file is checked and re-encoded like a cover before it is kept.
use crate::{
    application::{
        manual_games::read_cover,
        profile_service::{ProfileService, ProfileView},
    },
    manual_commands::pick,
};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn profile_get(profile: State<'_, ProfileService>) -> Result<ProfileView, String> {
    profile.view().await
}

#[tauri::command]
pub async fn profile_set_name(
    name: Option<String>,
    profile: State<'_, ProfileService>,
) -> Result<ProfileView, String> {
    profile.set_name(name).await
}

#[tauri::command]
pub async fn profile_set_bio(
    bio: Option<String>,
    profile: State<'_, ProfileService>,
) -> Result<ProfileView, String> {
    profile.set_bio(bio).await
}

#[tauri::command]
pub async fn profile_set_avatar(
    kind: String,
    game_id: Option<String>,
    color: String,
    profile: State<'_, ProfileService>,
) -> Result<ProfileView, String> {
    profile.set_avatar(&kind, game_id, &color).await
}

#[tauri::command]
pub async fn profile_set_banner(
    kind: String,
    game_id: Option<String>,
    profile: State<'_, ProfileService>,
) -> Result<ProfileView, String> {
    profile.set_banner(&kind, game_id).await
}

/// Opens Windows' Open dialog for the picture or the banner. None when cancelled; a file that is too big
/// (over 20 MB) or cannot be used is refused with the reason.
#[tauri::command]
pub async fn profile_choose_image(
    app: AppHandle,
    target: String,
    profile: State<'_, ProfileService>,
) -> Result<Option<ProfileView>, String> {
    if target != "avatar" && target != "banner" {
        return Err("That is not a place for a picture.".into());
    }
    let title = if target == "avatar" {
        "Choose a picture"
    } else {
        "Choose a banner"
    };
    let Some(path) = pick(
        app,
        title,
        Some(("Images", &["png", "jpg", "jpeg", "webp"])),
        false,
    )
    .await
    else {
        return Ok(None);
    };
    let file = std::path::PathBuf::from(path);
    let bytes = tokio::task::spawn_blocking(move || read_cover(&file))
        .await
        .map_err(|_| "This image could not be opened.".to_owned())??;
    profile.set_image(&target, bytes).await.map(Some)
}

#[tauri::command]
pub async fn profile_set_showcase(
    game_ids: Vec<String>,
    profile: State<'_, ProfileService>,
) -> Result<ProfileView, String> {
    profile.set_showcase(game_ids).await
}

#[tauri::command]
pub async fn profile_reset(profile: State<'_, ProfileService>) -> Result<ProfileView, String> {
    profile.reset().await
}

#[tauri::command]
pub async fn profile_image(
    target: String,
    profile: State<'_, ProfileService>,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(
        profile.image_bytes(&target).await?,
    ))
}
