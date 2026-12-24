//! Places that hold far more than one game's saves. A folder is held against this list when it is approved;
//! what must be refused in every operation is in `fs::safe_root`.
use super::model::Result;
use std::path::{Path, PathBuf};

/// Folders a store makes for all its games, directly on a drive or in Program Files.
const STORES: &[&str] = &[
    "steam",
    "steamlibrary",
    "epic games",
    "gog games",
    "gog galaxy",
    "xboxgames",
    "windowsapps",
    "modifiablewindowsapps",
    "ea games",
    "electronic arts",
    "origin games",
    "ubisoft",
    "ubisoft game launcher",
    "riot games",
    "battle.net",
    "amazon games",
];

/// One spelling for a path: where it really is, without the long form, in small letters.
pub fn plain(path: &Path) -> String {
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = real.to_string_lossy().replace('/', "\\").to_lowercase();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    text.trim_end_matches('\\').to_owned()
}
/// Whether `child` is `parent` or inside it (both from `plain`).
pub fn under(child: &str, parent: &str) -> bool {
    child
        .strip_prefix(parent)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
}

/// What this PC has, in the spelling of `plain`.
#[derive(Clone, Debug, Default)]
pub struct Places {
    /// SHADOW HUB's own program and data folders.
    pub own: Vec<String>,
    /// The home folder, and Desktop, Documents and the like, wherever they were moved to.
    pub personal: Vec<String>,
    /// Folders the library looks for games or ROMs in.
    pub libraries: Vec<String>,
    /// Where the installed games are.
    pub games: Vec<String>,
}
impl Places {
    pub fn on_this_pc() -> Self {
        let mut own: Vec<PathBuf> = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
            .into_iter()
            .collect();
        own.extend(
            std::env::var_os("LOCALAPPDATA").map(|local| Path::new(&local).join("SHADOW HUB")),
        );
        let mut personal = known_folders();
        personal.extend(
            ["USERPROFILE", "OneDrive", "OneDriveConsumer", "PUBLIC"]
                .iter()
                .filter_map(std::env::var_os)
                .map(PathBuf::from),
        );
        let plain = |paths: Vec<PathBuf>| {
            paths
                .iter()
                .filter(|path| path.is_absolute())
                .map(|path| plain(path))
                .collect()
        };
        Self {
            own: plain(own),
            personal: plain(personal),
            ..Self::default()
        }
    }
    /// Refuses `path` when it is one of these places, or holds one of them.
    pub fn check(&self, path: &Path) -> Result<()> {
        let raw = plain(path);
        let holds = |places: &[String]| places.iter().any(|place| under(place, &raw));
        if self.own.iter().any(|own| under(&raw, own)) || holds(&self.own) {
            return Err("save_root_overlaps_storage".into());
        }
        let parts: Vec<&str> = raw.split('\\').collect();
        if holds(&self.personal) || someones_main_folder(&parts) {
            return Err("save_root_personal".into());
        }
        if holds(&self.libraries)
            || self
                .games
                .iter()
                .any(|game| game != &raw && under(game, &raw))
            || store_folder(path, &parts)
        {
            return Err("save_root_library".into());
        }
        Ok(())
    }
}
/// Another person's home folder on this PC, or one of its main folders.
fn someones_main_folder(parts: &[&str]) -> bool {
    match parts {
        [_, "users", _] => true,
        [_, "users", _, main] => matches!(
            *main,
            "desktop" | "documents" | "downloads" | "appdata" | "saved games" | "onedrive"
        ),
        [_, "users", _, "appdata", main] => matches!(*main, "local" | "locallow" | "roaming"),
        _ => false,
    }
}
fn store_folder(path: &Path, parts: &[&str]) -> bool {
    let steam =
        |folder: &Path| folder.join("steamapps").is_dir() || folder.join("steam.exe").is_file();
    let above = |levels: usize| path.ancestors().nth(levels).is_some_and(steam);
    let in_programs = |parent: &str| parent.starts_with("program files");
    match parts {
        [_, name] if STORES.contains(name) => return true,
        [_, parent, name] if in_programs(parent) && STORES.contains(name) => return true,
        [.., "steamapps"] | [.., "steamapps", _] | [.., "windowsapps"] => return true,
        // Steam's saves of every game, and of every game of one account.
        [.., "userdata"] if above(1) => return true,
        [.., "userdata", _] if above(2) => return true,
        _ => {}
    }
    steam(path)
}

#[cfg(windows)]
fn known_folders() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::{System::Com::CoTaskMemFree, UI::Shell::*};
    [
        FOLDERID_Profile,
        FOLDERID_Desktop,
        FOLDERID_Documents,
        FOLDERID_Downloads,
        FOLDERID_Pictures,
        FOLDERID_Music,
        FOLDERID_Videos,
        FOLDERID_SavedGames,
        FOLDERID_LocalAppData,
        FOLDERID_LocalAppDataLow,
        FOLDERID_RoamingAppData,
        FOLDERID_PublicDocuments,
        FOLDERID_PublicDesktop,
    ]
    .iter()
    .filter_map(|id| {
        let mut raw = std::ptr::null_mut();
        // SAFETY: on success Windows gives a nul-ended text, freed once below; on failure it gives null.
        unsafe {
            let done = SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut raw) >= 0;
            let path = (done && !raw.is_null()).then(|| {
                let length = (0..32_768).take_while(|at| *raw.add(*at) != 0).count();
                PathBuf::from(std::ffi::OsString::from_wide(std::slice::from_raw_parts(
                    raw, length,
                )))
            });
            CoTaskMemFree(raw.cast());
            path
        }
    })
    .collect()
}
#[cfg(not(windows))]
fn known_folders() -> Vec<PathBuf> {
    vec![]
}
