use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

use thiserror::Error;

use super::vdf::{self, Value};
use crate::plugins::{InstalledCopy, Presence};

const LIBRARY_FOLDERS_LIMIT: u64 = 4 * 1024 * 1024;
const APP_MANIFEST_LIMIT: u64 = 2 * 1024 * 1024;
const LOGIN_USERS_LIMIT: u64 = 1024 * 1024;
const LOCAL_CONFIG_LIMIT: u64 = 64 * 1024 * 1024;
const ACHIEVEMENT_FILE_LIMIT: u64 = 8 * 1024 * 1024;
/// A SteamID64 is this number plus the account number the `userdata` folders are named by.
/// A SteamID64 minus this is the account number Steam uses in file names.
pub const STEAM_ID64_BASE: u64 = 76_561_197_960_265_728;

#[derive(Clone, Debug)]
pub struct LocalSteamScanner {
    configured_root: Option<PathBuf>,
}

impl LocalSteamScanner {
    pub fn new(configured_root: Option<PathBuf>) -> Self {
        Self { configured_root }
    }

    pub fn scan(
        &self,
        on_game: &mut dyn FnMut(LocalSteamGame) -> bool,
    ) -> Result<LocalSteamScan, SteamRootError> {
        let root = self.resolve_root()?;
        let mut issues = Vec::new();
        let mut libraries = vec![root.clone()];
        let library_file = root.join("steamapps").join("libraryfolders.vdf");

        match read_bounded(&library_file, LIBRARY_FOLDERS_LIMIT) {
            Ok(contents) => match parse_library_roots(&contents) {
                Ok(discovered) => {
                    for candidate in discovered {
                        if safe_absolute_path(&candidate) {
                            libraries.push(candidate);
                        } else {
                            issues.push(LocalSteamIssue::new(
                                LocalSteamIssueKind::UnsafeLibraryPath,
                                Some(candidate),
                            ));
                        }
                    }
                }
                Err(()) => issues.push(LocalSteamIssue::new(
                    LocalSteamIssueKind::MalformedLibraryFolders,
                    Some(library_file),
                )),
            },
            Err(_) => issues.push(LocalSteamIssue::new(
                LocalSteamIssueKind::LibraryFoldersUnavailable,
                Some(library_file),
            )),
        }

        libraries.sort_by_key(|path| normalized_path_key(path));
        libraries.dedup_by(|left, right| normalized_path_key(left) == normalized_path_key(right));

        let mut seen_apps = HashSet::new();
        let mut discovered_games = 0_u64;
        for library in libraries {
            if !scan_library(
                &library,
                &mut seen_apps,
                &mut issues,
                &mut discovered_games,
                on_game,
            ) {
                break;
            }
        }

        Ok(LocalSteamScan {
            root,
            discovered_games,
            complete: issues.is_empty(),
            issues,
        })
    }

    /// Whether each copy is still installed. Steam's own manifest decides (it is removed when a game is
    /// uninstalled, while the game's folder can stay behind with mods or saves in it); a copy's location is
    /// its Steam library.
    pub fn presence(&self, copies: &[InstalledCopy]) -> Vec<Presence> {
        // The libraries Steam lists now, read once and only when something is missing from its place.
        let mut libraries: Option<Vec<PathBuf>> = None;
        copies
            .iter()
            .map(|copy| {
                let Ok(app_id) = copy.source_game_id.parse::<u32>() else {
                    return Presence::Unknown;
                };
                let here =
                    (!copy.location_key.is_empty()).then(|| PathBuf::from(&copy.location_key));
                let state = match &here {
                    Some(library) => manifest_presence(library, app_id),
                    None => Presence::Unknown,
                };
                if here.is_some() && state != Presence::Gone {
                    return state;
                }
                let elsewhere = libraries
                    .get_or_insert_with(|| self.libraries())
                    .iter()
                    .filter(|library| {
                        here.as_deref().is_none_or(|here| {
                            normalized_path_key(here) != normalized_path_key(library)
                        })
                    })
                    .any(|library| manifest_presence(library, app_id) == Presence::Present);
                if elsewhere {
                    Presence::FoundElsewhere
                } else {
                    state
                }
            })
            .collect()
    }

