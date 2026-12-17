use crate::{
    application::{couch_settings::CouchSettings, ui_preferences::UiPreferences, ScanCoordinator},
    persistence::Database,
};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{PhysicalPosition, PhysicalSize, State, WebviewWindow};

#[derive(Default)]
pub struct DisplayRuntime(pub Mutex<Option<WindowPlacement>>);
pub struct WindowPlacement {
    size: PhysicalSize<u32>,
    position: PhysicalPosition<i32>,
    maximized: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayState {
    preferences: CouchSettings,
    fullscreen: bool,
}

#[tauri::command]
pub async fn display_state(
    window: WebviewWindow,
    database: State<'_, Database>,
) -> Result<DisplayState, String> {
    Ok(DisplayState {
        preferences: CouchSettings::load(database.pool())
            .await
            .map_err(|_| "Display preferences unavailable.")?,
        fullscreen: window
            .is_fullscreen()
            .map_err(|_| "Window state unavailable.")?,
    })
}

#[tauri::command]
pub async fn save_couch_settings(
    settings: CouchSettings,
    database: State<'_, Database>,
    scans: State<'_, ScanCoordinator>,
) -> Result<CouchSettings, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    settings.save(database.pool()).await?;
    Ok(settings)
}

/// This PC's interface preferences (Settings).
#[tauri::command]
pub async fn ui_preferences(database: State<'_, Database>) -> Result<UiPreferences, String> {
    UiPreferences::load(database.pool()).await
}

#[tauri::command]
pub async fn save_ui_preferences(
    preferences: UiPreferences,
    database: State<'_, Database>,
    scans: State<'_, ScanCoordinator>,
) -> Result<UiPreferences, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    preferences.save(database.pool()).await?;
    Ok(preferences)
}

/// Developer options (Settings › System): this PC only.
#[tauri::command]
pub async fn developer_options(database: State<'_, Database>) -> Result<bool, String> {
    crate::application::ui_preferences::developer_options(database.pool()).await
}

#[tauri::command]
pub async fn set_developer_options(
    on: bool,
    database: State<'_, Database>,
) -> Result<bool, String> {
    crate::application::ui_preferences::set_developer_options(database.pool(), on).await?;
    Ok(on)
}

/// Whether the welcome still shows on this PC (onboarding, 5.9).
#[tauri::command]
pub async fn onboarding_state(database: State<'_, Database>) -> Result<String, String> {
    crate::application::ui_preferences::onboarding(database.pool()).await
}

#[tauri::command]
pub async fn set_onboarding_state(
    state: String,
    database: State<'_, Database>,
) -> Result<String, String> {
    crate::application::ui_preferences::set_onboarding(database.pool(), &state).await?;
    Ok(state)
}

#[tauri::command]
pub fn set_couch_fullscreen(
    fullscreen: bool,
    window: WebviewWindow,
    runtime: State<'_, DisplayRuntime>,
) -> Result<bool, String> {
    let mut previous = runtime
        .0
        .lock()
        .map_err(|_| "Window transition unavailable.")?;
    if window
        .is_fullscreen()
        .map_err(|_| "Window state unavailable.")?
        == fullscreen
    {
        return Ok(fullscreen);
    }
    if fullscreen {
        let placement = WindowPlacement {
            size: window
                .inner_size()
                .map_err(|_| "Window size unavailable.")?,
            position: window
                .outer_position()
                .map_err(|_| "Window position unavailable.")?,
            maximized: window
                .is_maximized()
                .map_err(|_| "Window state unavailable.")?,
        };
        window
            .set_fullscreen(true)
            .map_err(|_| "Fullscreen could not be entered. Desktop remains available.")?;
        *previous = Some(placement);
    } else {
        window
            .set_fullscreen(false)
            .map_err(|_| "Fullscreen could not be exited. Use Alt+F4 to close.")?;
        if let Some(saved) = previous.take() {
            if saved.maximized {
                window.maximize()
            } else {
                window
                    .unmaximize()
                    .and_then(|_| window.set_size(saved.size))
                    .and_then(|_| window.set_position(saved.position))
            }
            .map_err(|_| {
                "Fullscreen exited, but the previous window bounds could not be restored."
            })?;
        }
    }
    Ok(fullscreen)
}
