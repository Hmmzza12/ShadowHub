use serde::Serialize;
use tauri::State;

use crate::{
    application::{
        LibraryRestoreService, LibraryService, LibrarySnapshotService, RestoreSchedule,
        ScanCoordinator, SnapshotPreview, SteamCredentialStatus, SteamSettingsError,
        SteamSettingsService,
    },
    domain::{
        Availability, ScanProgress, ScanRunId, ScanRunState, ScopeCompleteness, SourceInstanceId,
    },
    infrastructure::diagnostics::{DiagnosticLogPage, DiagnosticsLogReader},
    persistence::{
        LibraryInstallation, LibraryItem, LibraryPage, LibraryPageRequest, LibrarySort,
        LibrarySourceState,
    },
    plugins::{ConfigurationFieldKind, LibrarySourceRegistry},
};

use std::sync::Arc;

#[tauri::command]
pub async fn launch_choices(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<Vec<crate::application::launch_service::LaunchChoice>, String> {
    launches.choices(&game_id).await
}
#[tauri::command]
pub async fn store_handoff_choices(
    game_id: String,
    action: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<Vec<crate::application::launch_service::LaunchChoice>, String> {
    let action = crate::plugins::StoreHandoff::parse(&action)
        .ok_or("That store action is not available.")?;
    launches.handoff_choices(&game_id, action).await
}
#[tauri::command]
pub async fn store_handoff(
    game_id: String,
    association_id: String,
    action: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<(), String> {
    let action = crate::plugins::StoreHandoff::parse(&action)
        .ok_or("That store action is not available.")?;
    launches.handoff(&game_id, &association_id, action).await
}
/// The game's own folder as it would be opened (Properties shows it), or nothing when there is none.
#[tauri::command]
pub async fn game_folder(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<Option<String>, String> {
    Ok(launches
        .folder(&game_id)
        .await
        .map(|folder| folder.to_string_lossy().into_owned()))
}
#[tauri::command]
pub async fn open_install_folder(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<(), String> {
    launches.open_install_folder(&game_id).await
}
/// Installed size for game details (OB2); None when unknown.
#[tauri::command]
pub async fn game_install_size(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<Option<crate::application::launch_service::InstallSize>, String> {
    launches.install_size(&game_id).await
}
/// This game's place among the played games by play time (OB2); None when not played.
#[tauri::command]
pub async fn game_playtime_rank(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<Option<serde_json::Value>, String> {
    Ok(launches
        .playtime_rank(&game_id)
        .await?
        .map(|(rank, played)| serde_json::json!({ "rank": rank, "played": played })))
}
/// What the store says about a game (B2): description, makers, release date and genres. Asked when
/// the game's page opens, never while a game runs; an Epic game uses the launcher's own catalog.
#[tauri::command]
pub async fn game_info(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    steam: State<'_, crate::application::steam_store::SteamStoreService>,
) -> Result<Option<crate::application::steam_store::GameInfo>, String> {
    let playing = launches
        .statuses()
        .await
        .iter()
        .any(|status| status.state == "running");
    steam.info(&game_id, !playing).await
}
/// The Steam page's trailers, screenshots, system requirements and languages (D101), for the game page's Overview.
/// Never asks Steam while a game runs.
#[tauri::command]
pub async fn game_overview(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    steam: State<'_, crate::application::steam_store::SteamStoreService>,
) -> Result<Option<crate::application::steam_overview::Overview>, String> {
    let playing = launches
        .statuses()
        .await
        .iter()
        .any(|status| status.state == "running");
    steam.overview(&game_id, !playing).await
}
/// How many people play the game right now on Steam (a Steam game, or one matched to it). Not asked while a game runs.
#[tauri::command]
pub async fn game_players(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    steam: State<'_, crate::application::steam_store::SteamStoreService>,
) -> Result<Option<u64>, String> {
    let playing = launches
        .statuses()
        .await
        .iter()
        .any(|status| status.state == "running");
    steam.players(&game_id, !playing).await
}
/// Steam reviews and news for one game's details (D30). Never asks Steam while a game runs.
#[tauri::command]
pub async fn game_extras(
    game_id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    steam: State<'_, crate::application::steam_store::SteamStoreService>,
) -> Result<crate::application::steam_store::GameExtras, String> {
    let playing = launches
        .statuses()
        .await
        .iter()
        .any(|status| status.state == "running");
    steam.extras(&game_id, !playing).await
}
#[tauri::command]
pub async fn open_steam_news(
    game_id: String,
    gid: String,
    steam: State<'_, crate::application::steam_store::SteamStoreService>,
) -> Result<(), String> {
    let link = steam.news_link(&game_id, &gid).await?;
    let url = reqwest::Url::parse(&link).map_err(|_| "That news post can't be opened.")?;
    crate::infrastructure::billing_browser::open(&url)
}
/// Whether Steam may be asked right now: never while a game runs.
async fn store_network(launches: &crate::application::launch_service::LaunchService) -> bool {
    !launches
        .statuses()
        .await
        .iter()
        .any(|status| status.state == "running")
}
#[tauri::command]
pub async fn stats_view(
    period: String,
    year: Option<i32>,
    stats: State<'_, crate::application::stats_service::StatsService>,
) -> Result<crate::application::stats_service::StatsView, String> {
    stats.stats(&period, year).await
}
#[tauri::command]
pub async fn disk_usage(
    fresh: bool,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    stats: State<'_, crate::application::stats_service::StatsService>,
) -> Result<crate::application::stats_service::DiskView, String> {
    stats.disk(&*launches, fresh).await
}
/// How big the picture cache is, and how much of it clearing would leave (the person's own images).
#[tauri::command]
pub async fn picture_cache_usage(
    pictures: State<'_, crate::application::picture_cache::PictureCache>,
) -> Result<crate::application::picture_cache::Usage, String> {
    pictures.usage().await
}
/// "Clear picture cache": covers and artwork are let go and come back by themselves; the person's own
/// images stay. Not while a game runs (the art workers rest then, so nothing would come back).
#[tauri::command]
pub async fn clear_picture_cache(
    launches: State<'_, crate::application::launch_service::LaunchService>,
    pictures: State<'_, crate::application::picture_cache::PictureCache>,
) -> Result<crate::application::picture_cache::Dropped, String> {
    if !store_network(&launches).await {
        return Err("Pictures can't be cleared while a game is running.".to_owned());
    }
    pictures.clear().await
}
#[tauri::command]
pub async fn store_browse(
    list: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<crate::application::store_service::StorePage, String> {
    let list = crate::application::store_service::Browse::parse(&list)
        .ok_or("That list isn't available.")?;
    store.browse(list, store_network(&launches).await).await
}
#[tauri::command]
pub async fn store_search(
    term: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<crate::application::store_service::StorePage, String> {
    store.search(&term, store_network(&launches).await).await
}
/// "View in store": the store's own page or search, in the browser (in TV mode a Steam game opens in
/// the Steam client). Nothing is bought here.
#[tauri::command]
pub async fn store_open(
    store: String,
    external_id: Option<String>,
    title: String,
    tv: Option<bool>,
) -> Result<(), String> {
    let url =
        crate::application::store_service::store_address(&store, external_id.as_deref(), &title)?;
    // TV mode (A5): a browser over the fullscreen screen cannot be used with a controller, so a Steam
    // game opens in the Steam client, which lands in Big Picture when it is running. When Steam cannot
    // be started the game's page opens in the browser as it does on the desktop.
    if tv.unwrap_or(false) && store == "steam" {
        if let Some(client) =
            crate::application::store_service::steam_client_address(external_id.as_deref())
        {
            if crate::infrastructure::billing_browser::open(&client).is_ok() {
                return Ok(());
            }
        }
    }
    crate::infrastructure::billing_browser::open(&url)
}
#[tauri::command]
pub async fn wishlist_page(
    launches: State<'_, crate::application::launch_service::LaunchService>,
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<crate::application::store_service::WishlistPage, String> {
    store.wishlist(store_network(&launches).await).await
}
#[tauri::command]
pub async fn wishlist_add(
    external_id: String,
    title: String,
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<String, String> {
    store.add(&external_id, &title).await
}
#[tauri::command]
pub async fn wishlist_remove(
    id: String,
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<(), String> {
    store.remove(&id).await
}
#[tauri::command]
pub async fn wishlist_count(
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<i64, String> {
    store.count().await
}
#[tauri::command]
pub async fn wishlist_notice_seen(
    store: State<'_, crate::application::store_service::StoreService>,
) -> Result<(), String> {
    store.notice_seen().await
}
#[tauri::command]
pub async fn launch_game(
    game_id: String,
    association_id: Option<String>,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<crate::application::launch_service::LaunchStatus, String> {
    launches.launch(&game_id, association_id.as_deref()).await
}
#[tauri::command]
pub async fn launch_statuses(
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<Vec<crate::application::launch_service::LaunchStatus>, String> {
    Ok(launches.statuses().await)
}
#[tauri::command]
pub async fn cancel_launch(
    id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<(), String> {
    launches.cancel(&id).await
}
/// Cancel while a game is still starting. True when its store may still open it.
#[tauri::command]
pub async fn cancel_game_start(
    id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<bool, String> {
    launches.cancel_start(&id).await
}
/// Asks a running game to close, as its own ✕ does.
#[tauri::command]
pub async fn close_game(
    id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<crate::application::launch_service::LaunchStatus, String> {
    launches.close(&id).await
}
/// "Keep playing": forgets that the game was asked to close.
#[tauri::command]
pub async fn keep_game_open(
    id: String,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<(), String> {
    launches.keep_open(&id).await
}
/// Ends a game that did not close by itself, after the person chose it.
#[tauri::command]
pub async fn force_close_game(
    id: String,
    confirmed: bool,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<(), String> {
    if !confirmed {
        return Err("Choose Force close first.".into());
    }
    launches.force_close(&id).await
}
#[tauri::command]
pub async fn game_playtime(
    game_id: String,
    store: State<'_, crate::persistence::playtime::PlaytimeStore>,
) -> Result<crate::persistence::playtime::PlaytimeView, String> {
    store.view(&game_id).await
}
#[tauri::command]
pub async fn correct_playtime(
    game_id: String,
    delta_ms: i64,
    reason: String,
    reverses_id: Option<String>,
    confirmed: bool,
    store: State<'_, crate::persistence::playtime::PlaytimeStore>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart before editing playtime.")?;
    store
        .correct(
            &game_id,
            delta_ms,
            &reason,
            reverses_id.as_deref(),
            confirmed,
        )
        .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPageDto {
    revision: u64,
    total: u64,
    unfiltered_total: u64,
    installed_total: u64,
    items: Vec<LibraryItemDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryItemDto {
    favorite: bool,
    collection_status: Option<String>,
    hidden: bool,
    cover_id: Option<String>,
    hero_id: Option<String>,
    logo_id: Option<String>,
    achievement_total: u64,
    achievement_unlocked: u64,
    achievement_source: Option<String>,
    preferred_source_id: Option<String>,
    last_played_at: Option<i64>,
    played_ms: i64,
    save_status: &'static str,
    id: String,
    title: String,
    sources: Vec<LibrarySourceDto>,
    installations: Vec<LibraryInstallationDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibrarySourceDto {
    game_source_id: String,
    external_id: String,
    source_instance_id: String,
    source_type_id: String,
    source_label: String,
    ownership: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryInstallationDto {
    game_source_id: String,
    location_key: String,
    state: &'static str,
    drive_away: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceScanStatusDto {
    run_id: String,
    source_instance_id: String,
    state: &'static str,
    completeness: &'static str,
    committed_observations: u64,
    committed_batches: u64,
    cancellation_requested: bool,
    error_code: Option<String>,
    error_message: Option<String>,
    last_completed_at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamSettingsStatusDto {
    state: &'static str,
    steam_id: Option<String>,
    message: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceDescriptorDto {
    source_instance_id: String,
    source_type_id: String,
    display_name: String,
    availability: &'static str,
    availability_message: Option<String>,
    library_scan: bool,
    configuration_fields: Vec<ConfigurationFieldDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConfigurationFieldDto {
    key: String,
    label: String,
    kind: &'static str,
    required: bool,
}

#[tauri::command]
pub async fn set_preferred_source(
    game_id: String,
    association_id: Option<String>,
    expected_revision: u64,
    identities: State<'_, crate::persistence::identity::IdentityStore>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing the library.")?;
    identities
        .preferred(&game_id, association_id.as_deref(), expected_revision)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn split_library_game(
    game_id: String,
    association_ids: Vec<String>,
    expected_revision: u64,
    confirmed: bool,
    identities: State<'_, crate::persistence::identity::IdentityStore>,
    scans: State<'_, ScanCoordinator>,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<String, String> {
    if !confirmed {
        return Err("Explicit confirmation is required to split a game.".into());
    }
    let _launch_guard = launches.maintenance_guard().await?;
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing the library.")?;
    identities
        .split(&game_id, association_ids, expected_revision)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn merge_library_games(
    game_ids: Vec<String>,
    expected_revision: u64,
    confirmed: bool,
    identities: State<'_, crate::persistence::identity::IdentityStore>,
    scans: State<'_, ScanCoordinator>,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<String, String> {
    if !confirmed {
        return Err("Explicit confirmation is required to merge games.".into());
    }
    let _launch_guard = launches.maintenance_guard().await?;
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing the library.")?;
    identities
        .merge(game_ids, expected_revision)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_library(
    offset: u64,
    limit: u32,
    filter: Option<String>,
    search: Option<String>,
    sort: Option<String>,
    installed_only: Option<bool>,
    library: State<'_, LibraryService>,
) -> Result<LibraryPageDto, String> {
    let invalid = || "The requested library page is invalid.".to_owned();
    let mut request = LibraryPageRequest::new(offset, limit)
        .and_then(|r| {
            r.filtered(
                filter.as_deref().unwrap_or("all"),
                search.as_deref().unwrap_or(""),
            )
        })
        .map_err(|_| invalid())?;
    // Without a sort, "Recently played" keeps its own order and every other list is by name.
    if sort.is_some() || installed_only.is_some() {
        let sort = match sort.as_deref() {
            Some(value) => LibrarySort::parse(value).ok_or_else(invalid)?,
            None => request.sort(),
        };
        request = request.arranged(sort, installed_only.unwrap_or(false));
    }
    library
        .library_page(request)
        .await
        .map(LibraryPageDto::from)
        .map_err(|_| "The library database could not be read.".to_owned())
}

#[tauri::command]
pub async fn library_revision(library: State<'_, LibraryService>) -> Result<u64, String> {
    library
        .revision()
        .await
        .map_err(|_| "The library revision could not be read.".to_owned())
}

#[tauri::command]
pub async fn source_scan_statuses(
    scans: State<'_, ScanCoordinator>,
) -> Result<Vec<SourceScanStatusDto>, String> {
    scans
        .latest_source_statuses()
        .await
        .map(|statuses| statuses.into_iter().map(Into::into).collect())
        .map_err(|_| "Source status could not be read.".to_owned())
}

#[tauri::command]
pub async fn source_descriptors(
    registry: State<'_, Arc<LibrarySourceRegistry>>,
) -> Result<Vec<SourceDescriptorDto>, String> {
    let mut output = Vec::with_capacity(registry.len());
    let checks: Vec<_> = registry
        .list()
        .map(|source| {
            let source = source.clone();
            let checked = source.clone();
            let task = tokio::spawn(async move {
                tokio::time::timeout(std::time::Duration::from_secs(5), checked.availability())
                    .await
            });
            (source, task)
        })
        .collect();
    for (source, task) in checks {
        let result = match task.await {
            Ok(Ok(result)) => result,
            _ => Err(crate::domain::SourceError::Unavailable {
                reason: "Availability check did not finish safely.".into(),
            }),
        };
        let (availability, availability_message) = match result {
            Ok(Availability::Available) => ("available", None),
            Ok(Availability::Degraded { reason }) => ("degraded", Some(reason)),
            Ok(Availability::RequiresConfiguration { .. }) => (
                "requiresConfiguration",
                Some("This source needs configuration before it can be refreshed.".to_owned()),
            ),
            Ok(Availability::Unavailable { reason }) => ("unavailable", Some(reason)),
            Err(_) => (
                "unavailable",
                Some("The source availability check failed.".to_owned()),
            ),
        };
        let descriptor = source.descriptor();
        output.push(SourceDescriptorDto {
            source_instance_id: source.instance_id().to_string(),
            source_type_id: descriptor.source_type_id.to_string(),
            display_name: descriptor.display_name.clone(),
            availability,
            availability_message,
            library_scan: descriptor.capabilities.library_scan,
            configuration_fields: descriptor
                .required_configuration
                .iter()
                .map(|field| ConfigurationFieldDto {
                    key: field.key.clone(),
                    label: field.label.clone(),
                    kind: match field.kind {
                        ConfigurationFieldKind::Text => "text",
                        ConfigurationFieldKind::Secret => "secret",
                    },
                    required: field.required,
                })
                .collect(),
        });
    }
    Ok(output)
}

#[tauri::command]
pub async fn source_scan_paths(
    source_instance_id: String,
    settings: State<'_, crate::application::SourcePathSettings>,
) -> Result<Vec<String>, String> {
    settings.paths(&source_instance_id).await
}

#[tauri::command]
pub async fn save_source_scan_paths(
    source_instance_id: String,
    paths: Vec<String>,
    settings: State<'_, crate::application::SourcePathSettings>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing source settings.")?;
    if scans
        .active_scans()
        .await
        .map_err(|_| "Scan status could not be read.")?
        .iter()
        .any(|s| s.source_instance_id.as_str() == source_instance_id)
    {
        return Err("Cancel this source's active scan before changing directories.".into());
    }
    settings.save(&source_instance_id, paths).await
}

#[tauri::command]
pub async fn start_source_scan(
    source_instance_id: String,
    scans: State<'_, ScanCoordinator>,
) -> Result<SourceScanStatusDto, String> {
    scans
        .start_scan(&SourceInstanceId::new(source_instance_id))
        .await
        .map(Into::into)
        .map_err(|error| match error {
            crate::application::ScanCoordinatorError::UnknownSource(_) => {
                "The requested source is not registered.".to_owned()
            }
            crate::application::ScanCoordinatorError::ActiveScanExists(_) => {
                "This source is already refreshing.".to_owned()
            }
            crate::application::ScanCoordinatorError::Paused => {
                "Source refresh is temporarily paused for recovery preparation.".to_owned()
            }
            _ => "The source refresh could not be started.".to_owned(),
        })
}

#[tauri::command]
pub async fn cancel_source_scan(
    run_id: String,
    scans: State<'_, ScanCoordinator>,
) -> Result<bool, String> {
    scans
        .cancel_scan(&ScanRunId::new(run_id))
        .await
        .map_err(|_| "The source refresh could not be cancelled.".to_owned())
}

#[tauri::command]
pub fn diagnostic_logs(
    cursor: Option<String>,
    limit: u32,
    reader: State<'_, DiagnosticsLogReader>,
) -> Result<DiagnosticLogPage, String> {
    reader
        .page(cursor.as_deref(), limit)
        .map_err(|_| "The diagnostic logs could not be read.".to_owned())
}

/// Shows SHADOW HUB's own log folder in File Explorer. The page passes no path.
#[tauri::command]
pub fn open_logs_folder(reader: State<'_, DiagnosticsLogReader>) -> Result<(), String> {
    let folder = reader.directory();
    if !folder.is_dir() {
        return Err(
            "The logs folder is not there yet. It appears once something is logged.".into(),
        );
    }
    crate::infrastructure::explorer::open_folder(folder)
}

#[tauri::command]
pub async fn export_library_snapshot(
    snapshots: State<'_, LibrarySnapshotService>,
) -> Result<String, String> {
    snapshots
        .export_json()
        .await
        .map_err(|_| "The library export could not be created.".to_owned())
}

/// "What will change" if this snapshot is restored, compared with this library. Writes nothing.
#[tauri::command]
pub async fn compare_library_snapshot(
    json: String,
    snapshots: State<'_, LibrarySnapshotService>,
) -> Result<crate::application::RestoreChanges, String> {
    snapshots.compare_json(&json).await.map_err(|_| {
        "This file isn't a SHADOW HUB library snapshot this version can read.".to_owned()
    })
}

#[tauri::command]
pub fn preview_library_snapshot(
    json: String,
    snapshots: State<'_, LibrarySnapshotService>,
) -> Result<SnapshotPreview, String> {
    snapshots
        .preview_json(&json)
        .map_err(|_| "The snapshot is invalid or unsupported.".to_owned())
}

#[tauri::command]
pub async fn restore_library_snapshot(
    json: String,
    confirmed: bool,
    restore: State<'_, LibraryRestoreService>,
    launches: State<'_, crate::application::launch_service::LaunchService>,
    metadata: State<'_, crate::application::metadata_service::MetadataService>,
    achievements: State<'_, crate::application::achievement_service::AchievementService>,
) -> Result<RestoreSchedule, String> {
    let _guard = launches.maintenance_guard().await?;
    metadata.cancel().await?;
    achievements.cancel_all().await;
    restore
        .schedule_restore(&json, confirmed)
        .await
        .map_err(|error| match error {
            crate::application::RestoreError::ConfirmationRequired => {
                "Explicit confirmation is required before restoring.".to_owned()
            }
            crate::application::RestoreError::ScansStillActive => {
                "Active source refreshes could not be stopped safely.".to_owned()
            }
            _ => "The library restore could not be prepared safely.".to_owned(),
        })
}

#[tauri::command]
pub fn steam_settings_status(settings: State<'_, SteamSettingsService>) -> SteamSettingsStatusDto {
    settings.status().into()
}

/// Saves the SteamID and Web API key after the same format checks as before, and asks Steam once whether
/// it accepts the key (Settings redesign). A key Steam refuses is not saved; when Steam cannot be reached
/// the key is saved unchecked. The key is never logged.
/// Asks Steam whether a SteamID and Web API key work, by reading that account's owned games once.
/// A private library still proves the key works.
pub(crate) async fn check_steam_key(
    steam_id: &str,
    api_key: &str,
) -> crate::application::provider_keys::KeyCheck {
    use crate::application::provider_keys::KeyCheck;
    let Ok(client) = crate::sources::steam::SteamOwnedGamesClient::new() else {
        return KeyCheck::Unreachable;
    };
    match client
        .fetch(&SourceInstanceId::new("steam-key-check"), steam_id, api_key)
        .await
    {
        Ok(_) | Err(crate::sources::steam::SteamApiError::InaccessibleLibrary) => {
            KeyCheck::Accepted
        }
        Err(crate::sources::steam::SteamApiError::Authentication) => KeyCheck::Refused,
        Err(_) => KeyCheck::Unreachable,
    }
}

#[tauri::command]
pub async fn save_steam_settings(
    steam_id: String,
    api_key: String,
    settings: State<'_, SteamSettingsService>,
    database: State<'_, crate::persistence::Database>,
) -> Result<SteamSettingsStatusDto, String> {
    settings
        .precheck(&steam_id, &api_key)
        .map_err(safe_settings_error)?;
    use crate::application::provider_keys::KeyCheck;
    let checked = match check_steam_key(&steam_id, &api_key).await {
        KeyCheck::Accepted => true,
        KeyCheck::Refused => {
            return Err("Steam didn't accept this key. Check it and try again.".into())
        }
        KeyCheck::Unreachable => false,
    };
    settings
        .save(&steam_id, &api_key)
        .map_err(safe_settings_error)?;
    crate::application::provider_keys::record(
        database.pool(),
        "steam",
        checked,
        crate::extensions::service::now(),
    )
    .await?;
    Ok(settings.status().into())
}

#[tauri::command]
pub async fn remove_steam_settings(
    settings: State<'_, SteamSettingsService>,
    database: State<'_, crate::persistence::Database>,
) -> Result<SteamSettingsStatusDto, String> {
    settings.remove().map_err(safe_settings_error)?;
    crate::application::provider_keys::forget(database.pool(), "steam").await?;
    Ok(settings.status().into())
}

impl From<LibraryPage> for LibraryPageDto {
    fn from(page: LibraryPage) -> Self {
        Self {
            revision: page.revision,
            total: page.total,
            unfiltered_total: page.unfiltered_total,
            installed_total: page.installed_total,
            items: page.items.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<LibraryItem> for LibraryItemDto {
    fn from(item: LibraryItem) -> Self {
        Self {
            favorite: item.favorite,
            collection_status: item.collection_status,
            hidden: item.hidden,
            cover_id: item.cover_id,
            hero_id: item.hero_id,
            logo_id: item.logo_id,
            achievement_total: item.achievement_total,
            achievement_unlocked: item.achievement_unlocked,
            achievement_source: item.achievement_source,
            preferred_source_id: item.preferred_source_id,
            last_played_at: item.last_played_at,
            played_ms: item.played_ms,
            save_status: item.save_status.as_str(),
            id: item.id.to_string(),
            title: item.title,
            sources: item.sources.into_iter().map(Into::into).collect(),
            installations: item.installations.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<LibrarySourceState> for LibrarySourceDto {
    fn from(source: LibrarySourceState) -> Self {
        Self {
            game_source_id: source.game_source_id,
            external_id: source.external_id,
            source_instance_id: source.source_instance_id.to_string(),
            source_type_id: source.source_type_id.to_string(),
            source_label: source.source_label,
            ownership: match source.ownership {
                crate::domain::OwnershipState::Owned => "owned",
                crate::domain::OwnershipState::Accessible => "accessible",
                crate::domain::OwnershipState::Unknown => "unknown",
            },
        }
    }
}

impl From<LibraryInstallation> for LibraryInstallationDto {
    fn from(installation: LibraryInstallation) -> Self {
        Self {
            game_source_id: installation.game_source_id,
            location_key: installation.location_key,
            drive_away: installation.drive_away,
            state: match installation.state {
                crate::domain::InstallationState::Installed => "installed",
                crate::domain::InstallationState::NotInstalled => "notInstalled",
                crate::domain::InstallationState::Unknown => "unknown",
            },
        }
    }
}

impl From<ScanProgress> for SourceScanStatusDto {
    fn from(status: ScanProgress) -> Self {
        let (error_code, error_message) = status
            .error
            .map(|error| (Some(error.code), Some(error.message)))
            .unwrap_or((None, None));
        Self {
            run_id: status.run_id.to_string(),
            source_instance_id: status.source_instance_id.to_string(),
            state: scan_state(status.state),
            completeness: completeness(status.completeness),
            committed_observations: status.committed_observations,
            committed_batches: status.committed_batches,
            cancellation_requested: status.cancellation_requested,
            error_code,
            error_message,
            last_completed_at: status.last_completed_at,
        }
    }
}

fn scan_state(state: ScanRunState) -> &'static str {
    match state {
        ScanRunState::Queued => "queued",
        ScanRunState::Running => "running",
        ScanRunState::Completed => "completed",
        ScanRunState::Partial => "partial",
        ScanRunState::Cancelled => "cancelled",
        ScanRunState::Failed => "failed",
        ScanRunState::Interrupted => "interrupted",
    }
}

fn completeness(value: ScopeCompleteness) -> &'static str {
    match value {
        ScopeCompleteness::Complete => "complete",
        ScopeCompleteness::Partial => "partial",
        ScopeCompleteness::Unavailable => "unavailable",
        ScopeCompleteness::Cancelled => "cancelled",
    }
}

impl From<SteamCredentialStatus> for SteamSettingsStatusDto {
    fn from(status: SteamCredentialStatus) -> Self {
        match status {
            SteamCredentialStatus::Unconfigured => Self {
                state: "unconfigured",
                steam_id: None,
                message: None,
            },
            SteamCredentialStatus::Configured { steam_id } => Self {
                state: "configured",
                steam_id: Some(steam_id),
                message: None,
            },
            SteamCredentialStatus::Unavailable { message } => Self {
                state: "unavailable",
                steam_id: None,
                message: Some(message),
            },
        }
    }
}

fn safe_settings_error(error: SteamSettingsError) -> String {
    match error {
        SteamSettingsError::InvalidSteamId
        | SteamSettingsError::InvalidApiKey
        | SteamSettingsError::AccountReplacementRequiresRemoval => error.to_string(),
        SteamSettingsError::Store(_) => {
            "Windows Credential Manager could not update the Steam settings.".to_owned()
        }
    }
}

#[tauri::command]
pub async fn library_counts(
    library: State<'_, LibraryService>,
) -> Result<crate::persistence::LibraryCounts, String> {
    library
        .counts()
        .await
        .map_err(|_| "Library counts could not be read.".to_owned())
}

#[tauri::command]
pub async fn list_collections(
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<Vec<crate::persistence::collections::UserCollection>, String> {
    collections.list().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_collection(
    name: String,
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<crate::persistence::collections::UserCollection, String> {
    collections.create(&name).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rename_collection(
    id: String,
    name: String,
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<crate::persistence::collections::UserCollection, String> {
    collections
        .rename(&id, &name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_collection(
    id: String,
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<(), String> {
    collections.delete(&id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn game_collection_ids(
    game_id: String,
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<Vec<String>, String> {
    collections
        .of_game(&game_id)
        .await
        .map_err(|_| "The game's collections could not be read.".to_owned())
}

#[tauri::command]
pub async fn add_to_collection(
    id: String,
    game_ids: Vec<String>,
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<crate::persistence::collections::UserCollection, String> {
    if game_ids.len() > 5_000 {
        return Err("Add at most 5,000 games at once.".into());
    }
    collections
        .add_games(&id, &game_ids)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_from_collection(
    id: String,
    game_ids: Vec<String>,
    collections: State<'_, crate::persistence::collections::CollectionStore>,
) -> Result<crate::persistence::collections::UserCollection, String> {
    if game_ids.len() > 5_000 {
        return Err("Remove at most 5,000 games at once.".into());
    }
    collections
        .remove_games(&id, &game_ids)
        .await
        .map_err(|e| e.to_string())
}