    /// Steam's root and the other library folders it lists.
    fn libraries(&self) -> Vec<PathBuf> {
        let Ok(root) = self.resolve_root() else {
            return Vec::new();
        };
        let mut libraries = vec![root.clone()];
        if let Ok(listed) = read_bounded(
            &root.join("steamapps").join("libraryfolders.vdf"),
            LIBRARY_FOLDERS_LIMIT,
        )
        .map_err(|_| ())
        .and_then(|contents| parse_library_roots(&contents))
        {
            libraries.extend(listed.into_iter().filter(|path| safe_absolute_path(path)));
        }
        libraries
    }

    /// What Steam's own files say about play: minutes played and the last play of each game, from the
    /// most recent account's `localconfig.vdf`. Nothing is asked of Steam and nothing is written; a
    /// missing, unreadable or odd file is simply no figures.
    pub fn local_play(&self) -> HashMap<u32, LocalPlay> {
        let Ok(root) = self.resolve_root() else {
            return HashMap::new();
        };
        let Ok(users) = read_bounded(
            &root.join("config").join("loginusers.vdf"),
            LOGIN_USERS_LIMIT,
        ) else {
            return HashMap::new();
        };
        let Some(account) = most_recent_account(&users) else {
            return HashMap::new();
        };
        let path = root
            .join("userdata")
            .join(account.to_string())
            .join("config")
            .join("localconfig.vdf");
        read_bounded(&path, LOCAL_CONFIG_LIMIT)
            .map(|text| parse_local_play(&text))
            .unwrap_or_default()
    }

    /// Steam's own achievement files for a game, read only: the schema (what the achievements are) and
    /// the most recent account's stats (which are unlocked). Either may be missing: Steam writes them
    /// when it has looked at the game.
    pub fn achievement_files(&self, app_id: u32) -> Result<AchievementFiles, SteamRootError> {
        self.achievement_files_for(app_id, None)
    }

    /// The same for a given account number (none: the most recent login).
    pub fn achievement_files_for(
        &self,
        app_id: u32,
        account: Option<u64>,
    ) -> Result<AchievementFiles, SteamRootError> {
        let root = self.resolve_root()?;
        let stats = root.join("appcache").join("stats");
        let schema = read_bytes_bounded(
            &stats.join(format!("UserGameStatsSchema_{app_id}.bin")),
            ACHIEVEMENT_FILE_LIMIT,
        );
        let account = account.or_else(|| {
            read_bounded(
                &root.join("config").join("loginusers.vdf"),
                LOGIN_USERS_LIMIT,
            )
            .ok()
            .and_then(|users| most_recent_account(&users))
        });
        let user = account.and_then(|account| {
            read_bytes_bounded(
                &stats.join(format!("UserGameStats_{account}_{app_id}.bin")),
                ACHIEVEMENT_FILE_LIMIT,
            )
        });
        Ok(AchievementFiles { schema, user })
    }

    pub fn resolve_root(&self) -> Result<PathBuf, SteamRootError> {
        if let Some(root) = &self.configured_root {
            if !safe_absolute_path(root) {
                return Err(SteamRootError::UnsafeConfiguredRoot);
            }
            return Ok(root.clone());
        }
        registry_steam_root()?.ok_or(SteamRootError::NotFound)
    }
}

impl Default for LocalSteamScanner {
    fn default() -> Self {
        Self::new(None)
    }
}

/// The bytes of a game's two achievement files in Steam's `appcache\stats` folder.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AchievementFiles {
    pub schema: Option<Vec<u8>>,
    pub user: Option<Vec<u8>>,
}

fn read_bytes_bounded(path: &Path, maximum: u64) -> Option<Vec<u8>> {
    let file = fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > maximum {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(maximum + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= maximum).then_some(bytes)
}

/// A game's play as Steam's own files record it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LocalPlay {
    pub minutes: u64,
    /// Seconds since 1970 of the last play, when Steam recorded one.
    pub last_played: Option<u64>,
}

/// One Steam account that has signed in on this PC: its account number, the name it shows to friends,
/// and whether it is the most recent login. The login name is never read.
#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamLoginAccount {
    pub account_id: u64,
    pub name: String,
    pub most_recent: bool,
}

