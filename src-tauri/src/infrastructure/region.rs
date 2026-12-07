//! The country of the PC's Windows region setting (Settings › Time & language › Region), as a two
//! letter code such as "MA". It is the only thing about the person that goes to Steam's public
//! store, as the `cc` of its address, so prices come in the currency of that country.

/// A country code from a region name: two ASCII letters, upper-cased. Anything else (an empty
/// answer, a number such as "001", the "XX" of an unknown place, a longer name) is not a country.
pub fn country_code(raw: &str) -> Option<String> {
    let code = raw.trim().to_ascii_uppercase();
    (code.len() == 2 && code.bytes().all(|b| b.is_ascii_uppercase()) && code != "XX")
        .then_some(code)
}

/// Steam's name for a Windows display language ("fr-FR" is "french"); English when the language is not
/// one Steam has or cannot be read. Only this name goes to Steam's public store, with the country.
pub fn steam_language(tag: &str) -> &'static str {
    let tag = tag.trim().to_ascii_lowercase();
    let (base, rest) = tag.split_once('-').unwrap_or((tag.as_str(), ""));
    match base {
        "en" => "english",
        "fr" => "french",
        "de" => "german",
        "es" if rest.starts_with("419")
            || matches!(rest, "mx" | "ar" | "co" | "cl" | "pe" | "ve" | "us") =>
        {
            "latam"
        }
        "es" => "spanish",
        "it" => "italian",
        "pt" if rest == "br" => "brazilian",
        "pt" => "portuguese",
        "ru" => "russian",
        "pl" => "polish",
        "tr" => "turkish",
        "ja" => "japanese",
        "ko" => "koreana",
        "zh" if rest.contains("tw")
            || rest.contains("hk")
            || rest.contains("mo")
            || rest.contains("hant") =>
        {
            "tchinese"
        }
        "zh" => "schinese",
        "nl" => "dutch",
        "sv" => "swedish",
        "da" => "danish",
        "fi" => "finnish",
        "nb" | "nn" | "no" => "norwegian",
        "cs" => "czech",
        "hu" => "hungarian",
        "ro" => "romanian",
        "uk" => "ukrainian",
        "ar" => "arabic",
        "th" => "thai",
        "vi" => "vietnamese",
        "el" => "greek",
        "bg" => "bulgarian",
        _ => "english",
    }
}

/// Steam's name for the PC's Windows display language (English when it cannot be read).
pub fn user_steam_language() -> &'static str {
    read_ui_language().map_or("english", |tag| steam_language(&tag))
}

#[cfg(windows)]
fn read_ui_language() -> Option<String> {
    use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    // SAFETY: the first call only asks how long the answer is; the buffer is then that long.
    unsafe {
        let mut count = 0u32;
        let mut length = 0u32;
        if GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            std::ptr::null_mut(),
            &mut length,
        ) == 0
            || length < 2
            || length > 4096
        {
            return None;
        }
        let mut buffer = vec![0u16; length as usize];
        if GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            buffer.as_mut_ptr(),
            &mut length,
        ) == 0
        {
            return None;
        }
        // A list of zero-terminated names; the first is the preferred one.
        let end = buffer.iter().position(|c| *c == 0)?;
        String::from_utf16(&buffer[..end])
            .ok()
            .filter(|s| !s.is_empty())
    }
}

#[cfg(not(windows))]
fn read_ui_language() -> Option<String> {
    None
}

/// The user's Windows region as a country code, or `None` when it cannot be read.
pub fn user_country() -> Option<String> {
    read_region().and_then(|raw| country_code(&raw))
}

#[cfg(windows)]
fn read_region() -> Option<String> {
    use windows_sys::Win32::Globalization::{GetGeoInfoW, GetUserGeoID, GEOCLASS_NATION, GEO_ISO2};
    // SAFETY: both calls only read system settings; the buffer is as long as it is said to be.
    unsafe {
        let geo = GetUserGeoID(GEOCLASS_NATION);
        // 0 and -1 (GEOID_NOT_AVAILABLE) mean the person has not set a region.
        if geo <= 0 {
            return None;
        }
        let mut buffer = [0u16; 16];
        let written = GetGeoInfoW(geo, GEO_ISO2, buffer.as_mut_ptr(), buffer.len() as i32, 0);
        if written <= 1 {
            return None;
        }
        // `written` counts the closing zero.
        String::from_utf16(&buffer[..written as usize - 1]).ok()
    }
}

#[cfg(not(windows))]
fn read_region() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_checked() {
        assert_eq!(country_code("de").as_deref(), Some("DE"));
        assert_eq!(country_code("001"), None);
        assert_eq!(country_code("XX"), None);
    }

    #[test]
    fn this_pcs_region_is_a_two_letter_country_or_nothing() {
        let found = user_country();
        println!(
            "region read here: {}",
            found.as_deref().map_or("none", |_| "a country")
        );
        if let Some(country) = found {
            assert_eq!(country.len(), 2);
            assert!(country.bytes().all(|b| b.is_ascii_uppercase()));
        }
    }
}
