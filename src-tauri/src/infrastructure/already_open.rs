//! Starting the program a second time: the library is in use by the window that is already open, so that
//! window comes to the front and a short note says why nothing new opened.

const TITLE: &str = "SHADOW HUB";
#[cfg(any(windows, test))]
const OPEN_IN_FRONT: &str = "SHADOW HUB is already open.";
const OPEN_ELSEWHERE: &str =
    "SHADOW HUB is already open. Look for its window on the taskbar or by the clock.";

#[cfg(windows)]
pub fn show() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND,
    };
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
    let window = windows::open_window();
    // In front before the note, so the note lies over the window it speaks of; and again after it closes.
    if let Some(window) = window {
        windows::to_front(window);
    }
    let message = wide(if window.is_some() {
        OPEN_IN_FRONT
    } else {
        OPEN_ELSEWHERE
    });
    let title = wide(TITLE);
    // SAFETY: both texts end with a nul and outlive the call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND,
        );
    }
    if let Some(window) = window {
        windows::to_front(window);
    }
}

#[cfg(not(windows))]
pub fn show() {
    eprintln!("{TITLE}: {OPEN_ELSEWHERE}");
}

#[cfg(windows)]
mod windows {
    use crate::infrastructure::game_processes::{NativeProcessControl, ProcessControl};
    use std::path::Path;
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::{
            EnumWindows, GetClassNameW, GetWindow, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible, SetForegroundWindow, ShowWindow, GW_OWNER, SW_RESTORE, SW_SHOW,
        },
    };

    /// The class the app's own windows have; its hidden helper windows have others.
    const CLASS: &str = "Tauri Window";

    struct Search {
        processes: Vec<u32>,
        visible: Option<HWND>,
        hidden: Option<HWND>,
    }

    unsafe extern "system" fn look(window: HWND, search: LPARAM) -> i32 {
        // SAFETY: `search` is the Search given to EnumWindows below, alive for the whole call.
        let search = unsafe { &mut *(search as *mut Search) };
        let mut owner = 0;
        let mut class = [0_u16; 64];
        // SAFETY: `window` comes from Windows; both outputs are valid for their sizes.
        let (length, visible) = unsafe {
            GetWindowThreadProcessId(window, &mut owner);
            if !search.processes.contains(&owner) || !GetWindow(window, GW_OWNER).is_null() {
                return 1;
            }
            (
                GetClassNameW(window, class.as_mut_ptr(), class.len() as i32),
                IsWindowVisible(window) != 0,
            )
        };
        if String::from_utf16_lossy(&class[..length.max(0) as usize]) == CLASS {
            let place = if visible {
                &mut search.visible
            } else {
                &mut search.hidden
            };
            place.get_or_insert(window);
        }
        1
    }

    /// The window of this same program, run from the same file: another copy with a library of its own is
    /// not the one in the way. A window hidden in the tray while a game runs counts when no other shows.
    pub fn open_window() -> Option<HWND> {
        let own = std::env::current_exe().ok()?;
        let own_id = std::process::id();
        let processes: Vec<u32> = NativeProcessControl
            .running()
            .ok()?
            .into_iter()
            .filter(|process| process.process_id != own_id && same_file(&process.path, &own))
            .map(|process| process.process_id)
            .collect();
        if processes.is_empty() {
            return None;
        }
        let mut search = Search {
            processes,
            visible: None,
            hidden: None,
        };
        // SAFETY: `look` only uses `search`, which outlives the call.
        unsafe {
            EnumWindows(Some(look), &mut search as *mut Search as LPARAM);
        }
        search.visible.or(search.hidden)
    }

    pub fn same_file(one: &Path, other: &Path) -> bool {
        let plain = |path: &Path| {
            std::fs::canonicalize(path)
                .unwrap_or_else(|_| path.to_path_buf())
                .to_string_lossy()
                .to_lowercase()
        };
        one == other || plain(one) == plain(other)
    }

    pub fn to_front(window: HWND) {
        // SAFETY: plain calls; a window that is gone by now makes them fail, nothing else.
        unsafe {
            if IsIconic(window) != 0 {
                ShowWindow(window, SW_RESTORE);
            } else if IsWindowVisible(window) == 0 {
                ShowWindow(window, SW_SHOW);
            }
            SetForegroundWindow(window);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_note_is_not_an_error() {
        for text in [TITLE, OPEN_IN_FRONT, OPEN_ELSEWHERE] {
            assert!(!text.to_lowercase().contains("error"));
        }
        assert!(OPEN_IN_FRONT.starts_with("SHADOW HUB is already open"));
        assert!(OPEN_ELSEWHERE.starts_with("SHADOW HUB is already open"));
    }

    #[cfg(windows)]
    #[test]
    fn only_the_same_program_file_counts() {
        let folder = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let one = folder.path().join("shadow-hub.exe");
        let copy = other.path().join("shadow-hub.exe");
        std::fs::write(&one, b"").unwrap();
        std::fs::write(&copy, b"").unwrap();
        let shouted = std::path::PathBuf::from(one.to_string_lossy().to_uppercase());
        assert!(windows::same_file(&one, &one));
        assert!(windows::same_file(
            &folder.path().join(".").join("shadow-hub.exe"),
            &one
        ));
        assert!(!windows::same_file(&copy, &one));
        assert!(windows::same_file(&shouted, &one));
    }
}
