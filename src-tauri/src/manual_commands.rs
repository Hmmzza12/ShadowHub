//! Games added by the user, uninstalling games no store manages, and the native Open dialogs
//! used for them (and for choosing a save folder). The dialogs run here, in Rust; the page never
//! gets a general file-picking permission.
use crate::application::manual_games::{ManualGames, Uninstaller};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

async fn pick(
    app: AppHandle,
    title: &str,
    filter: Option<(&str, &[&str])>,
    folder: bool,
) -> Option<String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    if let Some((name, extensions)) = filter {
        dialog = dialog.add_filter(name, extensions);
    }
    let reply = move |path: Option<tauri_plugin_dialog::FilePath>| {
        let _ = sender.send(path);
    };
    if folder {
        dialog.pick_folder(reply);
    } else {
        dialog.pick_file(reply);
    }
    receiver
        .await
        .ok()
        .flatten()
        .and_then(|path| path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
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

/// Opens Windows' Open dialog for a cover image. None when cancelled.
#[tauri::command]
pub async fn pick_cover_image(app: AppHandle) -> Option<String> {
    pick(
        app,
        "Choose a cover image",
        Some(("Images", &["png", "jpg", "jpeg", "webp"])),
        false,
    )
    .await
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

/// Forgets the "added by you" entry behind a game, so a refresh doesn't bring it back.
#[tauri::command]
pub async fn forget_manual_game(
    game_id: String,
    manual: State<'_, ManualGames>,
) -> Result<(), String> {
    manual.forget(&game_id).await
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