impl LocalSteamScanner {
    /// The accounts in `config\loginusers.vdf`, most recent first. Nothing when Steam is not found.
    pub fn login_accounts(&self) -> Vec<SteamLoginAccount> {
        let Ok(root) = self.resolve_root() else {
            return Vec::new();
        };
        read_bounded(
            &root.join("config").join("loginusers.vdf"),
            LOGIN_USERS_LIMIT,
        )
        .map(|text| login_accounts(&text))
        .unwrap_or_default()
    }
}

/// Every account of a `loginusers.vdf`, most recent first (see `most_recent_account`).
pub fn login_accounts(login_users: &str) -> Vec<SteamLoginAccount> {
    let recent = most_recent_account(login_users);
    let Ok(tree) = vdf::parse(login_users) else {
        return Vec::new();
    };
    let Some(Value::Object(users)) = vdf::field(&tree, "users") else {
        return Vec::new();
    };
    let mut accounts: Vec<(u64, SteamLoginAccount)> = Vec::new();
    for (id, value) in users {
        let Value::Object(user) = value else { continue };
        let Some(account) = id
            .parse::<u64>()
            .ok()
            .and_then(|id64| id64.checked_sub(STEAM_ID64_BASE))
            .filter(|account| *account > 0 && *account <= u64::from(u32::MAX))
        else {
            continue;
        };
        let name = match vdf::field(user, "PersonaName") {
            Some(Value::String(text)) if !text.trim().is_empty() => {
                text.trim().chars().take(64).collect()
            }
            _ => format!("Steam account {account}"),
        };
        let stamp = match vdf::field(user, "Timestamp") {
            Some(Value::String(text)) => text.trim().parse::<u64>().unwrap_or(0),
            _ => 0,
        };
        accounts.push((
            stamp,
            SteamLoginAccount {
                account_id: account,
                name,
                most_recent: Some(account) == recent,
            },
        ));
    }
    accounts.sort_by(|a, b| {
        b.1.most_recent
            .cmp(&a.1.most_recent)
            .then(b.0.cmp(&a.0))
            .then(a.1.account_id.cmp(&b.1.account_id))
    });
    accounts.into_iter().map(|(_, account)| account).collect()
}

/// The account number of the most recent Steam login (`MostRecent` 1, else the latest `Timestamp`).
pub fn most_recent_account(login_users: &str) -> Option<u64> {
    let tree = vdf::parse(login_users).ok()?;
    let Value::Object(users) = vdf::field(&tree, "users")? else {
        return None;
    };
    let mut best: Option<(bool, u64, u64)> = None;
    for (id, value) in users {
        let Value::Object(user) = value else { continue };
        let Some(account) = id
            .parse::<u64>()
            .ok()
            .and_then(|id64| id64.checked_sub(STEAM_ID64_BASE))
            .filter(|account| *account > 0)
        else {
            continue;
        };
        let number = |name: &str| match vdf::field(user, name) {
            Some(Value::String(text)) => text.trim().parse::<u64>().ok(),
            _ => None,
        };
        let key = (
            number("MostRecent") == Some(1),
            number("Timestamp").unwrap_or(0),
            account,
        );
        if best.is_none_or(|b| key > b) {
            best = Some(key);
        }
    }
    best.map(|(_, _, account)| account)
}

