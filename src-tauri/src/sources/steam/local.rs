use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

use thiserror::Error;

use super::vdf::{self, Value};

const LIBRARY_FOLDERS_LIMIT: u64 = 4 * 1024 * 1024;
const APP_MANIFEST_LIMIT: u64 = 2 * 1024 * 1024;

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
