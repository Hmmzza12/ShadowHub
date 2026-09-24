use crate::StartupError;

const ERROR_TITLE: &str = "SHADOW HUB startup error";

pub fn show(error: &StartupError) {
    let message = format!(
        "SHADOW HUB could not start.\n\n{error}\n\nNo alternate storage location was used."
    );
    show_native(&message);
}

#[cfg(windows)]
fn show_native(message: &str) {
    use std::{iter, ptr};

    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, MB_ICONERROR, MB_OK, MB_SETFOREGROUND,
    };

    let title = ERROR_TITLE
        .encode_utf16()
        .chain(iter::once(0))
        .collect::<Vec<_>>();
    let message = message
        .encode_utf16()
        .chain(iter::once(0))
        .collect::<Vec<_>>();

    // SAFETY: both UTF-16 buffers are nul-terminated and remain alive for the call.
    unsafe {
        MessageBoxW(
            ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
        );
    }
}

#[cfg(not(windows))]
fn show_native(message: &str) {
    eprintln!("{ERROR_TITLE}: {message}");
}