/// `Software/Valve/Steam/apps/<appid>/{Playtime, LastPlayed}` of a `localconfig.vdf`. Playtime is minutes,
/// LastPlayed seconds since 1970; an app with neither is left out, and an absurd figure is no figure.
pub fn parse_local_play(local_config: &str) -> HashMap<u32, LocalPlay> {
    let mut out = HashMap::new();
    let Ok(tree) = vdf::parse(local_config) else {
        return out;
    };
    let Some(Value::Object(store)) = vdf::field(&tree, "UserLocalConfigStore") else {
        return out;
    };
    let mut node = store;
    for name in ["Software", "Valve", "Steam", "apps"] {
        match vdf::field(node, name) {
            Some(Value::Object(next)) => node = next,
            _ => return out,
        }
    }
    let max_minutes = (crate::persistence::playtime::MAX_PLAYTIME_MS / 60_000) as u64;
    for (id, value) in node {
        let (Ok(app_id), Value::Object(app)) = (id.parse::<u32>(), value) else {
            continue;
        };
        let number = |name: &str| match vdf::field(app, name) {
            Some(Value::String(text)) => text.trim().parse::<u64>().ok(),
            _ => None,
        };
        let minutes = number("Playtime").filter(|m| *m <= max_minutes);
        let last_played = number("LastPlayed").filter(|at| *at > 0 && *at < 32_503_680_000);
        if minutes.is_none() && last_played.is_none() {
            continue;
        }
        out.insert(
            app_id,
            LocalPlay {
                minutes: minutes.unwrap_or(0),
                last_played,
            },
        );
    }
    out
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalSteamGame {
    pub app_id: u32,
    pub title: String,
    pub library_root: PathBuf,
    pub install_dir: String,
    pub install_path: PathBuf,
    pub manifest_path: PathBuf,
    pub state: LocalInstallState,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LocalInstallState {
    Installed,
    Partial,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalSteamScan {
    pub root: PathBuf,
    pub discovered_games: u64,
    pub complete: bool,
    pub issues: Vec<LocalSteamIssue>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalSteamIssue {
    pub kind: LocalSteamIssueKind,
    pub path: Option<PathBuf>,
}

impl LocalSteamIssue {
    fn new(kind: LocalSteamIssueKind, path: Option<PathBuf>) -> Self {
        Self { kind, path }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LocalSteamIssueKind {
    LibraryFoldersUnavailable,
    MalformedLibraryFolders,
    UnsafeLibraryPath,
    LibraryUnavailable,
    ManifestTooLarge,
    ManifestUnreadable,
    ManifestMalformed,
    ManifestMissingFields,
    UnsafeInstallDirectory,
    DuplicateAppId,
}

#[derive(Debug, Error)]
pub enum SteamRootError {
    #[error("Steam installation root was not found")]
    NotFound,
    #[error("the configured Steam root must be an absolute path without traversal components")]
    UnsafeConfiguredRoot,
    #[error("Windows could not read the Steam installation registry entry (system code {0})")]
    Registry(u32),
}

fn scan_library(
    library: &Path,
    seen_apps: &mut HashSet<u32>,
    issues: &mut Vec<LocalSteamIssue>,
    discovered_games: &mut u64,
    on_game: &mut dyn FnMut(LocalSteamGame) -> bool,
) -> bool {
    let steamapps = library.join("steamapps");
    let entries = match fs::read_dir(&steamapps) {
        Ok(entries) => entries,
        Err(_) => {
            issues.push(LocalSteamIssue::new(
                LocalSteamIssueKind::LibraryUnavailable,
                Some(library.to_path_buf()),
            ));
            return true;
        }
    };

    let mut manifests = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) if manifest_app_id(&entry.path()).is_some() => manifests.push(entry.path()),
            Ok(_) => {}
            Err(_) => issues.push(LocalSteamIssue::new(
                LocalSteamIssueKind::ManifestUnreadable,
                Some(steamapps.clone()),
            )),
        }
    }
    manifests.sort_by_key(|path| normalized_path_key(path));

    for manifest in manifests {
        let expected_app_id = manifest_app_id(&manifest).expect("filtered manifest name");
        match parse_manifest(library, &manifest, expected_app_id) {
            Ok(game) => {
                if seen_apps.insert(game.app_id) {
                    *discovered_games += 1;
                    if !on_game(game) {
                        return false;
                    }
                } else {
                    issues.push(LocalSteamIssue::new(
                        LocalSteamIssueKind::DuplicateAppId,
                        Some(manifest),
                    ));
                }
            }
            Err(kind) => issues.push(LocalSteamIssue::new(kind, Some(manifest))),
        }
    }
    true
}

fn manifest_presence(library: &Path, app_id: u32) -> Presence {
    if !safe_absolute_path(library) {
        return Presence::Unknown;
    }
    let manifest = library
        .join("steamapps")
        .join(format!("appmanifest_{app_id}.acf"));
    match fs::metadata(&manifest) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Presence::Gone,
        Err(_) => return Presence::Unknown,
    }
    match parse_manifest(library, &manifest, app_id) {
        Ok(game) if game.state == LocalInstallState::Installed => Presence::Present,
        // Steam still lists it, but the files were deleted by hand.
        Ok(game)
            if fs::metadata(&game.install_path)
                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                && fully_installed(&manifest) =>
        {
            Presence::Gone
        }
        // Downloading, updating or being removed.
        _ => Presence::Unknown,
    }
}

/// Steam's own "fully installed" mark, whatever is left on disk.
fn fully_installed(manifest: &Path) -> bool {
    read_bounded(manifest, APP_MANIFEST_LIMIT)
        .ok()
        .and_then(|contents| vdf::parse(&contents).ok())
        .and_then(|parsed| match vdf::field(&parsed, "AppState") {
            Some(Value::Object(state)) => {
                string_field(state, "StateFlags").and_then(|flags| flags.parse::<u64>().ok())
            }
            _ => None,
        })
        .is_some_and(|flags| flags & 4 != 0)
}

fn parse_manifest(
    library: &Path,
    manifest: &Path,
    expected_app_id: u32,
) -> Result<LocalSteamGame, LocalSteamIssueKind> {
    let contents = read_bounded(manifest, APP_MANIFEST_LIMIT).map_err(|error| match error {
        BoundedReadError::TooLarge => LocalSteamIssueKind::ManifestTooLarge,
        BoundedReadError::Io => LocalSteamIssueKind::ManifestUnreadable,
    })?;
    let parsed = vdf::parse(&contents).map_err(|_| LocalSteamIssueKind::ManifestMalformed)?;
    let Value::Object(app_state) =
        vdf::field(&parsed, "AppState").ok_or(LocalSteamIssueKind::ManifestMissingFields)?
    else {
        return Err(LocalSteamIssueKind::ManifestMalformed);
    };
    let app_id = string_field(app_state, "appid")
        .and_then(|value| value.parse::<u32>().ok())
        .filter(|value| *value == expected_app_id)
        .ok_or(LocalSteamIssueKind::ManifestMissingFields)?;
    let title = string_field(app_state, "name")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(LocalSteamIssueKind::ManifestMissingFields)?
        .to_owned();
    let install_dir = string_field(app_state, "installdir")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(LocalSteamIssueKind::ManifestMissingFields)?;
    if !safe_install_directory(install_dir) {
        return Err(LocalSteamIssueKind::UnsafeInstallDirectory);
    }

    let install_path = library.join("steamapps").join("common").join(install_dir);
    let state_flags =
        string_field(app_state, "StateFlags").and_then(|value| value.parse::<u64>().ok());
    let state = match state_flags {
        Some(flags) if flags & 4 != 0 && install_path.is_dir() => LocalInstallState::Installed,
        Some(_) => LocalInstallState::Partial,
        None => LocalInstallState::Unknown,
    };

    Ok(LocalSteamGame {
        app_id,
        title,
        library_root: library.to_path_buf(),
        install_dir: install_dir.to_owned(),
        install_path,
        manifest_path: manifest.to_path_buf(),
        state,
    })
}

fn parse_library_roots(input: &str) -> Result<Vec<PathBuf>, ()> {
    let parsed = vdf::parse(input).map_err(|_| ())?;
    let Value::Object(folders) = vdf::field(&parsed, "libraryfolders").ok_or(())? else {
        return Err(());
    };
    let mut roots = Vec::new();
    for (key, value) in folders {
        if key.parse::<u32>().is_err() {
            continue;
        }
        let path = match value {
            Value::String(path) => Some(path.as_str()),
            Value::Object(details) => string_field(details, "path"),
        };
        if let Some(path) = path {
            roots.push(PathBuf::from(path));
        }
    }
    Ok(roots)
}

fn string_field<'a>(object: &'a [(String, Value)], name: &str) -> Option<&'a str> {
    match vdf::field(object, name)? {
        Value::String(value) => Some(value),
        Value::Object(_) => None,
    }
}

