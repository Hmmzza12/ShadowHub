//! Games added by the user, uninstalling games no store manages, and the native Open dialogs
//! used for them (and for choosing a save folder). The dialogs run here, in Rust; the page never
//! gets a general file-picking API.
use crate::application::manual_games::{
    read_cover, AddedFacts, ManualEntry, ManualGames, Uninstaller,
};
use tauri::{AppHandle, Manager, State};

pub(crate) async fn pick(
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

/// Opens Windows' Open dialog for an emulator's program (.exe). None when cancelled.
#[tauri::command]
pub async fn pick_emulator_program(app: AppHandle) -> Option<String> {
    pick(
        app,
        "Choose the emulator's program",
        Some(("Programs", &["exe"])),
        false,
    )
    .await
}

/// Opens Windows' Open dialog for an extension package. None when cancelled.
#[tauri::command]
pub async fn pick_extension_package(app: AppHandle) -> Option<String> {
    pick(
        app,
        "Choose an extension",
        Some(("Extensions", &["shadowext"])),
        false,
    )
    .await
}

/// Opens Windows' Open dialog for an achievement rule pack. None when cancelled.
#[tauri::command]
pub async fn pick_rule_pack(app: AppHandle) -> Option<String> {
    pick(
        app,
        "Choose an achievement rule pack",
        Some(("Achievement rule packs", &["shadowpack"])),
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

/// The text of a recovery key file: 24 numbered words only (the BIP39 words the page shows,
/// never the service's own form), so the page cannot write anything else through this command.
pub fn recovery_key_text(words: &[String]) -> Result<String, String> {
    let valid = words.len() == 24
        && words
            .iter()
            .all(|w| (3..=8).contains(&w.len()) && w.chars().all(|c| c.is_ascii_lowercase()));
    if !valid {
        return Err("This recovery key could not be saved.".into());
    }
    let rows: Vec<String> = words
        .chunks(4)
        .enumerate()
        .map(|(row, chunk)| {
            chunk
                .iter()
                .enumerate()
                .map(|(i, w)| format!("{:>2}. {:<8}", row * 4 + i + 1, w))
                .collect::<Vec<_>>()
                .join("  ")
                .trim_end()
                .to_owned()
        })
        .collect();
    Ok(format!(
        "SHADOW HUB Cloud recovery key\r\n\r\n{}\r\n\r\nKeep this file somewhere private, away from this PC if you can.\r\n\
         It is the only way back into your Cloud saves if you lose every signed-in PC.\r\n\
         SHADOW HUB will never ask for it by email or chat.\r\n",
        rows.join("\r\n")
    ))
}

/// G8 "Save as a file…": Windows' Save dialog for a plain .txt. The file is written only where
/// the user chose; nothing is saved anywhere automatically. False when cancelled.
#[tauri::command]
pub async fn save_recovery_key_file(app: AppHandle, words: Vec<String>) -> Result<bool, String> {
    let text = recovery_key_text(&words)?;
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title("Save your recovery key")
        .set_file_name("SHADOW HUB recovery key.txt")
        .add_filter("Text", &["txt"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let Some(handle) = dialog.save_file().await else {
        return Ok(false);
    };
    let path = handle.path().to_path_buf();
    tokio::task::spawn_blocking(move || std::fs::write(path, text))
        .await
        .map_err(|_| "The file could not be saved.".to_owned())?
        .map_err(|_| "The file could not be saved. Choose another folder.".to_owned())?;
    Ok(true)
}

/// Adds a game by hand; returns its id.
#[tauri::command]
pub async fn add_manual_game(
    title: String,
    program: String,
    cover: Option<String>,
    manual: State<'_, ManualGames>,
    art: State<'_, crate::application::title_art::TitleArtService>,
) -> Result<String, String> {
    let id = manual.add(&title, &program, cover.as_deref()).await?;
    // The game has no store to supply its pictures: look its title up now (D81).
    art.wake();
    Ok(id)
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

/// "Locate…": a game no store manages was moved; this is its program now. It stays the same game.
#[tauri::command]
pub async fn locate_manual_game(
    game_id: String,
    program: String,
    manual: State<'_, ManualGames>,
) -> Result<(), String> {
    manual.locate(&game_id, &program).await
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

#[cfg(test)]
mod recovery_file_tests {
    use super::recovery_key_text;

    #[test]
    fn writes_only_twenty_four_numbered_words() {
        let words: Vec<String> = (0..24)
            .map(|i| format!("word{}", (b'a' + i as u8) as char))
            .collect();
        let text = recovery_key_text(&words).unwrap();
        assert!(text.starts_with("SHADOW HUB Cloud recovery key"));
        assert!(text.contains(" 1. worda"));
        assert!(text.contains("24. wordx"));
        let rows = text
            .lines()
            .filter(|l| l.trim_start().starts_with(|c: char| c.is_ascii_digit()))
            .count();
        assert_eq!(rows, 6);
        // Anything else is refused: wrong count, not lowercase letters, too long.
        assert!(recovery_key_text(&words[..23]).is_err());
        let mut odd = words.clone();
        odd[3] = "Word4".into();
        assert!(recovery_key_text(&odd).is_err());
        odd[3] = "abcdefghij".into();
        assert!(recovery_key_text(&odd).is_err());
    }
}
