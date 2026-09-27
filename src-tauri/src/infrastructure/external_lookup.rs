//! A single fixed external lookup, not a general URL/command execution surface.
pub fn open_hltb() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let uri: Vec<u16> = "https://howlongtobeat.com/"
            .encode_utf16()
            .chain(Some(0))
            .collect();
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
        Err("Open https://howlongtobeat.com/ in your browser.".into())
    }
}