fn manifest_app_id(path: &Path) -> Option<u32> {
    let file_name = path.file_name()?.to_str()?;
    let suffix = file_name
        .strip_prefix("appmanifest_")?
        .strip_suffix(".acf")?;
    suffix.parse().ok()
}

fn safe_absolute_path(path: &Path) -> bool {
    path.is_absolute()
        && !path
            .components()
            .any(|component| matches!(component, Component::ParentDir | Component::CurDir))
}

fn safe_install_directory(value: &str) -> bool {
    let path = Path::new(value);
    !path.is_absolute()
        && path.components().count() == 1
        && matches!(path.components().next(), Some(Component::Normal(_)))
}

fn normalized_path_key(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").to_lowercase()
}

enum BoundedReadError {
    TooLarge,
    Io,
}

fn read_bounded(path: &Path, maximum: u64) -> Result<String, BoundedReadError> {
    let file = fs::File::open(path).map_err(|_| BoundedReadError::Io)?;
    let length = file.metadata().map_err(|_| BoundedReadError::Io)?.len();
    if length > maximum {
        return Err(BoundedReadError::TooLarge);
    }
    let mut output = String::with_capacity(usize::try_from(length).unwrap_or(0));
    file.take(maximum + 1)
        .read_to_string(&mut output)
        .map_err(|_| BoundedReadError::Io)?;
    if output.len() as u64 > maximum {
        return Err(BoundedReadError::TooLarge);
    }
    Ok(output)
}

