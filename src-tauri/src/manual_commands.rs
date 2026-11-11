//! Games added by the user, uninstalling games no store manages, and the native Open dialogs
//! used for them (and for choosing a save folder). The dialogs run here, in Rust; the page never
//! gets a general file-picking API.
use crate::application::manual_games::{
    read_cover, AddedFacts, ManualEntry, ManualGames, Uninstaller,
};
use tauri::{AppHandle, Manager, State};

async fn pick(
    app: AppHandle,
    title: &str,
    filter: Option<(&str, &[&str])>,
    folder: bool,
) -> Option<String> {
    let mut dialog = rfd::AsyncFileDialog::new().set_title(title);
    // Opened over SHADOW HUB's window, so it stays in front of it.
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    if let Some((name, extensions)) = filter {
        dialog = dialog.add_filter(name, extensions);
    }
    let picked = if folder {
        dialog.pick_folder().await
    } else {
        dialog.pick_file().await
    };
    picked.map(|handle| handle.path().to_string_lossy().into_owned())
}

/// Opens Windows' Open dialog for a game's program (.exe). None when cancelled.
#[tauri::command]
pub async fn pick_game_program(app: AppHandle) -> Option<String> {
    pick(
        app,
        "Choose the game's program",
        Some(("Programs", &["exe"])),
        false,
    )
    .await
}

/// Opens Windows' Open dialog for a cover image. None when cancelled. The picked image is
/// checked right away, so one that is too big (over 20 MB) or cannot be used is refused here,
/// with the reason.
#[tauri::command]
pub async fn pick_cover_image(app: AppHandle) -> Result<Option<String>, String> {
    let Some(path) = pick(
        app,
        "Choose a cover image",
        Some(("Images", &["png", "jpg", "jpeg", "webp"])),
        false,
    )
    .await
    else {
        return Ok(None);
    };
    let file = std::path::PathBuf::from(&path);
    tokio::task::spawn_blocking(move || read_cover(&file))
        .await
        .map_err(|_| "This image could not be opened.".to_owned())??;
    Ok(Some(path))
}

/// Opens Windows' folder picker (for example a game's save folder). None when cancelled.
#[tauri::command]
pub async fn pick_folder(app: AppHandle, title: Option<String>) -> Option<String> {
    let title = title
        .filter(|text| !text.trim().is_empty() && text.chars().count() <= 120)
        .unwrap_or_else(|| "Choose a folder".to_owned());
    pick(app, &title, None, true).await
}

/// Adds a game by hand; returns its id.
#[tauri::command]
pub async fn add_manual_game(
    title: String,
    program: String,
    cover: Option<String>,
    manual: State<'_, ManualGames>,
) -> Result<String, String> {
    manual.add(&title, &program, cover.as_deref()).await
}

/// "Remove from library" for a game no store manages. A refresh doesn't bring it back. Returns
/// what Undo needs.
#[tauri::command]
pub async fn remove_from_library(
    game_id: String,
    manual: State<'_, ManualGames>,
) -> Result<Vec<ManualEntry>, String> {
    manual.remove(&game_id).await
}

/// Undo for "Remove from library": puts the game back as it was.
#[tauri::command]
pub async fn restore_to_library(
    game_id: String,
    entries: Vec<ManualEntry>,
    manual: State<'_, ManualGames>,
) -> Result<(), String> {
    manual.restore(&game_id, &entries).await
}

/// When a game no store manages was added and where its program is; None for store games.
#[tauri::command]
pub async fn game_added_facts(
    game_id: String,
    manual: State<'_, ManualGames>,
) -> Result<Option<AddedFacts>, String> {
    manual.added_facts(&game_id).await
}

/// The Windows-registered uninstaller of a game no store manages, if it has one.
#[tauri::command]
pub async fn game_uninstaller(
    game_id: String,
    manual: State<'_, ManualGames>,
) -> Result<Option<Uninstaller>, String> {
    manual.uninstaller(&game_id).await
}

/// Starts that uninstaller, after the user confirmed.
#[tauri::command]
pub async fn run_game_uninstaller(
    game_id: String,
    confirmed: bool,
    manual: State<'_, ManualGames>,
) -> Result<(), String> {
    if !confirmed {
        return Err("Confirm before uninstalling.".into());
    }
    manual.run_uninstaller(&game_id).await
}
