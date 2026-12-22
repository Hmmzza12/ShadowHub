//! Where local achievement files are on this PC. Folders are only listed and files only read; nothing here
//! writes, moves or deletes anything. Labels shown to the person are generic ("Steam emulator saves",
//! "Local achievement files"): no group or tool names.
use std::path::{Path, PathBuf};

use super::formats::Format;

/// The Windows folders achievement files are kept under.
#[derive(Clone, Debug)]
pub struct Roots {
    pub app_data: PathBuf,
    pub local_app_data: PathBuf,
    pub documents: PathBuf,
    pub public_documents: PathBuf,
    pub program_data: PathBuf,
}

/// While developing, all of these folders can be pointed at one test folder
/// (`SHADOW_HUB_ACHIEVEMENT_FILES_ROOT`), so synthetic files are read instead of the PC's own.
pub const TEST_ROOT_VARIABLE: &str = "SHADOW_HUB_ACHIEVEMENT_FILES_ROOT";

/// The test folder while developing, when one is set; never in a release build.
fn test_root() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var_os(TEST_ROOT_VARIABLE)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

impl Roots {
    pub fn this_pc() -> Option<Self> {
        if let Some(root) = test_root() {
            return Some(Self::under(&root));
        }
        let env = |name: &str| std::env::var_os(name).map(PathBuf::from);
        let app_data = env("APPDATA")?;
        let profile = env("USERPROFILE")?;
        Some(Self {
            local_app_data: env("LOCALAPPDATA")
                .unwrap_or_else(|| profile.join("AppData").join("Local")),
            documents: documents_folder().unwrap_or_else(|| profile.join("Documents")),
            public_documents: env("PUBLIC")
                .map(|p| p.join("Documents"))
                .unwrap_or_else(|| PathBuf::from(r"C:\Users\Public\Documents")),
            program_data: env("ProgramData").unwrap_or_else(|| PathBuf::from(r"C:\ProgramData")),
            app_data,
        })
    }

    /// The same layout under one folder (tests and synthetic data).
    pub fn under(root: &Path) -> Self {
        Self {
            app_data: root.join("AppData").join("Roaming"),
            local_app_data: root.join("AppData").join("Local"),
            documents: root.join("Documents"),
            public_documents: root.join("Public").join("Documents"),
            program_data: root.join("ProgramData"),
        }
    }
}

/// The person's Documents folder, where Windows says it is (it can be moved).
#[cfg(windows)]
fn documents_folder() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{FOLDERID_Documents, SHGetKnownFolderPath};
    let mut raw: windows_sys::core::PWSTR = std::ptr::null_mut();
    // SAFETY: SHGetKnownFolderPath fills `raw` with a buffer this code frees once, below.
    let result =
        unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, 0, std::ptr::null_mut(), &mut raw) };
    if result != 0 || raw.is_null() {
        if !raw.is_null() {
            // SAFETY: freed once, as the API asks even on failure.
            unsafe { CoTaskMemFree(raw as *const _) };
        }
        return None;
    }
    // SAFETY: `raw` is a NUL-terminated wide string owned by the shell until freed.
    let path = unsafe {
        let len = (0..).take_while(|&i| *raw.add(i) != 0).count();
        std::ffi::OsString::from_wide(std::slice::from_raw_parts(raw, len))
    };
    // SAFETY: freed once.
    unsafe { CoTaskMemFree(raw as *const _) };
    Some(PathBuf::from(path))
}

#[cfg(not(windows))]
fn documents_folder() -> Option<PathBuf> {
    None
}

/// What kind of folder a file was found in, for Settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    EmulatorSaves,
    LocalFiles,
    GameFolder,
    Added,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Kind::EmulatorSaves => "Steam emulator saves",
            Kind::LocalFiles => "Local achievement files",
            Kind::GameFolder => "Game folder",
            Kind::Added => "Added by you",
        }
    }
}

/// A folder holding one folder per Steam app number, and where a game's file is under its app folder
/// (`*` is any one folder name, `{id}` the app number again).
struct Shared {
    kind: Kind,
    base: fn(&Roots) -> PathBuf,
    files: &'static [(&'static str, Format)],
}

