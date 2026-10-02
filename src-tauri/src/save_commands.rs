use crate::saves::{
    discovery::Candidate,
    model::*,
    service::{BackupResult, Inspection, RootInput, SaveEngine, View},
};
use tauri::State;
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
