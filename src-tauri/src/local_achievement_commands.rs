use crate::local_achievements::service::{LocalEngine, LocalView};
use std::{collections::BTreeMap, io::Read, path::PathBuf};
use tauri::State;
#[tauri::command]
pub async fn local_unlock_explanation(
    engine: State<'_, LocalEngine>,
    binding_id: String,
    achievement_id: String,
) -> Result<Option<crate::local_achievements::store::Audit>, String> {
    engine.explanation(&binding_id, &achievement_id).await
}
#[tauri::command]
pub async fn local_custom_create(
    engine: State<'_, LocalEngine>,
    game_id: String,
    name: String,
    description: String,
    icon: String,
    automatic: Option<(
        crate::local_achievements::rules::Observation,
        crate::local_achievements::rules::Condition,
        Option<crate::local_achievements::rules::Progress>,
    )>,
) -> Result<String, String> {
    engine
        .create_custom(&game_id, name, description, icon, automatic)
        .await
}
#[tauri::command]
pub async fn local_achievement_view(
    engine: State<'_, LocalEngine>,
    game_id: Option<String>,
) -> Result<LocalView, String> {
    engine.view(game_id.as_deref()).await
}
#[tauri::command]
pub async fn local_pack_install(
    engine: State<'_, LocalEngine>,
    path: PathBuf,
    update: bool,
) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("absolute_pack_path_required".into());
    }
    let bytes = tokio::task::spawn_blocking(move || {
        crate::extensions::service::reject_links(&path)?;
        let file = std::fs::File::open(path).map_err(|_| "pack_unavailable")?;
        if !file.metadata().map_err(|_| "pack_unavailable")?.is_file() {
            return Err("pack_not_regular".into());
        }
        let mut bytes = Vec::new();
        file.take((crate::local_achievements::rules::MAX_PACK_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "pack_read_failed")?;
        Ok::<_, String>(bytes)
    })
    .await
    .map_err(|_| "pack_worker_failed")??;
    engine.install(&bytes, update).await
}
#[tauri::command]
pub async fn local_pack_bind(
    engine: State<'_, LocalEngine>,
    pack_id: String,
    game_id: String,
    profile: String,
) -> Result<String, String> {
    engine.bind(&pack_id, &game_id, &profile, false).await
}
#[tauri::command]
pub async fn local_file_configure(
    engine: State<'_, LocalEngine>,
    binding_id: String,
    paths: BTreeMap<String, PathBuf>,
    enabled: bool,
    confirmed: bool,
) -> Result<(), String> {
    engine
        .configure(&binding_id, paths, enabled, confirmed)
        .await
}
#[tauri::command]
pub async fn local_pack_remove(
    engine: State<'_, LocalEngine>,
    pack_id: String,
    confirmed: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err("confirmation_required".into());
    }
    engine.remove(&pack_id).await
}
#[tauri::command]
pub async fn local_evaluate(
    engine: State<'_, LocalEngine>,
    binding_id: String,
) -> Result<(), String> {
    engine.evaluate(&binding_id).await.map(|_| ())
}
#[tauri::command]
pub async fn local_manual_unlock(
    engine: State<'_, LocalEngine>,
    binding_id: String,
    achievement_id: String,
    confirmed: bool,
) -> Result<(), String> {
    engine
        .manual_unlock(&binding_id, &achievement_id, confirmed)
        .await
}