#[cfg(windows)]
fn registry_steam_root() -> Result<Option<PathBuf>, SteamRootError> {
    use std::{ffi::OsStr, ptr};

    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ},
    };

    let subkey = wide(OsStr::new("Software\\Valve\\Steam"));
    for name in ["InstallPath", "SteamPath"] {
        let value_name = wide(OsStr::new(name));
        let mut bytes = 0_u32;
        // SAFETY: input strings are nul-terminated, output pointers are either null for sizing or
        // valid for the supplied byte count.
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                value_name.as_ptr(),
                RRF_RT_REG_SZ,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut bytes,
            )
        };
        if result == ERROR_FILE_NOT_FOUND {
            continue;
        }
        if result != ERROR_SUCCESS {
            return Err(SteamRootError::Registry(result));
        }
        let mut buffer = vec![0_u16; (bytes as usize).div_ceil(2)];
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                value_name.as_ptr(),
                RRF_RT_REG_SZ,
                ptr::null_mut(),
                buffer.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if result != ERROR_SUCCESS {
            return Err(SteamRootError::Registry(result));
        }
        let length = buffer
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(buffer.len());
        let path =
            String::from_utf16(&buffer[..length]).map_err(|_| SteamRootError::Registry(13))?;
        if !path.trim().is_empty() {
            return Ok(Some(PathBuf::from(path)));
        }
    }
    Ok(None)
}

#[cfg(windows)]
fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value.encode_wide().chain(Some(0)).collect()
}

#[cfg(not(windows))]
fn registry_steam_root() -> Result<Option<PathBuf>, SteamRootError> {
    Ok(None)
}

/// Steam's own installed size for a game (game details, OB2): `SizeOnDisk` from its app
/// manifest. None when the manifest cannot be read or has no size.
pub fn manifest_size_on_disk(manifest: &Path) -> Option<u64> {
    let contents = read_bounded(manifest, APP_MANIFEST_LIMIT).ok()?;
    let parsed = vdf::parse(&contents).ok()?;
    let Value::Object(state) = vdf::field(&parsed, "AppState")? else {
        return None;
    };
    string_field(state, "SizeOnDisk")?
        .parse::<u64>()
        .ok()
        .filter(|bytes| *bytes > 0)
}

#[cfg(test)]
mod size_on_disk_tests {
    use super::manifest_size_on_disk;

    #[test]
    fn reads_size_on_disk_from_a_synthetic_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("appmanifest_10.acf");
        std::fs::write(
            &manifest,
            "\"AppState\"\n{\n\t\"appid\"\t\t\"10\"\n\t\"SizeOnDisk\"\t\t\"51539607552\"\n}\n",
        )
        .unwrap();
        assert_eq!(manifest_size_on_disk(&manifest), Some(51_539_607_552));
        std::fs::write(&manifest, "\"AppState\"\n{\n\t\"appid\"\t\t\"10\"\n}\n").unwrap();
        assert_eq!(manifest_size_on_disk(&manifest), None);
        assert_eq!(manifest_size_on_disk(&dir.path().join("missing.acf")), None);
    }
}