const SHARED: &[Shared] = &[
    Shared {
        kind: Kind::EmulatorSaves,
        base: |r| r.app_data.join("Goldberg SteamEmu Saves"),
        files: &[("achievements.json", Format::Json)],
    },
    Shared {
        kind: Kind::EmulatorSaves,
        base: |r| r.app_data.join("GSE Saves"),
        files: &[("achievements.json", Format::Json)],
    },
    Shared {
        kind: Kind::EmulatorSaves,
        base: |r| r.public_documents.join("EMPRESS"),
        files: &[("remote/{id}/achievements.json", Format::Json)],
    },
    Shared {
        kind: Kind::EmulatorSaves,
        base: |r| r.app_data.join("EMPRESS"),
        files: &[("remote/{id}/achievements.json", Format::Json)],
    },
    Shared {
        kind: Kind::EmulatorSaves,
        base: |r| r.app_data.join("EMPRESS").join("remote"),
        files: &[("achievements.json", Format::Json)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.public_documents.join("Steam").join("CODEX"),
        files: &[("achievements.ini", Format::Ini)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.app_data.join("Steam").join("CODEX"),
        files: &[("achievements.ini", Format::Ini)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.public_documents.join("Steam").join("RUNE"),
        files: &[("achievements.ini", Format::Ini)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.public_documents.join("OnlineFix"),
        files: &[
            ("Stats/Achievements.ini", Format::Ini),
            ("Achievements.ini", Format::Ini),
        ],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.program_data.join("RLD!"),
        files: &[("achievements.ini", Format::Ini)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.app_data.join("CreamAPI"),
        files: &[("stats/CreamAPI.Achievements.cfg", Format::Ini)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.local_app_data.join("SKIDROW"),
        files: &[
            ("SteamEmu/UserStats/achiev.ini", Format::Ini),
            ("achiev.ini", Format::Ini),
        ],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.documents.join("SKIDROW"),
        files: &[
            ("SteamEmu/UserStats/achiev.ini", Format::Ini),
            ("achiev.ini", Format::Ini),
        ],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.documents.join("Player"),
        files: &[("SteamEmu/UserStats/achiev.ini", Format::Ini)],
    },
    Shared {
        kind: Kind::LocalFiles,
        base: |r| r.documents.join("VALVE"),
        files: &[("*/Stats/Achievements.Bin", Format::Ini)],
    },
];

/// ProgramData\Steam\<any>\<app>\stats\achievements.ini: one more folder level than the others.
fn program_data_steam(roots: &Roots) -> PathBuf {
    roots.program_data.join("Steam")
}

/// File names an added folder may hold under each app folder, a few levels down.
const ADDED_FILES: &[(&str, Format)] = &[
    ("achievements.json", Format::Json),
    ("achievements.ini", Format::Ini),
    ("achiev.ini", Format::Ini),
    ("user_stats.ini", Format::Ini),
    ("CreamAPI.Achievements.cfg", Format::Ini),
    ("Achievements.Bin", Format::Ini),
];

/// One file found for a game.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub kind: Kind,
    pub path: PathBuf,
    pub format: Format,
}

/// A folder that exists, for Settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnownFolder {
    pub kind: Kind,
    pub path: PathBuf,
    /// How many app folders it holds.
    pub apps: usize,
    /// False for a folder the person added that can't be reached now (an unplugged drive).
    pub available: bool,
}

/// Whether a folder is there, really gone, or somewhere that can't be looked at now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    Here,
    /// Not there, while the folder it was in is: it was removed.
    Gone,
    /// Its drive or the folder it was in is missing, or Windows refused: nothing is known.
    Away,
}

pub fn reach(dir: &Path) -> Reach {
    match std::fs::metadata(dir) {
        Ok(meta) if meta.is_dir() => Reach::Here,
        Ok(_) => Reach::Gone,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if dir.parent().is_some_and(Path::is_dir) {
                Reach::Gone
            } else {
                Reach::Away
            }
        }
        Err(_) => Reach::Away,
    }
}

/// Whether a folder is there but can't be listed.
fn refused(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_err_and(|error| error.kind() != std::io::ErrorKind::NotFound)
}

/// Whether any place a game's file could be in can't be looked at now. Only when this is false does "no file
/// was found" mean the file is gone. `installs` are the game's install folders the library knows; `None` is
/// one whose place is not known any more.
pub fn any_away(
    roots: &Roots,
    added: &[PathBuf],
    installs: &[Option<PathBuf>],
    app_id: Option<u32>,
) -> bool {
    let app = app_id.map(|id| id.to_string());
    let in_app = |dir: &Path| app.as_ref().is_some_and(|id| refused(&dir.join(id)));
    [
        &roots.app_data,
        &roots.local_app_data,
        &roots.documents,
        &roots.public_documents,
        &roots.program_data,
    ]
    .into_iter()
    .any(|root| reach(root) == Reach::Away)
        || SHARED.iter().any(|shared| {
            let base = (shared.base)(roots);
            refused(&base) || in_app(&base)
        })
        || refused(&program_data_steam(roots))
        || added
            .iter()
            .any(|dir| reach(dir) != Reach::Here || refused(dir) || in_app(dir))
        || installs.iter().any(|install| {
            install
                .as_deref()
                .is_none_or(|dir| reach(dir) == Reach::Away || refused(dir))
        })
}

fn is_app_id(name: &str) -> bool {
    !name.is_empty() && name.len() <= 10 && name.bytes().all(|b| b.is_ascii_digit())
}

/// Folder names directly under `dir`, without following links out of it. Never more than `limit`.
fn subfolders(dir: &Path, limit: usize) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| entry.file_name().to_str().map(str::to_owned))
        .take(limit)
        .collect()
}

