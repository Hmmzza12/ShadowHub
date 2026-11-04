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

/// Gives the main window its large icon (taskbar, Alt+Tab) from the exe's own icon resource,
/// sized for the display. Tauri sets only the small icon, so Windows would scale up the 16 px one.
#[cfg(windows)]
pub fn set_large_window_icon(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::{
        Foundation::{HINSTANCE, HWND},
        UI::WindowsAndMessaging::{
            GetSystemMetrics, GetWindowLongPtrW, LoadImageW, SendMessageW, GWLP_HINSTANCE,
            ICON_BIG, IMAGE_ICON, LR_DEFAULTCOLOR, SM_CXICON, SM_CYICON, WM_SETICON,
        },
    };
    // tauri-build embeds icons/icon.ico (the owner's shadow-hub.ico) as icon group 32512.
    const APP_ICON: usize = 32512;
    let Ok(handle) = window.hwnd() else {
        return;
    };
    let hwnd = handle.0 as HWND;
    // SAFETY: `hwnd` is this process's live main window; the icon handle stays owned by the
    // window for the app's lifetime, and a failed load leaves the window unchanged.
    unsafe {
        let instance = GetWindowLongPtrW(hwnd, GWLP_HINSTANCE) as HINSTANCE;
        let icon = LoadImageW(
            instance,
            APP_ICON as *const u16,
            IMAGE_ICON,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            LR_DEFAULTCOLOR,
        );
        if !icon.is_null() {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize);
        }
    }
}
