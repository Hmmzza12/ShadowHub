use crate::application::launch_prefs::{LaunchPrefs, LaunchPrefsService};
use serde::Serialize;
use tauri::State;

#[tauri::command]
pub async fn launch_prefs_get(prefs: State<'_, LaunchPrefsService>) -> Result<LaunchPrefs, String> {
    prefs.get().await
}

#[tauri::command]
pub async fn launch_prefs_save(
    style: String,
    sound: bool,
    prefs: State<'_, LaunchPrefsService>,
) -> Result<(), String> {
    prefs.save(&style, sound).await
}

#[tauri::command]
pub async fn launch_intro_seen(prefs: State<'_, LaunchPrefsService>) -> Result<(), String> {
    prefs.mark_intro_seen().await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchContext {
    /// SHADOW HUB was started minimized or by Windows' start-up: its launch animation makes no sound.
    pub quiet: bool,
}

/// How this start was asked for. Nothing starts the app minimized today; `--minimized` and `--startup` are what a
/// shortcut or Windows' start-up entry would pass.
#[tauri::command]
pub fn launch_context() -> LaunchContext {
    LaunchContext {
        quiet: std::env::args().any(|arg| arg == "--minimized" || arg == "--startup"),
    }
}
