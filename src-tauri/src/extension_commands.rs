use crate::extensions::{
    adapters::Adapter,
    api::{Output, Request},
    manifest::Capability,
};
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
pub struct GameAction {
    extension_id: String,
    action_id: String,
    label: String,
    provider: String,
}
#[tauri::command]
pub async fn extension_game_actions(
    service: State<'_, ExtensionService>,
    database: State<'_, crate::persistence::Database>,
    game_id: String,
) -> Result<Vec<GameAction>, String> {
    let game = crate::persistence::achievements::AchievementStore::new(database.pool().clone())
        .game_identity(&game_id)
        .await?;
    let mut result = Vec::new();
    for record in service.list().await? {
        if !record.enabled {
            continue;
        }
        let Ok(adapter) = Adapter::new(service.inner().clone(), &record) else {
            continue;
        };
        if !adapter
            .manifest
            .capabilities
            .contains(&Capability::ContextActions)
            || adapter.selected(&game).is_none()
            || service.availability(&record.id).await.is_err()
        {
            continue;
        }
        for (action_id, label) in adapter.manifest.actions {
            result.push(GameAction {
                extension_id: record.id.clone(),
                action_id,
                label,
                provider: adapter.manifest.name.clone(),
            });
        }
    }
    Ok(result)
}
#[tauri::command]
pub async fn extension_game_action(
    service: State<'_, ExtensionService>,
    database: State<'_, crate::persistence::Database>,
    game_id: String,
    extension_id: String,
    action_id: String,
) -> Result<String, String> {
    let record = service.record(&extension_id).await?;
    let adapter = Adapter::new(service.inner().clone(), &record)?;
    if !adapter.manifest.actions.contains_key(&action_id) {
        return Err("unknown_extension_action".into());
    }
    let game = crate::persistence::achievements::AchievementStore::new(database.pool().clone())
        .game_identity(&game_id)
        .await?;
    let selected = adapter.selected(&game).ok_or("incompatible_game")?;
    match service
        .execute(
            &extension_id,
            &record.package_hash,
            Request::ContextAction {
                action_id,
                game: selected,
            },
        )
        .await?
    {
        Output::ActionResult { message } => Ok(message),
        _ => Err("invalid_provider_output".into()),
    }
}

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