/// `relative` under `dir`, with `{id}` filled in and each `*` tried against every folder there.
fn expand(dir: &Path, relative: &str, id: &str) -> Vec<PathBuf> {
    let mut paths = vec![dir.to_path_buf()];
    for part in relative.split('/') {
        let part = part.replace("{id}", id);
        paths = if part == "*" {
            paths
                .iter()
                .flat_map(|p| subfolders(p, 64).into_iter().map(move |name| p.join(name)))
                .collect()
        } else {
            paths.into_iter().map(|p| p.join(&part)).collect()
        };
    }
    paths
}

fn push_file(out: &mut Vec<Found>, kind: Kind, path: PathBuf, format: Format) {
    if path.is_file() && !out.iter().any(|found| found.path == path) {
        out.push(Found { kind, path, format });
    }
}

/// Every file for one Steam app in the shared folders and the folders the person added.
pub fn shared_files(roots: &Roots, added: &[PathBuf], app_id: u32) -> Vec<Found> {
    let id = app_id.to_string();
    let mut out = Vec::new();
    for shared in SHARED {
        let app_dir = (shared.base)(roots).join(&id);
        for (relative, format) in shared.files {
            for path in expand(&app_dir, relative, &id) {
                push_file(&mut out, shared.kind, path, *format);
            }
        }
    }
    let steam = program_data_steam(roots);
    for profile in subfolders(&steam, 64) {
        let path = steam
            .join(profile)
            .join(&id)
            .join("stats")
            .join("achievements.ini");
        push_file(&mut out, Kind::LocalFiles, path, Format::Ini);
    }
    for folder in added {
        let app_dir = folder.join(&id);
        if app_dir.is_dir() {
            search(&app_dir, 3, &mut |path, name| {
                // A steam_settings folder holds the game's list of achievements, never what is unlocked.
                let settings = path.strip_prefix(&app_dir).ok().is_some_and(|rest| {
                    rest.components()
                        .any(|part| part.as_os_str().eq_ignore_ascii_case("steam_settings"))
                });
                if settings {
                    return;
                }
                if let Some((_, format)) = ADDED_FILES
                    .iter()
                    .find(|(file, _)| file.eq_ignore_ascii_case(name))
                {
                    push_file(&mut out, Kind::Added, path.to_path_buf(), *format);
                }
            });
        }
    }
    out
}

