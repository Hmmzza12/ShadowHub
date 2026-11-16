use crate::saves::{
    batch::{Batch, PreviewItem},
    discovery::Candidate,
    model::*,
    service::{BackupResult, Inspection, RootInput, SaveEngine, View},
};
use std::path::{Path, PathBuf};
use tauri::State;

/// The folder to show for a save profile: the first root that is an existing absolute
/// folder (a file root shows its folder), never through a link or junction.
pub fn save_folder(roots: &[Root]) -> Option<PathBuf> {
    roots
        .iter()
        .filter_map(|root| {
            let path = PathBuf::from(&root.path);
            if root.kind == "file" {
                path.parent().map(Path::to_path_buf)
            } else {
                Some(path)
            }
        })
        .find(|path| {
            path.is_absolute()
                && path.is_dir()
                && !path.ancestors().any(crate::infrastructure::launch::reparse)
        })
}
/// Opens a save profile's folder in File Explorer (Save history, "Open save folder").
#[tauri::command]
pub async fn save_open_folder(engine: State<'_, SaveEngine>, profile_id: String) -> Result<()> {
    let roots = engine.store.roots(&profile_id).await?;
    let folder = save_folder(&roots).ok_or("save_folder_missing")?;
    std::process::Command::new("explorer.exe")
        .arg(&folder)
        .spawn()
        .map(|_| ())
        .map_err(|_| "save_folder_open_failed".into())
}
#[tauri::command]
pub async fn save_view(engine: State<'_, SaveEngine>, game_id: Option<String>) -> Result<View> {
    engine.view(game_id.as_deref()).await
}
#[tauri::command]
pub async fn save_profile_create(
    engine: State<'_, SaveEngine>,
    game_id: String,
    game_source_id: Option<String>,
    name: String,
    roots: Vec<RootInput>,
    confirmed: bool,
) -> Result<String> {
    engine
        .create_profile(game_id, game_source_id, name, roots, confirmed)
        .await
}
#[tauri::command]
pub async fn save_profile_configure(
    engine: State<'_, SaveEngine>,
    profile_id: String,
    name: String,
    active: bool,
    auto_backup: bool,
    confirmed: bool,
) -> Result<()> {
    engine
        .configure_profile(&profile_id, &name, active, auto_backup, confirmed)
        .await
}
#[tauri::command]
pub async fn save_settings(engine: State<'_, SaveEngine>, settings: Settings) -> Result<()> {
    engine.configure(settings).await
}
#[tauri::command]
pub async fn save_inspect(engine: State<'_, SaveEngine>, profile_id: String) -> Result<Inspection> {
    engine.inspect(&profile_id).await
}
#[tauri::command]
pub async fn save_backup(
    engine: State<'_, SaveEngine>,
    profile_id: String,
    game_closed: bool,
) -> Result<BackupResult> {
    if !game_closed {
        return Err("save_close_game_confirmation_required".into());
    }
    engine.backup(profile_id, "manual").await
}
#[tauri::command]
pub async fn save_restore(
    engine: State<'_, SaveEngine>,
    snapshot_id: String,
    confirmed: bool,
) -> Result<String> {
    engine.restore(snapshot_id, confirmed).await
}
/// Whole-PC restore from this PC's own history (free, D16).
#[tauri::command]
pub async fn save_restore_at_preview(
    engine: State<'_, SaveEngine>,
    at: i64,
) -> Result<Vec<PreviewItem>> {
    engine.restore_at_preview(at).await
}
#[tauri::command]
pub async fn save_restore_at(
    engine: State<'_, SaveEngine>,
    at: i64,
    confirmed: bool,
) -> Result<Batch> {
    engine.restore_at(at, confirmed).await
}
#[tauri::command]
pub async fn save_restore_batches(engine: State<'_, SaveEngine>) -> Result<Vec<Batch>> {
    engine.restore_batches().await
}
#[tauri::command]
pub async fn save_restore_batch_undo(
    engine: State<'_, SaveEngine>,
    batch_id: String,
    confirmed: bool,
) -> Result<Batch> {
    engine.undo_restore_batch(&batch_id, confirmed).await
}
#[tauri::command]
pub async fn save_recover(
    engine: State<'_, SaveEngine>,
    job_id: String,
    confirmed: bool,
) -> Result<()> {
    engine.recover(job_id, confirmed).await
}
#[tauri::command]
pub async fn save_manifest(engine: State<'_, SaveEngine>, snapshot_id: String) -> Result<Manifest> {
    engine.manifest(&snapshot_id).await
}
#[tauri::command]
pub async fn save_verify(engine: State<'_, SaveEngine>, snapshot_id: String) -> Result<()> {
    engine.verify(snapshot_id).await
}
#[tauri::command]
pub async fn save_pin(
    engine: State<'_, SaveEngine>,
    snapshot_id: String,
    pinned: bool,
) -> Result<()> {
    engine.pin(&snapshot_id, pinned).await
}
#[tauri::command]
pub async fn save_discover(
    engine: State<'_, SaveEngine>,
    game_id: String,
    definition: Option<String>,
) -> Result<Vec<Candidate>> {
    engine.discover(&game_id, definition.as_deref()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(path: &Path, kind: &str) -> Root {
        Root {
            id: "r".into(),
            profile_id: "p".into(),
            path: path.to_string_lossy().into_owned(),
            kind: kind.into(),
            identity: String::new(),
            origin: "user".into(),
            confidence: "user".into(),
            filters_json: "{}".into(),
        }
    }

    #[test]
    fn shows_an_existing_save_folder_or_a_save_file_s_folder() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("slot1.sav");
        std::fs::write(&file, b"synthetic").unwrap();
        assert_eq!(
            save_folder(&[root(dir.path(), "directory")]).as_deref(),
            Some(dir.path())
        );
        assert_eq!(
            save_folder(&[root(&file, "file")]).as_deref(),
            Some(dir.path())
        );
        // A missing folder is skipped for the next root; none left is None.
        let gone = dir.path().join("gone");
        assert_eq!(
            save_folder(&[root(&gone, "directory"), root(dir.path(), "directory")]).as_deref(),
            Some(dir.path())
        );
        assert_eq!(save_folder(&[root(&gone, "directory")]), None);
        assert_eq!(
            save_folder(&[root(Path::new("relative"), "directory")]),
            None
        );
    }
}
