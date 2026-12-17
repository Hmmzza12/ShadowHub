//! ROM-folder suggestions (Settings › Emulators): the game folders an emulator already lists in its own
//! settings file. Read-only and confirm-only: a suggestion is never added by itself, and only folder paths
//! are read (never accounts, tokens or anything else in those files).
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;

use super::detect::DetectedEmulator;

/// Settings files bigger than this are not read.
const MAX_SETTINGS_BYTES: u64 = 4 * 1024 * 1024;
/// Folders kept per emulator.
const MAX_PER_EMULATOR: usize = 16;

/// A game folder an emulator's own settings list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RomFolderSuggestion {
    pub preset_id: String,
    /// The program whose settings list the folder.
    pub executable_path: String,
    pub path: String,
    /// The system the folder is for, when the emulator plays only one ("playstation-2").
    pub system_id: Option<String>,
}

/// The game folders the found emulators list in their own settings that still exist on this PC.
pub fn suggestions(emulators: &[DetectedEmulator]) -> Vec<RomFolderSuggestion> {
    let documents =
        directories::UserDirs::new().and_then(|dirs| dirs.document_dir().map(Path::to_path_buf));
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    let mut seen = BTreeSet::new();
    let mut output = Vec::new();
    for emulator in emulators {
        let program = Path::new(&emulator.executable_path);
        let Some(folder) = program.parent() else {
            continue;
        };
        let (files, system): (Vec<PathBuf>, Option<&str>) = match emulator.preset_id.as_str() {
            "pcsx2" => (
                settings_files(
                    folder,
                    &["inis/PCSX2.ini"],
                    documents.as_deref(),
                    &["PCSX2/inis/PCSX2.ini"],
                    None,
                ),
                Some("playstation-2"),
            ),
            "duckstation" => (
                settings_files(
                    folder,
                    &["settings.ini"],
                    documents.as_deref(),
                    &["DuckStation/settings.ini"],
                    None,
                ),
                Some("playstation"),
            ),
            "dolphin" => (
                settings_files(
                    folder,
                    &["User/Config/Dolphin.ini"],
                    documents.as_deref(),
                    &["Dolphin Emulator/Config/Dolphin.ini"],
                    appdata
                        .as_deref()
                        .map(|appdata| appdata.join("Dolphin Emulator/Config/Dolphin.ini")),
                ),
                None,
            ),
            _ => continue,
        };
        let mut kept = 0;
        for file in files {
            let Some(text) = read_small(&file) else {
                continue;
            };
            let paths = if emulator.preset_id == "dolphin" {
                dolphin_paths(&text)
            } else {
                game_list_paths(&text)
            };
            for path in paths {
                if kept >= MAX_PER_EMULATOR {
                    break;
                }
                let candidate = PathBuf::from(&path);
                if !candidate.is_absolute() || !candidate.is_dir() {
                    continue;
                }
                let key = (emulator.preset_id.clone(), path.to_lowercase());
                if seen.insert(key) {
                    kept += 1;
                    output.push(RomFolderSuggestion {
                        preset_id: emulator.preset_id.clone(),
                        executable_path: emulator.executable_path.clone(),
                        path,
                        system_id: system.map(str::to_owned),
                    });
                }
            }
        }
    }
    output
}

/// Where an emulator keeps its settings: next to the program when it runs portable (a `portable.txt` or
/// `portable.ini` beside it), otherwise in Documents (or AppData).
fn settings_files(
    folder: &Path,
    portable: &[&str],
    documents: Option<&Path>,
    in_documents: &[&str],
    other: Option<PathBuf>,
) -> Vec<PathBuf> {
    let is_portable = ["portable.txt", "portable.ini"]
        .iter()
        .any(|marker| folder.join(marker).is_file());
    let mut files: Vec<PathBuf> = Vec::new();
    // A portable copy's own file wins; the Documents one is still read when the program is not portable.
    files.extend(portable.iter().map(|relative| folder.join(relative)));
    if !is_portable {
        if let Some(documents) = documents {
            files.extend(in_documents.iter().map(|relative| documents.join(relative)));
        }
        files.extend(other);
    }
    files
}

