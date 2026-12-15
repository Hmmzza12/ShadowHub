//! A few fixed external pages, not a general URL/command execution surface.
pub fn open_hltb() -> Result<(), String> {
    open("https://howlongtobeat.com/")
}

/// A game's page on Steam's store. The number is checked by the caller (digits only).
pub fn open_steam_store_page(app_id: &str) -> Result<(), String> {
    if app_id.is_empty() || app_id.len() > 16 || !app_id.bytes().all(|c| c.is_ascii_digit()) {
        return Err("That is not a Steam game.".into());
    }
    open(&format!("https://store.steampowered.com/app/{app_id}"))
}

/// SteamGridDB's page where a person makes their free API key (a fixed address).
pub fn open_steamgriddb_api_page() -> Result<(), String> {
    open("https://www.steamgriddb.com/profile/preferences/api")
}

fn open(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let uri: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
        let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err("The default browser could not be opened.".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(format!("Open {url} in your browser."))
    }
}
