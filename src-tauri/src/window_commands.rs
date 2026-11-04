//! The app's own title bar (D35) drives the frameless main window through these commands, so the
//! window capability keeps granting no core permissions.

#[tauri::command]
pub fn window_minimize(window: tauri::Window) -> Result<(), String> {
    window
        .minimize()
        .map_err(|_| "The window could not be minimized.".into())
}

/// Maximizes, or restores when already maximized. Returns the new maximized state.
#[tauri::command]
pub fn window_toggle_maximize(window: tauri::Window) -> Result<bool, String> {
    let maximized = window
        .is_maximized()
        .map_err(|_| "The window state could not be read.".to_owned())?;
    if maximized {
        window.unmaximize()
    } else {
        window.maximize()
    }
    .map_err(|_| "The window could not be resized.".to_owned())?;
    Ok(!maximized)
}

#[tauri::command]
pub fn window_is_maximized(window: tauri::Window) -> Result<bool, String> {
    window
        .is_maximized()
        .map_err(|_| "The window state could not be read.".into())
}

#[tauri::command]
pub fn window_close(window: tauri::Window) -> Result<(), String> {
    window
        .close()
        .map_err(|_| "The window could not be closed.".into())
}

/// Starts the native move loop, so dragging the title bar snaps to screen edges like any window.
#[tauri::command]
pub fn window_start_drag(window: tauri::Window) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|_| "The window could not be moved.".into())
}
