//! A few fixed external pages, not a general URL/command execution surface.
pub fn open_hltb() -> Result<(), String> {
    open("https://howlongtobeat.com/")
}

/// A fixed page of the app's own (Settings › About). `'static`: an address built while running can't get here.
pub fn open_fixed_page(url: &'static str) -> Result<(), String> {
    open(url)
}

/// A game's page on Steam's store. The number is checked by the caller (digits only).
pub fn open_steam_store_page(app_id: &str) -> Result<(), String> {
    if app_id.is_empty() || app_id.len() > 16 || !app_id.bytes().all(|c| c.is_ascii_digit()) {
        return Err("That is not a Steam game.".into());
    }
    open(&format!("https://store.steampowered.com/app/{app_id}"))
}

/// A search for a game's title on Epic's store, in the default browser ("Search Epic's store"): the address
/// is built here from the title and nothing is fetched by the app.
pub fn open_epic_store_search(title: &str) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 200 || title.chars().any(char::is_control) {
        return Err("That title can't be searched.".into());
    }
    let mut url = reqwest::Url::parse("https://store.epicgames.com/en-US/browse")
        .map_err(|_| "Epic's store could not be opened.".to_owned())?;
    url.query_pairs_mut().append_pair("q", title);
    open(url.as_str())
}

/// SteamGridDB's page where a person makes their free API key (a fixed address).
pub fn open_steamgriddb_api_page() -> Result<(), String> {
    open("https://www.steamgriddb.com/profile/preferences/api")
}

/// Where a person gets their own keys for a service (fixed addresses): IGDB's account setup on Twitch, and
/// Steam's Web API key page.
pub fn open_key_help(service: &str) -> Result<(), String> {
    match service {
        "igdb" => open("https://api-docs.igdb.com/#account-creation"),
        "steam" => open("https://steamcommunity.com/dev/apikey"),
        // RetroAchievements: the settings page with the web API key (after signing in), and the page that
        // lists the emulators with RetroAchievements built in.
        "retroachievements" => open("https://retroachievements.org/settings"),
        "retroachievements-emulators" => open("https://retroachievements.org/downloads"),
        _ => Err("That page is not available.".into()),
    }
}

/// An image search for these words in the browser (DuckDuckGo, SafeSearch on), when the picker's own web
/// search cannot answer. The address is built here from the words; nothing else is opened.
pub fn open_web_image_search(query: &str) -> Result<(), String> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 200 || query.chars().any(char::is_control) {
        return Err("web_bad_query".into());
    }
    let mut url = reqwest::Url::parse("https://duckduckgo.com/").map_err(|_| "web_unavailable")?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("iax", "images")
        .append_pair("ia", "images")
        .append_pair("kp", "1");
    open(url.as_str())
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
