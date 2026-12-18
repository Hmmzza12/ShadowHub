//! "Found on this PC" (Settings › Emulators): finds the emulators the presets know, read-only. It looks at
//! Windows' list of installed programs, the usual program folders and a short way into each fixed drive,
//! and matches each emulator's program names (PCSX2's Qt build is `pcsx2-qt.exe`, for example). Nothing
//! is run, opened or changed; only folder names and program names are read.
use crate::sources::local_support::{NativeRegistry, NativeUserRegistry, RegistryReader};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const UNINSTALL: [&str; 2] = [
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
];
/// Folder names under a drive that often hold emulators or portable programs (looked into one level).
const CONTAINERS: [&str; 16] = [
    "emu",
    "emus",
    "emulator",
    "emulators",
    "emulation",
    "emulateurs",
    "games",
    "jeux",
    "programs",
    "program files",
    "apps",
    "tools",
    "portable",
    "software",
    "logiciel",
    "logiciels",
];
const MAX_ENTRIES: usize = 4000;
const MAX_TIME: Duration = Duration::from_secs(4);

/// One emulator the presets know, and how to recognise its program and its folder.
struct Known {
    preset: &'static str,
    folder_hints: &'static [&'static str],
    program: fn(&str) -> bool,
}

const KNOWN: [Known; 8] = [
    Known {
        preset: "pcsx2",
        folder_hints: &["pcsx2"],
        // pcsx2-qt.exe (2.x), pcsx2.exe, pcsx2x64.exe and the AVX2 builds of 1.7.
        program: |name| {
            name.starts_with("pcsx2") && name.ends_with(".exe") && !name.contains("updater")
        },
    },
    Known {
        preset: "retroarch",
        folder_hints: &["retroarch"],
        program: |name| name == "retroarch.exe",
    },
    Known {
        preset: "dolphin",
        folder_hints: &["dolphin"],
        program: |name| name == "dolphin.exe",
    },
    Known {
        preset: "duckstation",
        folder_hints: &["duckstation"],
        program: |name| name.starts_with("duckstation-qt") && name.ends_with(".exe"),
    },
    Known {
        preset: "ppsspp",
        folder_hints: &["ppsspp"],
        program: |name| matches!(name, "ppssppwindows64.exe" | "ppssppwindows.exe"),
    },
    Known {
        preset: "mgba",
        folder_hints: &["mgba"],
        program: |name| name == "mgba.exe",
    },
    Known {
        preset: "cemu",
        folder_hints: &["cemu"],
        program: |name| name == "cemu.exe",
    },
    Known {
        preset: "rpcs3",
        folder_hints: &["rpcs3"],
        program: |name| name == "rpcs3.exe",
    },
];

/// An emulator found on this PC.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEmulator {
    pub preset_id: String,
    pub executable_path: String,
    /// RetroArch only: the cores in its `cores` folder (file names without `_libretro.dll`).
    pub cores: Vec<String>,
}

/// Which preset a program belongs to, from its file name. None for programs the presets don't know.
pub fn identify(path: &Path) -> Option<DetectedEmulator> {
    let name = path.file_name()?.to_string_lossy().to_ascii_lowercase();
    let known = KNOWN.iter().find(|known| (known.program)(&name))?;
    Some(found(known.preset, path))
}

fn found(preset: &str, path: &Path) -> DetectedEmulator {
    DetectedEmulator {
        preset_id: preset.into(),
        executable_path: path.to_string_lossy().into_owned(),
        cores: if preset == "retroarch" {
            path.parent().map(cores).unwrap_or_default()
        } else {
            Vec::new()
        },
    }
}

/// RetroArch's installed cores, read from its `cores` folder.
fn cores(folder: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(folder.join("cores")) else {
        return Vec::new();
    };
    let mut output: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            name.strip_suffix("_libretro.dll").map(str::to_owned)
        })
        .take(400)
        .collect();
    output.sort();
    output
}

/// The programs of known emulators directly inside a folder.
fn programs_in(
    folder: &Path,
    budget: &mut Budget,
    output: &mut BTreeMap<String, DetectedEmulator>,
) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        if !budget.spend() {
            return;
        }
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(emulator) = identify(&path) {
            output
                .entry(path.to_string_lossy().to_lowercase())
                .or_insert(emulator);
        }
    }
}

struct Budget {
    left: usize,
    until: Instant,
}

impl Budget {
    fn spend(&mut self) -> bool {
        if self.left == 0 || Instant::now() > self.until {
            return false;
        }
        self.left -= 1;
        true
    }
}

