//! Showing a folder in File Explorer. Explorer only understands a folder written the Windows way:
//! with backslashes and no `\\?\` prefix. A path with forward slashes (some stores write them,
//! for example `e:/app-shop/steam\\steamapps\\common\\Moonrun`) makes it open its own default place
//! instead, so every folder SHADOW HUB shows goes through `windows_path` first.
use std::path::{Path, PathBuf};

/// The folder as Explorer reads it: backslashes only, the extended-length prefix removed.
pub fn windows_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy().replace('/', "\\");
    let text = text.strip_prefix("\\\\?\\").unwrap_or(&text);
    PathBuf::from(text)
}

/// A folder that may be shown: absolute, there, and not reached through a link or junction.
pub fn showable_folder(path: &Path) -> Option<PathBuf> {
    let folder = windows_path(path);
    (folder.is_absolute() && folder.is_dir() && !folder.ancestors().any(super::launch::reparse))
        .then_some(folder)
}

/// Opens the folder in File Explorer.
pub fn open_folder(path: &Path) -> Result<(), String> {
    let folder = showable_folder(path).ok_or("That folder is not there.")?;
    std::process::Command::new("explorer.exe")
        .arg(&folder)
        .spawn()
        .map(|_| ())
        .map_err(|_| "File Explorer could not be opened.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forward_slashes_and_the_extended_prefix_become_a_plain_windows_path() {
        assert_eq!(
            windows_path(Path::new("e:/app-shop/steam\\steamapps\\common\\Moonrun")),
            PathBuf::from("e:\\app-shop\\steam\\steamapps\\common\\Moonrun")
        );
        assert_eq!(
            windows_path(Path::new("E:\\Shelf/StarDriftTwo")),
            PathBuf::from("E:\\Shelf\\StarDriftTwo")
        );
        assert_eq!(
            windows_path(Path::new("\\\\?\\D:\\Games\\X")),
            PathBuf::from("D:\\Games\\X")
        );
    }
}