/// Every Steam app number with a folder in the shared folders or the added ones.
pub fn shared_app_ids(roots: &Roots, added: &[PathBuf]) -> Vec<u32> {
    let mut ids = std::collections::BTreeSet::new();
    let mut take = |dir: &Path| {
        for name in subfolders(dir, 4096) {
            if is_app_id(&name) {
                if let Ok(id) = name.parse::<u32>() {
                    ids.insert(id);
                }
            }
        }
    };
    for shared in SHARED {
        take(&(shared.base)(roots));
    }
    let steam = program_data_steam(roots);
    for profile in subfolders(&steam, 64) {
        take(&steam.join(profile));
    }
    for folder in added {
        take(folder);
    }
    ids.into_iter().filter(|id| *id > 0).collect()
}

/// The shared folders that exist on this PC, with how many app folders each has.
pub fn known_folders(roots: &Roots, added: &[PathBuf]) -> Vec<KnownFolder> {
    let count = |dir: &Path| {
        subfolders(dir, 4096)
            .iter()
            .filter(|name| is_app_id(name))
            .count()
    };
    let mut out = Vec::new();
    for shared in SHARED {
        let dir = (shared.base)(roots);
        if dir.is_dir() && !out.iter().any(|known: &KnownFolder| known.path == dir) {
            out.push(KnownFolder {
                kind: shared.kind,
                apps: count(&dir),
                available: true,
                path: dir,
            });
        }
    }
    let steam = program_data_steam(roots);
    for profile in subfolders(&steam, 64) {
        let dir = steam.join(profile);
        let apps = count(&dir);
        if apps > 0 {
            out.push(KnownFolder {
                kind: Kind::LocalFiles,
                path: dir,
                apps,
                available: true,
            });
        }
    }
    for folder in added {
        out.push(KnownFolder {
            kind: Kind::Added,
            apps: count(folder),
            available: reach(folder) == Reach::Here,
            path: folder.clone(),
        });
    }
    out
}

// ---- inside a game's own install folder -----------------------------------------------------------------

/// Folder names never looked into inside a game folder (big, and never holding these files).
const SKIP: [&str; 10] = [
    "movies",
    "videos",
    "video",
    "music",
    "sound",
    "sounds",
    "audio",
    "shadercache",
    "_commonredist",
    "redist",
];

/// Walks `dir` and its folders down to `depth` levels, calling `visit` with each file and its name. Never
/// follows links, and stops after a few thousand entries so a huge folder cannot stall a read.
fn search(dir: &Path, depth: usize, visit: &mut dyn FnMut(&Path, &str)) {
    let mut budget = 4000usize;
    walk(dir, depth, visit, &mut budget);
}

fn walk(dir: &Path, depth: usize, visit: &mut dyn FnMut(&Path, &str), budget: &mut usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut folders = Vec::new();
    for entry in entries.flatten() {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if kind.is_file() {
            visit(&entry.path(), name);
        } else if kind.is_dir() && depth > 0 && !SKIP.contains(&name.to_ascii_lowercase().as_str())
        {
            folders.push(entry.path());
        }
    }
    for folder in folders {
        walk(&folder, depth - 1, visit, budget);
    }
}

/// What a game's install folder says about it: the Steam app number it is set up for, and its own
/// achievement files (portable emulator saves, files kept next to the game).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GameFolder {
    pub app_id: Option<u32>,
    pub files: Vec<Found>,
    /// The game has a local emulator setup (a steam_settings folder).
    pub setup: bool,
    /// That setup has the game's achievement list. Without one it records no unlocks.
    pub list: bool,
    /// Where the setup keeps this app's saves when that is inside the game's folder.
    pub saves: Vec<PathBuf>,
}

/// How many levels below the install folder are looked at.
const GAME_DEPTH: usize = 4;

fn first_line(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > 64 * 1024 {
        return None;
    }
    let text = super::formats::decode(&std::fs::read(path).ok()?);
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
}

fn app_id_text(text: &str) -> Option<u32> {
    let text = text.trim();
    is_app_id(text)
        .then(|| text.parse::<u32>().ok())
        .flatten()
        .filter(|id| *id > 0)
}