fn hinted(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    KNOWN
        .iter()
        .any(|known| known.folder_hints.iter().any(|hint| name.contains(hint)))
}

fn hidden_system(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        fs::symlink_metadata(path)
            .map(|metadata| metadata.file_attributes() & 0x6 == 0x6)
            .unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

/// Subfolders of `folder` whose names point at an emulator, plus (for drive roots) one level inside
/// folders named like program or emulator collections.
fn look_under(
    folder: &Path,
    containers: bool,
    budget: &mut Budget,
    output: &mut BTreeMap<String, DetectedEmulator>,
) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    let mut inner = Vec::new();
    for entry in entries.flatten() {
        if !budget.spend() {
            return;
        }
        let path = entry.path();
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) || hidden_system(&path) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if hinted(&name) {
            programs_in(&path, budget, output);
            // Portable builds often keep the program one folder down (RetroArch-Win64\RetroArch).
            if let Ok(children) = fs::read_dir(&path) {
                for child in children.flatten().take(32) {
                    if child.file_type().is_ok_and(|kind| kind.is_dir())
                        && hinted(&child.file_name().to_string_lossy())
                    {
                        programs_in(&child.path(), budget, output);
                    }
                }
            }
        } else if containers && CONTAINERS.contains(&name.as_str()) {
            inner.push(path);
        }
    }
    for path in inner {
        look_under(&path, false, budget, output);
    }
}

fn registry_folders() -> BTreeSet<PathBuf> {
    let mut folders = BTreeSet::new();
    let readers: [&dyn RegistryReader; 2] = [&NativeRegistry, &NativeUserRegistry];
    for reader in readers {
        for key in UNINSTALL {
            let Ok(entries) =
                reader.children(key, &["DisplayName", "InstallLocation", "DisplayIcon"])
            else {
                continue;
            };
            for entry in entries {
                let name = entry
                    .values
                    .get("DisplayName")
                    .map(String::as_str)
                    .unwrap_or("");
                if !hinted(name) {
                    continue;
                }
                if let Some(location) = entry
                    .values
                    .get("InstallLocation")
                    .filter(|v| !v.trim().is_empty())
                {
                    folders.insert(PathBuf::from(location.trim().trim_matches('"')));
                }
                if let Some(icon) = entry.values.get("DisplayIcon") {
                    // "E:\Programs\PCSX2\pcsx2-qt.exe,0" → its folder.
                    let program = icon
                        .split(',')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .trim_matches('"');
                    if let Some(parent) = Path::new(program).parent() {
                        if !parent.as_os_str().is_empty() {
                            folders.insert(parent.to_path_buf());
                        }
                    }
                }
            }
        }
    }
    folders
}

#[cfg(windows)]
fn fixed_drives() -> Vec<PathBuf> {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    const DRIVE_FIXED: u32 = 3;
    (b'C'..=b'Z')
        .filter_map(|letter| {
            let root = format!("{}:\\", letter as char);
            let wide: Vec<u16> = root.encode_utf16().chain(Some(0)).collect();
            // SAFETY: `wide` is a NUL-terminated drive root; the call only reads it.
            (unsafe { GetDriveTypeW(wide.as_ptr()) } == DRIVE_FIXED).then(|| PathBuf::from(root))
        })
        .collect()
}

#[cfg(not(windows))]
fn fixed_drives() -> Vec<PathBuf> {
    Vec::new()
}

/// Every known emulator found on this PC, read-only and bounded in time and entries.
pub fn detect() -> Vec<DetectedEmulator> {
    let mut budget = Budget {
        left: MAX_ENTRIES,
        until: Instant::now() + MAX_TIME,
    };
    let mut output = BTreeMap::new();
    for folder in registry_folders() {
        programs_in(&folder, &mut budget, &mut output);
    }
    let mut roots: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .collect();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        roots.push(PathBuf::from(local).join("Programs"));
    }
    if let Some(roaming) = std::env::var_os("APPDATA") {
        roots.push(PathBuf::from(roaming));
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let home = PathBuf::from(home);
        roots.extend(["Desktop", "Downloads", "Documents"].map(|folder| home.join(folder)));
        roots.push(home);
    }
    let mut seen = BTreeSet::new();
    for root in roots {
        if seen.insert(root.to_string_lossy().to_lowercase()) {
            look_under(&root, false, &mut budget, &mut output);
        }
    }
    for drive in fixed_drives() {
        look_under(&drive, true, &mut budget, &mut output);
    }
    output.into_values().collect()
}