#[cfg(test)]
mod local_play_tests {
    use super::{most_recent_account, parse_local_play, LocalPlay, LocalSteamScanner};

    const LOGIN_USERS: &str = r#""users"
{
	"76561198000000005"
	{
		"AccountName"		"older"
		"MostRecent"		"0"
		"Timestamp"		"1700000000"
	}
	"76561198000000009"
	{
		"AccountName"		"current"
		"MostRecent"		"1"
		"Timestamp"		"1600000000"
	}
	"not-an-id"
	{
		"MostRecent"		"1"
	}
}
"#;

    const LOCAL_CONFIG: &str = r#""UserLocalConfigStore"
{
	"Software"
	{
		"Valve"
		{
			"Steam"
			{
				"apps"
				{
					"440"
					{
						"LastPlayed"		"1700000000"
						"Playtime"		"250"
						"Playtime2wks"		"10"
					}
					"570"
					{
						"Playtime"		"0"
					}
					"730"
					{
						"LastPlayed"		"1650000000"
					}
					"999"
					{
						"cloud"		"x"
					}
					"abc"
					{
						"Playtime"		"5"
					}
					"12"
					{
						"Playtime"		"99999999999999"
						"LastPlayed"		"0"
					}
				}
			}
		}
	}
}
"#;

    #[test]
    fn the_most_recent_login_names_the_account_folder() {
        // 76561198000000009 - 76561197960265728 = 39734281
        assert_eq!(most_recent_account(LOGIN_USERS), Some(39_734_281));
        let no_flag = LOGIN_USERS.replace("\"MostRecent\"\t\t\"1\"", "\"MostRecent\"\t\t\"0\"");
        // Without a MostRecent flag the latest Timestamp wins: 76561198000000005 - base = 39734277.
        assert_eq!(most_recent_account(&no_flag), Some(39_734_277));
        assert_eq!(most_recent_account("not vdf"), None);
        assert_eq!(most_recent_account("\"users\" { }"), None);
    }

    #[test]
    fn play_time_and_last_played_come_from_localconfig_and_odd_values_are_dropped() {
        let play = parse_local_play(LOCAL_CONFIG);
        assert_eq!(
            play[&440],
            LocalPlay {
                minutes: 250,
                last_played: Some(1_700_000_000)
            }
        );
        // Zero minutes with no last play is nothing; a last play alone is kept.
        assert!(play.contains_key(&570));
        assert_eq!(play[&570].minutes, 0);
        assert_eq!(play[&730].last_played, Some(1_650_000_000));
        assert_eq!(play[&730].minutes, 0);
        // No figures, a non-number id, or an absurd total (and a zero time) are left out.
        assert!(!play.contains_key(&999));
        assert!(!play.contains_key(&12));
        assert_eq!(play.len(), 3);
        assert!(parse_local_play("garbage").is_empty());
        assert!(parse_local_play("\"UserLocalConfigStore\" { }").is_empty());
    }