/// An INI value from a small file (`AppID`, `AppId` in `[Settings]` or `[GameSettings]`, …).
fn ini_value(path: &Path, keys: &[&str]) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > 256 * 1024 {
        return None;
    }
    let text = super::formats::decode(&std::fs::read(path).ok()?);
    text.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        keys.iter()
            .any(|k| key.trim().eq_ignore_ascii_case(k))
            .then(|| value.trim().trim_matches('"').to_owned())
    })
}

/// Looks through a game's install folder, a few levels deep. `app_id` is the game's known Steam app, used
/// to find portable saves; the folder's own app number is returned when it names one.
pub fn game_folder(install: &Path, app_id: Option<u32>) -> GameFolder {
    let mut found_id: Option<u32> = None;
    let mut settings_dirs: Vec<PathBuf> = Vec::new();
    let mut files: Vec<Found> = Vec::new();
    let mut list = false;
    let mut saves: Vec<PathBuf> = Vec::new();
    // With a test folder set, only game folders inside it are read, never the PC's real installs.
    if test_root().is_some_and(|root| !inside(&root, install)) {
        return GameFolder::default();
    }
    search(install, GAME_DEPTH, &mut |path, name| {
        let lower = name.to_ascii_lowercase();
        let parent = path.parent().unwrap_or(install);
        let parent_name = parent
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        // In a steam_settings folder only three files are opened: steam_appid.txt (the app number) and
        // configs.user.ini / local_save.txt (where the saves are). Never its achievements.json, which is the
        // game's list and not what is unlocked, and nothing else there. That the list is there is noted by name.
        list |= parent_name == "steam_settings" && lower == "achievements.json";
        if in_steam_settings(install, path)
            && !(parent_name == "steam_settings"
                && matches!(
                    lower.as_str(),
                    "steam_appid.txt" | "configs.user.ini" | "local_save.txt"
                ))
        {
            return;
        }
        match lower.as_str() {
            "steam_appid.txt" => {
                if found_id.is_none() {
                    found_id = first_line(path).as_deref().and_then(app_id_text);
                }
                if parent_name == "steam_settings" && !settings_dirs.iter().any(|d| d == parent) {
                    settings_dirs.push(parent.to_path_buf());
                }
            }
            "configs.user.ini" | "local_save.txt" if parent_name == "steam_settings" => {
                if !settings_dirs.iter().any(|d| d == parent) {
                    settings_dirs.push(parent.to_path_buf());
                }
            }
            "ali213.ini" | "valve.ini" | "steamconfig.ini" => {
                if found_id.is_none() {
                    found_id = ini_value(path, &["AppID", "AppId"])
                        .as_deref()
                        .and_then(app_id_text);
                }
            }
            // Next to the game, or in its SteamData folder.
            "user_stats.ini" => {
                push_file(
                    &mut files,
                    Kind::GameFolder,
                    path.to_path_buf(),
                    Format::Ini,
                );
            }
            "achievements.ini" => {
                // 3DMGAME\<profile>\stats\achievements.ini
                let three = path
                    .ancestors()
                    .nth(3)
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("3DMGAME"));
                if three && parent_name == "stats" {
                    push_file(
                        &mut files,
                        Kind::GameFolder,
                        path.to_path_buf(),
                        Format::Ini,
                    );
                }
            }
            "achievements.bin" if parent_name == "stats" => {
                // Profile\<player>\Stats\Achievements.Bin (INI text despite the name).
                let profile = path
                    .ancestors()
                    .nth(3)
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("Profile"));
                if profile {
                    push_file(
                        &mut files,
                        Kind::GameFolder,
                        path.to_path_buf(),
                        Format::Ini,
                    );
                }
            }
            _ => {}
        }
    });
    let id = app_id.or(found_id);
    // Portable emulator saves: steam_settings\configs.user.ini `[user::saves] local_save_path`, relative to
    // the folder the emulator's DLL is in (steam_settings' parent); the older local_save.txt names a folder
    // there. Saves are kept as <folder>\<app>\achievements.json, never steam_settings\achievements.json (that
    // is the definition list).
    if let Some(id) = id {
        for settings in &settings_dirs {
            let dll_dir = settings.parent().unwrap_or(install);
            let mut save_dirs = Vec::new();
            if let Some(value) = ini_value(&settings.join("configs.user.ini"), &["local_save_path"])
                .filter(|v| !v.is_empty())
            {
                save_dirs.push(dll_dir.join(value));
            }
            if let Some(name) = first_line(&settings.join("local_save.txt")) {
                save_dirs.push(dll_dir.join(name));
            }
            for dir in save_dirs {
                let app_dir = dir.join(id.to_string());
                let path = app_dir.join("achievements.json");
                if inside(install, &path) && !in_steam_settings(install, &path) {
                    saves.push(app_dir);
                    push_file(&mut files, Kind::GameFolder, path, Format::Json);
                }
            }
        }
    }
    GameFolder {
        app_id: found_id,
        files,
        setup: !settings_dirs.is_empty(),
        list,
        saves,
    }
}

