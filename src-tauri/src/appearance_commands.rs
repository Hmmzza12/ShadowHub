use tauri::State;

use crate::application::appearance_service::{
    AppearanceService, AppearanceState, AppearanceUpdate, ThemeImportFile,
};

#[tauri::command]
pub async fn appearance_state(
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.state().await
}

#[tauri::command]
pub async fn update_appearance(
    update: AppearanceUpdate,
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.update(update).await
}

#[tauri::command]
pub async fn restore_appearance_defaults(
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.restore_defaults().await
}

#[tauri::command]
pub async fn import_theme(
    files: Vec<ThemeImportFile>,
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.import_theme(files).await
}

#[tauri::command]
pub async fn remove_theme(
    theme_id: String,
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.remove_theme(&theme_id).await
}

#[tauri::command]
pub async fn set_library_view(
    sort: String,
    installed_only: bool,
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.set_library_view(&sort, installed_only).await
}

#[tauri::command]
pub async fn set_detail_pane_open(
    open: bool,
    appearance: State<'_, AppearanceService>,
) -> Result<AppearanceState, String> {
    appearance.set_detail_pane_open(open).await
}