    #[test]
    fn the_scanner_reads_the_most_recent_account_from_the_steam_folder_and_nothing_else() {
        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join("loginusers.vdf"), LOGIN_USERS).unwrap();
        // The other account's folder holds figures that must not be read.
        for (account, minutes) in [("39734281", "250"), ("39734277", "9999")] {
            let dir = root.path().join("userdata").join(account).join("config");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("localconfig.vdf"),
                LOCAL_CONFIG.replace("\"250\"", &format!("\"{minutes}\"")),
            )
            .unwrap();
        }
        let scanner = LocalSteamScanner::new(Some(root.path().to_path_buf()));
        let play = scanner.local_play();
        assert_eq!(play[&440].minutes, 250);
        // No Steam folder, or no files: no figures, no failure.
        let nothing = tempfile::tempdir().unwrap();
        assert!(LocalSteamScanner::new(Some(nothing.path().to_path_buf()))
            .local_play()
            .is_empty());
    }

    /// The layout of a current Steam install, as found on a real PC: no `MostRecent` flag at all (the
    /// latest `Timestamp` names the account), app entries that also hold nested `cloud` and `BadgeData`
    /// blocks, `Playtime2wks`, `PlaytimeDisconnected`, `<id>_eula_<n>` keys and sections of other kinds.
    const REAL_LAYOUT_LOGIN: &str = "\"users\"\n{\n\t\"76561198000000001\"\n\t{\n\t\t\"AccountName\"\t\t\"a\"\n\t\t\"RememberPassword\"\t\t\"1\"\n\t\t\"WantsOfflineMode\"\t\t\"0\"\n\t\t\"Timestamp\"\t\t\"1700000000\"\n\t}\n\t\"76561198000000002\"\n\t{\n\t\t\"AccountName\"\t\t\"b\"\n\t\t\"Timestamp\"\t\t\"1790000000\"\n\t}\n}\n";
    const REAL_LAYOUT_CONFIG: &str = "\"UserLocalConfigStore\"\n{\n\t\"Broadcast\"\n\t{\n\t\t\"Permissions\"\t\t\"3\"\n\t}\n\t\"friends\"\n\t{\n\t\t\"PersonaName\"\t\t\"Name with \\\"quotes\\\"\"\n\t}\n\t\"Software\"\n\t{\n\t\t\"Valve\"\n\t\t{\n\t\t\t\"Steam\"\n\t\t\t{\n\t\t\t\t\"LastPlayedTimesSyncTime\"\t\t\"1790000000\"\n\t\t\t\t\"apps\"\n\t\t\t\t{\n\t\t\t\t\t\"1245620\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"LastPlayed\"\t\t\"1780000000\"\n\t\t\t\t\t\t\"cloud\"\n\t\t\t\t\t\t{\n\t\t\t\t\t\t\t\"last_sync_state\"\t\t\"synchronized\"\n\t\t\t\t\t\t}\n\t\t\t\t\t\t\"Playtime\"\t\t\"3600\"\n\t\t\t\t\t\t\"Playtime2wks\"\t\t\"120\"\n\t\t\t\t\t\t\"BadgeData\"\t\t\"AAAA\"\n\t\t\t\t\t\t\"autocloud\"\n\t\t\t\t\t\t{\n\t\t\t\t\t\t\t\"lastexit\"\t\t\"1780000000\"\n\t\t\t\t\t\t}\n\t\t\t\t\t}\n\t\t\t\t\t\"480\"\n\t\t\t\t\t{\n\t\t\t\t\t\t\"480_eula_0\"\t\t\"1\"\n\t\t\t\t\t\t\"LastPlayed\"\t\t\"1600000000\"\n\t\t\t\t\t\t\"PlaytimeDisconnected\"\t\t\"15\"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n\t\"WebStorage\"\n\t{\n\t\t\"UIDisplayPrefs_1\"\t\t\"x\"\n\t}\n}\n";

    #[test]
    fn a_current_steam_install_with_no_most_recent_flag_still_gives_hours() {
        // 76561198000000002 - 76561197960265728 = 39734274: the latest Timestamp, with no flag set.
        assert_eq!(most_recent_account(REAL_LAYOUT_LOGIN), Some(39_734_274));
        let play = parse_local_play(REAL_LAYOUT_CONFIG);
        assert_eq!(
            play[&1_245_620],
            LocalPlay {
                minutes: 3600,
                last_played: Some(1_780_000_000)
            }
        );
        // A game with only a last play (its time lives in the disconnected figure) is kept without minutes.
        assert_eq!(play[&480].minutes, 0);
        assert_eq!(play[&480].last_played, Some(1_600_000_000));
        assert_eq!(play.len(), 2);

        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join("loginusers.vdf"), REAL_LAYOUT_LOGIN).unwrap();
        let dir = root.path().join("userdata").join("39734274").join("config");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("localconfig.vdf"), REAL_LAYOUT_CONFIG).unwrap();
        let scanner = LocalSteamScanner::new(Some(root.path().to_path_buf()));
        assert_eq!(scanner.local_play()[&1_245_620].minutes, 3600);
    }
}