/// How much newer the saves must be than the achievement file before it counts as no longer changing.
const STOPPED_AFTER: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// Whether a game's local setup keeps its saves but not its achievements: it has no achievement list, and
/// its achievement file is missing or stopped changing while the saves kept updating. Looks at names and
/// dates only; no save or achievement file is opened.
pub fn not_recording(roots: &Roots, installs: &[PathBuf], app_id: Option<u32>) -> bool {
    let mut app_id = app_id;
    let (mut setup, mut list) = (false, false);
    let mut dirs: Vec<PathBuf> = Vec::new();
    for install in installs {
        let folder = game_folder(install, app_id);
        app_id = app_id.or(folder.app_id);
        setup |= folder.setup;
        list |= folder.list;
        dirs.extend(folder.saves);
    }
    let Some(id) = app_id.filter(|_| setup && !list) else {
        return false;
    };
    dirs.extend(
        SHARED
            .iter()
            .filter(|shared| shared.kind == Kind::EmulatorSaves)
            .map(|shared| (shared.base)(roots).join(id.to_string())),
    );
    let mut recorded: Option<std::time::SystemTime> = None;
    let mut saved: Option<std::time::SystemTime> = None;
    for dir in dirs {
        search(&dir, 6, &mut |path, name| {
            let Ok(changed) = std::fs::metadata(path).and_then(|meta| meta.modified()) else {
                return;
            };
            let within = |folder: &str| {
                path.strip_prefix(&dir).is_ok_and(|rest| {
                    rest.components()
                        .any(|part| part.as_os_str().eq_ignore_ascii_case(folder))
                })
            };
            if name.eq_ignore_ascii_case("achievements.json") {
                recorded = recorded.max(Some(changed));
            } else if within("remote") && !within("stats") {
                // The game's own saves; the emulator's other files (play time, stats) say nothing.
                saved = saved.max(Some(changed));
            }
        });
    }
    match (saved, recorded) {
        (Some(_), None) => true,
        (Some(saved), Some(recorded)) => saved
            .duration_since(recorded)
            .is_ok_and(|gap| gap > STOPPED_AFTER),
        (None, _) => false,
    }
}

/// Whether any folder between `root` and `path` is a steam_settings folder.
fn in_steam_settings(root: &Path, path: &Path) -> bool {
    let rest = path.strip_prefix(root).unwrap_or(path);
    let mut folders = rest.components().collect::<Vec<_>>();
    folders.pop();
    folders.iter().any(|part| {
        matches!(part, std::path::Component::Normal(name) if name.eq_ignore_ascii_case("steam_settings"))
            || matches!(part, std::path::Component::ParentDir)
    })
}

/// Whether `path` stays inside `root` once `..` is taken into account (a save path pointing elsewhere on the
/// PC is not followed).
fn inside(root: &Path, path: &Path) -> bool {
    let mut parts: Vec<std::path::Component> = Vec::new();
    for part in path.components() {
        match part {
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::CurDir => {}
            other => parts.push(other),
        }
    }
    let folded: PathBuf = parts.iter().collect();
    folded.starts_with(root)
}
