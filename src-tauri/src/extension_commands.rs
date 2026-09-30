use crate::extensions::{
    manifest::{Manifest, Permission},
    service::ExtensionService,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionView {
    id: String,
    manifest: Option<Manifest>,
    enabled: bool,
    grants: BTreeSet<Permission>,
    settings: BTreeMap<String, String>,
    generation: i64,
    status: String,
    error_code: Option<String>,
}
#[tauri::command]
pub async fn extension_list(
    service: State<'_, ExtensionService>,
) -> Result<Vec<ExtensionView>, String> {
    let mut views = Vec::new();
    for record in service.list().await? {
        let manifest = record.manifest().ok();
        let error = if record.enabled {
            service.availability(&record.id).await.err()
        } else {
            record.error_code.clone()
        };
        views.push(ExtensionView {
            id: record.id.clone(),
            manifest,
            enabled: record.enabled,
            grants: record.grants().unwrap_or_default(),
            settings: serde_json::from_str(&record.settings_json).unwrap_or_default(),
            generation: record.generation,
            status: record.status,
            error_code: error,
        });
    }
    Ok(views)
}
#[tauri::command]
pub async fn extension_install(
    service: State<'_, ExtensionService>,
    path: PathBuf,
    replace_id: Option<String>,
) -> Result<(), String> {
    service.install(path, replace_id).await.map(|_| ())
}
#[tauri::command]
pub async fn extension_configure(
    service: State<'_, ExtensionService>,
    id: String,
    grants: BTreeSet<Permission>,
    settings: BTreeMap<String, String>,
    enabled: bool,
    confirmed: bool,
) -> Result<(), String> {
    service
        .configure(&id, grants, settings, enabled, confirmed)
        .await
}
#[tauri::command]
pub async fn extension_remove(
    service: State<'_, ExtensionService>,
    id: String,
    confirmed: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err("Confirm removal. Imported library data will remain.".into());
    }
    service.remove(&id).await
}
#[tauri::command]
pub async fn extension_cancel(
    service: State<'_, ExtensionService>,
    id: String,
) -> Result<(), String> {
    service.cancel(&id).await;
    Ok(())
}
