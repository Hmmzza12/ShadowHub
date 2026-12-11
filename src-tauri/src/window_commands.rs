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

/// The tray icon that stands in for the window while a game with "close to the tray" is played.
const PLAY_TRAY: &str = "play-tray";

/// Shows the window again and takes the tray icon away.
fn bring_back(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = app.remove_tray_by_id(PLAY_TRAY);
}

/// D97: while a game with "close to the tray while playing" runs, the window goes to a tray icon; clicking the
/// icon, or its "Open SHADOW HUB", brings the window back. The page asks for it when the game's play is verified.
#[tauri::command]
pub fn window_hide_to_tray(app: tauri::AppHandle, window: tauri::Window) -> Result<(), String> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    };
    let failed = |_| "The window could not go to the tray.".to_owned();
    if app.tray_by_id(PLAY_TRAY).is_none() {
        let open = MenuItem::with_id(&app, "open", "Open SHADOW HUB", true, None::<&str>)
            .map_err(failed)?;
        let menu = Menu::with_items(&app, &[&open]).map_err(failed)?;
        let mut tray = TrayIconBuilder::with_id(PLAY_TRAY)
            .tooltip("SHADOW HUB")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| {
                if event.id().as_ref() == "open" {
                    bring_back(app);
                }
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    bring_back(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            tray = tray.icon(icon.clone());
        }
        tray.build(&app).map_err(failed)?;
    }
    window.hide().map_err(failed)
}

/// The game's session ended: when the window went to the tray for it, it comes back. Decided here, not by the
/// page: a hidden page may have stopped polling, and would never learn that the game ended.
pub fn restore_if_in_tray(app: &tauri::AppHandle) {
    if app.tray_by_id(PLAY_TRAY).is_some() {
        bring_back(app);
    }
}

/// Brings the window back from the tray (the person turned the setting off while the window was hidden).
#[tauri::command]
pub fn window_restore_from_tray(app: tauri::AppHandle) {
    bring_back(&app);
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

/// TV mode's power menu (D2): sleep this PC, or restart or shut it down after the menu asked a
/// second time. Only these three fixed actions exist; nothing else is run.
#[tauri::command]
pub fn power_action(action: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let system = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"))
            .join("System32");
        match action.as_str() {
            "sleep" => {
                // SAFETY: plain Win32 call; FALSE, FALSE, FALSE asks for sleep (not hibernate)
                // and lets other applications object.
                let ok = unsafe {
                    windows_sys::Win32::System::Power::SetSuspendState(false, false, false)
                };
                if !ok {
                    return Err("This PC could not go to sleep.".into());
                }
                Ok(())
            }
            "restart" | "shutdown" => std::process::Command::new(system.join("shutdown.exe"))
                .args([if action == "restart" { "/r" } else { "/s" }, "/t", "0"])
                .spawn()
                .map(|_| ())
                .map_err(|_| "Windows could not be asked to do that.".into()),
            _ => Err("That power action is not available.".into()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = action;
        Err("Power actions are only available on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_three_power_actions_exist() {
        // Never call the real ones from tests.
        for action in ["", "hibernate", "logoff", "shutdown /f", "restart;calc"] {
            assert!(super::power_action(action.into()).is_err(), "{action}");
        }
    }
}

/// How much of the dark tint Acrylic carries (0 to 255). Calm keeps the desktop's colour quiet; Strong
/// lets much more of it through. The panels' own see-through (Glass strength) comes on top of this.
fn acrylic_tint_alpha(strength: Option<&str>) -> u8 {
    match strength {
        Some("strong") => 112,
        _ => 176,
    }
}

/// D65, D79, D93: Glass's "My desktop" background through the window. Calm is Mica Alt: the wallpaper's
/// colour only, no blur of the windows behind (Mica where Windows has no Mica Alt, Acrylic where it has no
/// Mica). Strong is Acrylic: more colour, and the windows behind it show, blurred, under a dark tint.
/// Turns it on or off and answers whether it is on now: false where Windows refuses it, where the page then
/// uses a solid tint. Off for every other case, so the window is opaque again.
#[tauri::command]
pub fn window_set_backdrop(
    window: tauri::WebviewWindow,
    on: bool,
    strength: Option<String>,
) -> bool {
    use tauri::window::{Color, Effect, EffectsBuilder};
    if on {
        let alpha = acrylic_tint_alpha(strength.as_deref());
        let acrylic = || {
            window
                .set_effects(
                    EffectsBuilder::new()
                        .effect(Effect::Acrylic)
                        .color(Color(18, 18, 22, alpha))
                        .build(),
                )
                .is_ok()
        };
        let mica = |effect: Effect| {
            window
                .set_effects(EffectsBuilder::new().effect(effect).build())
                .is_ok()
        };
        // Glass is dark, so the dark variants of Mica are asked for, whatever the PC's own theme is.
        let applied = if strength.as_deref() == Some("strong") {
            acrylic()
        } else {
            mica(Effect::TabbedDark) || mica(Effect::MicaDark) || acrylic()
        };
        if applied {
            // The page paints its own panels; what is behind it must be clear for Acrylic to show.
            let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
        }
        applied
    } else {
        let _ = window.set_effects(None);
        let _ = window.set_background_color(None);
        false
    }
}

/// D93: the wallpaper's main colour as `#rrggbb` (already darkened to a tint), or nothing when there is no
/// picture to take it from. Windows draws Mica and Acrylic as a flat grey while the window is not the active
/// one; Glass covers that with this colour. The answer is kept until the wallpaper changes.
#[tauri::command]
pub async fn wallpaper_tint() -> Option<String> {
    tokio::task::spawn_blocking(crate::infrastructure::wallpaper::current_tint)
        .await
        .ok()
        .flatten()
}
