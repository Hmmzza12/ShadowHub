use crate::saves::{
    batch::{Batch, PreviewItem},
    discovery::Candidate,
    model::*,
    service::{BackupResult, Inspection, RootInput, SaveEngine, View},
    suggestions::{Approved, Pick, Suggestion},
};
use std::path::{Path, PathBuf};
use tauri::State;

/// The page shows a sentence; the code behind it goes to the log.
fn logged<T>(command: &'static str, result: Result<T>) -> Result<T> {
    if let Err(code) = &result {
        tracing::warn!(event = "save_command_failed", command, error_code = %code, "A save action did not finish");
    }
    result
}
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
                && !path.ancestors().any(|part| {
                    !matches!(
                        crate::infrastructure::links::kind(part),
                        Ok(crate::infrastructure::links::Kind::Ordinary
                            | crate::infrastructure::links::Kind::Cloud { .. })
                    )
                })
        })
}
/// Opens a save profile's folder in File Explorer (Save history, "Open save folder"): the one named, else
/// the first that is there.
#[tauri::command]
pub async fn save_open_folder(
    engine: State<'_, SaveEngine>,
    profile_id: String,
    root_id: Option<String>,
) -> Result<()> {
    let mut roots = logged("save_open_folder", engine.store.roots(&profile_id).await)?;
    if let Some(root_id) = root_id {
        roots.retain(|root| root.id == root_id);
    }
    let folder = logged(
        "save_open_folder",
        save_folder(&roots).ok_or("save_folder_missing".into()),
    )?;
    logged(
        "save_open_folder",
        crate::infrastructure::explorer::open_folder(&folder)
            .map_err(|_| "save_folder_open_failed".into()),
    )
}
/// The approved files and folders that are not where they were (moved, deleted, or on a drive that is not
/// connected). Only looks whether each one is there; nothing in it is read.
pub fn missing_roots(roots: &[Root]) -> Vec<String> {
    roots
        .iter()
        .filter(|root| {
            let path = Path::new(&root.path);
            if root.kind == "file" {
                !path.is_file()
            } else {
                !path.is_dir()
            }
        })
        .map(|root| root.id.clone())
        .collect()
}
/// The ids of the approved folders that can't be found, for Settings › Save rules ("Folder missing").
#[tauri::command]
pub async fn save_missing_roots(engine: State<'_, SaveEngine>) -> Result<Vec<String>> {
    let roots = engine.store.all_roots().await?;
    tokio::task::spawn_blocking(move || missing_roots(&roots))
        .await
        .map_err(|_| "save_worker_failed".into())
}
#[tauri::command]
pub async fn save_view(engine: State<'_, SaveEngine>, game_id: Option<String>) -> Result<View> {
    logged("save_view", engine.view(game_id.as_deref()).await)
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
    logged(
        "save_profile_create",
        engine
            .create_profile(game_id, game_source_id, name, roots, confirmed)
            .await,
    )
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
    logged(
        "save_profile_configure",
        engine
            .configure_profile(&profile_id, &name, active, auto_backup, confirmed)
            .await,
    )
}
#[tauri::command]
pub async fn save_settings(engine: State<'_, SaveEngine>, settings: Settings) -> Result<()> {
    logged("save_settings", engine.configure(settings).await)
}
#[tauri::command]
pub async fn save_inspect(engine: State<'_, SaveEngine>, profile_id: String) -> Result<Inspection> {
    logged("save_inspect", engine.inspect(&profile_id).await)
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
    logged("save_backup", engine.backup(profile_id, "manual").await)
}
#[tauri::command]
pub async fn save_restore(
    engine: State<'_, SaveEngine>,
    snapshot_id: String,
    confirmed: bool,
) -> Result<String> {
    logged("save_restore", engine.restore(snapshot_id, confirmed).await)
}
/// Whole-PC restore from this PC's own history (free, D16).
#[tauri::command]
pub async fn save_restore_at_preview(
    engine: State<'_, SaveEngine>,
    at: i64,
) -> Result<Vec<PreviewItem>> {
    logged(
        "save_restore_at_preview",
        engine.restore_at_preview(at).await,
    )
}
#[tauri::command]
pub async fn save_restore_at(
    engine: State<'_, SaveEngine>,
    at: i64,
    confirmed: bool,
) -> Result<Batch> {
    logged("save_restore_at", engine.restore_at(at, confirmed).await)
}
#[tauri::command]
pub async fn save_restore_batches(engine: State<'_, SaveEngine>) -> Result<Vec<Batch>> {
    logged("save_restore_batches", engine.restore_batches().await)
}
#[tauri::command]
pub async fn save_restore_batch_undo(
    engine: State<'_, SaveEngine>,
    batch_id: String,
    confirmed: bool,
) -> Result<Batch> {
    logged(
        "save_restore_batch_undo",
        engine.undo_restore_batch(&batch_id, confirmed).await,
    )
}
#[tauri::command]
pub async fn save_recover(
    engine: State<'_, SaveEngine>,
    job_id: String,
    confirmed: bool,
) -> Result<()> {
    logged("save_recover", engine.recover(job_id, confirmed).await)
}
#[tauri::command]
pub async fn save_manifest(engine: State<'_, SaveEngine>, snapshot_id: String) -> Result<Manifest> {
    logged("save_manifest", engine.manifest(&snapshot_id).await)
}
#[tauri::command]
pub async fn save_verify(engine: State<'_, SaveEngine>, snapshot_id: String) -> Result<()> {
    logged("save_verify", engine.verify(snapshot_id).await)
}
#[tauri::command]
pub async fn save_pin(
    engine: State<'_, SaveEngine>,
    snapshot_id: String,
    pinned: bool,
) -> Result<()> {
    logged("save_pin", engine.pin(&snapshot_id, pinned).await)
}
#[tauri::command]
pub async fn save_discover(
    engine: State<'_, SaveEngine>,
    game_id: String,
    definition: Option<String>,
) -> Result<Vec<Candidate>> {
    logged(
        "save_discover",
        engine.discover(&game_id, definition.as_deref()).await,
    )
}
/// Save folders found for games that have none approved yet. Only looks.
#[tauri::command]
pub async fn save_suggestions(engine: State<'_, SaveEngine>) -> Result<Vec<Suggestion>> {
    logged("save_suggestions", engine.suggestions().await)
}
#[tauri::command]
pub async fn save_suggestions_approve(
    engine: State<'_, SaveEngine>,
    picks: Vec<Pick>,
    confirmed: bool,
) -> Result<Approved> {
    let result = logged(
        "save_suggestions_approve",
        engine.approve_suggestions(picks, confirmed).await,
    )?;
    for failed in &result.failed {
        tracing::warn!(event = "save_suggestion_not_approved", error_code = %failed.code, "A suggested save folder was not approved");
    }
    Ok(result)
}
#[tauri::command]
pub async fn save_suggestions_later(engine: State<'_, SaveEngine>, picks: Vec<Pick>) -> Result<()> {
    logged(
        "save_suggestions_later",
        engine.put_off_suggestions(picks).await,
    )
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
    fn names_only_the_approved_folders_and_files_that_are_gone() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("slot1.sav");
        std::fs::write(&file, b"synthetic").unwrap();
        let named = |id: &str, path: &Path, kind: &str| Root {
            id: id.into(),
            ..root(path, kind)
        };
        let roots = [
            named("folder", dir.path(), "directory"),
            named("file", &file, "file"),
            named("gone", &dir.path().join("gone"), "directory"),
            named("gone-file", &dir.path().join("slot2.sav"), "file"),
            // A folder where the approved file was is not that file.
            named("changed", dir.path(), "file"),
        ];
        assert_eq!(missing_roots(&roots), ["gone", "gone-file", "changed"]);
        assert_eq!(std::fs::read(&file).unwrap(), b"synthetic");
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
