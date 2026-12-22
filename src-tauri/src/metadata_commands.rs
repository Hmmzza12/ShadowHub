use crate::{
    application::{
        metadata_service::{MetadataService, RefreshProgress},
        ScanCoordinator,
    },
    domain::MetadataMatch,
    persistence::{metadata::GameDetails, metadata_snapshot::CollectionEntry},
    providers::settings::{ProviderSettings, ProviderSettingsStatus},
};
use tauri::State;

/// "Getting artwork · 42 of 180" in the library (all zero when nothing is missing).
#[tauri::command]
pub fn artwork_progress(
    art: State<'_, crate::application::steam_art::SteamArtService>,
) -> crate::application::steam_art::ArtProgress {
    art.progress()
}

/// The games on screen: their artwork is fetched first.
#[tauri::command]
pub fn prioritize_artwork(
    game_ids: Vec<String>,
    art: State<'_, crate::application::steam_art::SteamArtService>,
) {
    art.prioritize(game_ids);
}

#[tauri::command]
pub fn open_completion_time_lookup() -> Result<(), String> {
    crate::infrastructure::external_lookup::open_hltb()
}

#[tauri::command]
pub async fn metadata_details(
    game_id: String,
    metadata: State<'_, MetadataService>,
) -> Result<GameDetails, String> {
    metadata.store.details(&game_id).await
}
#[tauri::command]
pub async fn add_collection_game(
    title: String,
    metadata: State<'_, MetadataService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<String, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    metadata.store.add_manual(&title).await
}
#[tauri::command]
pub async fn save_collection(
    entry: CollectionEntry,
    expected_revision: i64,
    metadata: State<'_, MetadataService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    metadata.store.collection(entry, expected_revision).await
}
#[tauri::command]
pub async fn correct_metadata(
    game_id: String,
    field: String,
    value_json: Option<String>,
    expected_revision: i64,
    confirmed: bool,
    metadata: State<'_, MetadataService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    if !confirmed {
        return Err("Confirm the metadata correction.".into());
    }
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    metadata
        .store
        .correct(&game_id, &field, value_json.as_deref(), expected_revision)
        .await
}
#[tauri::command]
pub async fn search_metadata(
    provider_id: String,
    query: String,
    platform: Option<String>,
    metadata: State<'_, MetadataService>,
) -> Result<Vec<MetadataMatch>, String> {
    metadata
        .search(&provider_id, &query, platform.as_deref())
        .await
}
#[tauri::command]
pub async fn choose_metadata_match(
    game_id: String,
    provider_id: String,
    match_id: Option<String>,
    expected_revision: i64,
    confirmed: bool,
    metadata: State<'_, MetadataService>,
) -> Result<(), String> {
    metadata
        .choose(
            &game_id,
            &provider_id,
            match_id.as_deref(),
            expected_revision,
            confirmed,
        )
        .await
}
#[tauri::command]
pub async fn start_metadata_refresh(
    game_ids: Vec<String>,
    metadata: State<'_, MetadataService>,
    achievements: State<'_, crate::application::achievement_service::AchievementService>,
) -> Result<(), String> {
    // One game's Refresh (its page) also reads the game's own achievement sources, so "Refresh" means
    // the same everywhere: an emulator game matched on RetroAchievements gets its set, points and
    // pictures read again. A refresh of many games leaves that to each game's own pace.
    if let [game_id] = game_ids.as_slice() {
        let service = achievements.inner().clone();
        let game_id = game_id.clone();
        tauri::async_runtime::spawn(async move {
            let _ = service.refresh_own(&game_id).await;
        });
    }
    metadata.start(game_ids).await
}
#[tauri::command]
pub async fn metadata_refresh_status(
    metadata: State<'_, MetadataService>,
) -> Result<RefreshProgress, String> {
    Ok(metadata.status().await)
}
#[tauri::command]
pub async fn cancel_metadata_refresh(metadata: State<'_, MetadataService>) -> Result<(), String> {
    metadata.cancel().await
}
#[tauri::command]
pub async fn choose_artwork(
    id: String,
    metadata: State<'_, MetadataService>,
) -> Result<(), String> {
    metadata.select_artwork(&id).await
}
/// Uses an image file the person picked (`pick_cover_image` checked it) for a cover, background,
/// logo or icon. The file is checked again here.
#[tauri::command]
pub async fn set_artwork_from_file(
    game_id: String,
    kind: String,
    path: String,
    editor: State<'_, crate::application::media_editor::MediaEditor>,
) -> Result<(), String> {
    editor
        .set_from_file(&game_id, &kind, std::path::Path::new(&path))
        .await
}
/// "Back to automatic": drops the person's images of one kind and uses what a store or launcher
/// supplied (or the generated tile).
#[tauri::command]
pub async fn reset_artwork(
    game_id: String,
    kind: String,
    editor: State<'_, crate::application::media_editor::MediaEditor>,
) -> Result<crate::application::media_editor::Restored, String> {
    editor.reset(&game_id, &kind).await
}
#[tauri::command]
pub async fn artwork_bytes(
    id: String,
    metadata: State<'_, MetadataService>,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(
        metadata.artwork_bytes(&id).await?,
    ))
}
#[tauri::command]
pub async fn artwork_preview(
    url: String,
    known_only: Option<bool>,
    metadata: State<'_, MetadataService>,
) -> Result<tauri::ipc::Response, String> {
    // A page is waiting for this picture (a Store tile): it has its own lane, behind nothing the library's
    // workers are fetching. With no connection only what is already on this PC is looked for.
    let relative = if known_only.unwrap_or(false) {
        metadata.cache.known_for_page(&url)?
    } else {
        metadata.cache.download_for_page(&url).await?
    };
    Ok(tauri::ipc::Response::new(metadata.cache.read(&relative)?))
}
/// The page that wanted these pictures was left: their downloads stop.
#[tauri::command]
pub fn artwork_preview_stop(urls: Vec<String>, metadata: State<'_, MetadataService>) {
    for url in urls.iter().take(200) {
        metadata.cache.stop_for_page(url);
    }
}
/// Windows says the connection is back: pictures are asked for again at once.
#[tauri::command]
pub fn artwork_connection_back(metadata: State<'_, MetadataService>) {
    metadata.cache.connection_is_back();
}
#[tauri::command]
pub fn metadata_settings_status(
    settings: State<'_, ProviderSettings>,
) -> Vec<ProviderSettingsStatus> {
    settings.statuses()
}
#[tauri::command]
pub async fn remove_metadata_settings(
    provider_id: String,
    settings: State<'_, ProviderSettings>,
    metadata: State<'_, MetadataService>,
    database: State<'_, crate::persistence::Database>,
) -> Result<(), String> {
    metadata.cancel().await?;
    settings
        .remove(&provider_id)
        .map_err(|e| -> String { crate::application::metadata_service::safe_error(&e).into() })?;
    crate::application::provider_keys::forget(database.pool(), &provider_id).await
}
#[tauri::command]
pub fn metadata_providers(
    service: tauri::State<'_, crate::application::metadata_service::MetadataService>,
) -> Vec<(String, String)> {
    service.provider_choices()
}