fn read_small(file: &Path) -> Option<String> {
    let metadata = fs::metadata(file).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SETTINGS_BYTES {
        return None;
    }
    let bytes = fs::read(file).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The values of `key` in `[section]` of an INI text (repeated keys kept in order).
fn values<'a>(text: &'a str, section: &str, key: &str) -> Vec<&'a str> {
    let mut current = "";
    let mut output = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if let Some(name) = line
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
        {
            current = name.trim();
            continue;
        }
        if !current.eq_ignore_ascii_case(section) {
            continue;
        }
        if let Some((name, value)) = line.split_once('=') {
            if name.trim().eq_ignore_ascii_case(key) {
                let value = value.trim().trim_matches('"').trim();
                if !value.is_empty() {
                    output.push(value);
                }
            }
        }
    }
    output
}

/// PCSX2 and DuckStation: `[GameList]` `RecursivePaths = …` and `Paths = …`.
fn game_list_paths(text: &str) -> Vec<String> {
    let mut output: Vec<String> = values(text, "GameList", "RecursivePaths")
        .into_iter()
        .chain(values(text, "GameList", "Paths"))
        .map(str::to_owned)
        .collect();
    output.dedup();
    output
}

/// Dolphin: `[General]` `ISOPaths = N` then `ISOPath0 = …`, `ISOPath1 = …`.
fn dolphin_paths(text: &str) -> Vec<String> {
    let count = values(text, "General", "ISOPaths")
        .first()
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0)
        .min(MAX_PER_EMULATOR);
    (0..count)
        .filter_map(|index| {
            values(text, "General", &format!("ISOPath{index}"))
                .first()
                .map(|value| (*value).to_owned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_game_list_folders() {
        let text = "[UI]\nMainWindowGeometry = x\n[GameList]\nRecursivePaths = E:\\Shelf\\PS2 discs\nRecursivePaths = D:\\More\nPaths = C:\\Flat\n[Achievements]\nToken = never-read\n";
        assert_eq!(
            game_list_paths(text),
            vec!["E:\\Shelf\\PS2 discs", "D:\\More", "C:\\Flat"]
        );
        assert!(game_list_paths("[Achievements]\nPaths = x\n").is_empty());
    }

    #[test]
    fn reads_dolphins_numbered_folders() {
        let text = "[General]\nISOPaths = 2\nISOPath0 = D:\\GC\nISOPath1 = \"D:\\Wii\"\nISOPath2 = D:\\Ignored\n";
        assert_eq!(dolphin_paths(text), vec!["D:\\GC", "D:\\Wii"]);
        assert!(dolphin_paths("[General]\nISOPath0 = D:\\GC\n").is_empty());
    }

    #[test]
    fn suggests_existing_folders_once_with_the_system() {
        let temp = tempfile::tempdir().unwrap();
        let games = temp.path().join("PS2 Games");
        fs::create_dir_all(&games).unwrap();
        let program_folder = temp.path().join("PCSX2");
        fs::create_dir_all(program_folder.join("inis")).unwrap();
        fs::write(program_folder.join("portable.txt"), "").unwrap();
        fs::write(
            program_folder.join("inis/PCSX2.ini"),
            format!(
                "[GameList]\nRecursivePaths = {0}\nPaths = {0}\nPaths = {1}\n",
                games.display(),
                temp.path().join("gone").display()
            ),
        )
        .unwrap();
        let emulator = DetectedEmulator {
            preset_id: "pcsx2".into(),
            executable_path: program_folder
                .join("pcsx2-qt.exe")
                .to_string_lossy()
                .into_owned(),
            cores: Vec::new(),
        };
        let found = suggestions(&[emulator]);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, games.to_string_lossy());
        assert_eq!(found[0].system_id.as_deref(), Some("playstation-2"));
    }
}
