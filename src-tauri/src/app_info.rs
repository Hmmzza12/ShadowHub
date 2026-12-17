use serde::Serialize;
use tauri::State;

use crate::infrastructure::storage::{StorageMode, StoragePaths};

/// This copy of SHADOW HUB, for Settings › System & updates and About.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAbout {
    pub version: String,
    /// True when a portable.txt next to the program keeps the data beside it.
    pub portable: bool,
    /// Where this copy keeps its library, logs and backups.
    pub data_folder: String,
    /// "beta" for the friends' build (no Cloud), otherwise "standard".
    pub edition: String,
}

impl AppAbout {
    pub fn new(mode: StorageMode, paths: &StoragePaths) -> Self {
        Self {
            version: env!("CARGO_PKG_VERSION").to_owned(),
            portable: mode == StorageMode::Portable,
            data_folder: paths.root.to_string_lossy().into_owned(),
            edition: crate::edition::Edition::current().name().to_owned(),
        }
    }
}

#[tauri::command]
pub fn app_about(about: State<'_, AppAbout>) -> AppAbout {
    about.inner().clone()
}

/// Shows this copy's data folder in File Explorer (Settings › System). The page passes no path.
#[tauri::command]
pub fn open_data_folder(about: State<'_, AppAbout>) -> Result<(), String> {
    crate::infrastructure::explorer::open_folder(std::path::Path::new(&about.data_folder))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn says_the_version_the_mode_and_the_data_folder() {
        let root = PathBuf::from(r"E:\Shelf\SHADOW HUB\data");
        let paths = StoragePaths {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root: root.clone(),
        };
        let about = AppAbout::new(StorageMode::Portable, &paths);
        assert_eq!(about.version, env!("CARGO_PKG_VERSION"));
        assert!(about.portable);
        assert_eq!(about.data_folder, root.to_string_lossy());
        assert!(!AppAbout::new(StorageMode::Local, &paths).portable);
    }
}
