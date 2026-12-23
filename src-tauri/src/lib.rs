use std::{path::PathBuf, sync::Arc};

use infrastructure::credentials::NativeCredentialStore;
use infrastructure::{diagnostics::Diagnostics, storage::StorageRuntime};
use persistence::Database;
use plugins::LibrarySourceRegistry;
use tauri::{WebviewUrl, WebviewWindowBuilder};
use thiserror::Error;

mod achievement_commands;
mod achievement_files_commands;
mod app_info;
mod appearance_commands;
pub mod application;
mod art_match_commands;
mod art_picker_commands;
pub mod cloud;
mod cloud_commands;
mod commands;
mod diagnostics_export;
mod display_commands;
pub mod domain;
pub mod edition;
mod emulation_commands;
pub mod events;
mod executable_commands;
mod extension_commands;
pub mod extensions;
pub mod infrastructure;
mod key_commands;
mod launch_prefs_commands;
mod launch_settings_commands;
mod local_achievement_commands;
pub mod local_achievements;
mod manual_commands;
mod metadata_commands;
pub mod persistence;
pub mod plugins;
mod profile_commands;
mod progress_commands;
pub mod providers;
mod retro_achievements_commands;
mod rpcs3_commands;
mod save_commands;
pub mod saves;
pub mod sources;
mod version_commands;
mod window_commands;
pub mod window_size;

#[derive(Debug, Error)]
pub enum StartupError {
    #[error(transparent)]
    Storage(#[from] infrastructure::storage::StorageError),
    #[error(transparent)]
    Diagnostics(#[from] infrastructure::diagnostics::DiagnosticsError),
    #[error(transparent)]
    Database(#[from] persistence::DatabaseError),
    #[error(transparent)]
    ScanCoordinator(#[from] application::ScanCoordinatorError),
    #[error(transparent)]
    Registry(#[from] plugins::RegistryError),
    #[error(transparent)]
    Recovery(#[from] infrastructure::recovery::RecoveryError),
    #[error("the restored database identity did not match the validated snapshot")]
    RestoredDatasetMismatch,
    #[error("playtime recovery failed: {0}")]
    Playtime(String),
    #[error("metadata initialization failed: {0}")]
    Metadata(String),
    #[error("the desktop shell failed to start: {0}")]
    Tauri(#[from] tauri::Error),
}

pub fn run() -> Result<(), StartupError> {
    let storage = StorageRuntime::initialize_current()?;
    let diagnostics = Diagnostics::install(&storage.paths().logs)?;
    let about = app_info::AppAbout::new(storage.mode(), storage.paths());
    let diagnostic_logs =
        infrastructure::diagnostics::DiagnosticsLogReader::new(storage.paths().logs.clone());
    let applied_restore = infrastructure::recovery::apply_pending(storage.paths())?;
    let database = match tauri::async_runtime::block_on(Database::initialize(storage.paths())) {
        Ok(database) => database,
        Err(error) => {
            if let Some(applied) = applied_restore {
                applied.rollback()?;
            }
            return Err(error.into());
        }
    };
    if let Some(applied) = applied_restore {
        let dataset_id = tauri::async_runtime::block_on(database.dataset_id())?;
        if dataset_id != applied.expected_dataset_id() {
            tauri::async_runtime::block_on(database.pool().close());
            applied.rollback()?;
            return Err(StartupError::RestoredDatasetMismatch);
        }
        applied.commit()?;
    }
    let dataset_id = tauri::async_runtime::block_on(database.dataset_id())?;
    let library = application::LibraryService::new(&database);
    let collections = persistence::collections::CollectionStore(database.pool().clone());
    let steam_store = application::steam_store::SteamStoreService::new(
        database.pool().clone(),
        Arc::new(application::steam_store::HttpSteamStore::new().map_err(StartupError::Metadata)?),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    )
    .with_epic_catalog(Arc::new(application::launcher_art::native_epic_catalog));
    let store_service = application::store_service::StoreService::new(
        database.pool().clone(),
        Arc::new(application::store_service::HttpStoreFeed::new().map_err(StartupError::Metadata)?),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    );
    let stats_service = application::stats_service::StatsService::new(
        database.pool().clone(),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
        storage.paths().root.clone(),
    );
    let version_notice = application::version_notice::VersionNotice::new(
        database.pool().clone(),
        env!("CARGO_PKG_VERSION"),
        application::version_notice::Addresses::built_in(),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    )
    .map_err(StartupError::Metadata)?;
    let snapshots = application::LibrarySnapshotService::new(&database);
    let identities = persistence::identity::IdentityStore::new(database.pool().clone());
    let steam_settings =
        application::SteamSettingsService::new(Arc::new(NativeCredentialStore), &dataset_id);
    // What Steam's public store says about the apps a person played, so games played but not installed
    // are listed as "Not installed".
    let steam_catalog = Arc::new(
        application::steam_catalog::HttpSteamCatalog::new(
            database.pool().clone(),
            Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
        )
        .map_err(StartupError::Metadata)?,
    );
    let steam_source: Arc<dyn plugins::LibrarySource> = Arc::new(
        sources::steam::SteamSource::new(Arc::new(steam_settings.clone()))
            .with_catalog(steam_catalog.clone()),
    );
    let steam_instance = steam_source.instance_id().clone();
    let emulation_source = Arc::new(
        tauri::async_runtime::block_on(sources::emulation::EmulationSource::load(
            database.pool().clone(),
        ))
        .map_err(StartupError::Metadata)?,
    );
    let extensions = extensions::service::ExtensionService::new(
        database.pool().clone(),
        storage.real_root(),
        std::env::current_exe()
            .map_err(infrastructure::storage::StorageError::CurrentExecutable)?,
    );
    let extension_adapters: Vec<_> = tauri::async_runtime::block_on(extensions.list())
        .unwrap_or_else(|_| {
            tracing::warn!(
                event = "extensions_unavailable",
                "Continuing without extensions"
            );
            vec![]
        })
        .iter()
        .filter_map(|record| {
            extensions::adapters::Adapter::new(extensions.clone(), record)
                .map_err(|_| {
                    tracing::warn!(
                        event = "extension_invalid",
                        "Invalid extension skipped during composition"
                    );
                })
                .ok()
        })
        .collect();
    let mut source_list: Vec<Arc<dyn plugins::LibrarySource>> = vec![
        steam_source,
        Arc::new(sources::gog::GogSource::native()),
        Arc::new(sources::epic::EpicSource::native()),
        Arc::new(sources::ea::EaSource::native()),
        Arc::new(sources::ubisoft::UbisoftSource::new(Arc::new(
            sources::local_support::NativeRegistry,
        ))),
        Arc::new(sources::battle_net::BattleNetSource::native()),
        Arc::new(sources::folder::FolderSource::with_database(
            database.pool().clone(),
        )),
        emulation_source.clone(),
        Arc::new(tauri::async_runtime::block_on(
            sources::ps3::library::Rpcs3Source::load(database.pool().clone()),
        )),
        Arc::new(sources::manual::ManualSource::new(database.pool().clone())),
    ];
    source_list.extend(
        extension_adapters
            .iter()
            .filter(|a| {
                a.manifest
                    .capabilities
                    .contains(&extensions::manifest::Capability::LibrarySource)
            })
            .map(|a| Arc::new(a.clone()) as Arc<dyn plugins::LibrarySource>),
    );
    let sources = Arc::new(LibrarySourceRegistry::new(source_list)?);
    let source_paths =
        application::SourcePathSettings::new(database.pool().clone(), sources.clone());
    let scans = tauri::async_runtime::block_on(application::ScanCoordinator::initialize(
        &database,
        sources.clone(),
        library.clone(),
        application::ScanCoordinatorConfig::default(),
    ))?;
    let restore =
        application::LibraryRestoreService::new(&database, storage.paths().clone(), scans.clone());
    let webview_data = storage.paths().webview.clone();
    let window_size_root = storage.paths().root.clone();
    let display_preferences = tauri::async_runtime::block_on(
        application::couch_settings::CouchSettings::load(database.pool()),
    )
    .map_err(|_| StartupError::Metadata("Display preferences unavailable.".into()))?;
    let fullscreen = !std::env::args_os().any(|arg| arg == "--desktop")
        && (display_preferences.startup_fullscreen
            || std::env::args_os().any(|arg| arg == "--fullscreen"));
    let playtime = persistence::playtime::PlaytimeStore(database.pool().clone());
    let launches = tauri::async_runtime::block_on(application::launch_service::LaunchService::new(
        database.pool().clone(),
        sources.clone(),
        Arc::new(infrastructure::launch::NativeLauncher),
        Arc::new(infrastructure::launch::NativeProcesses),
        scans.clone(),
    ))
    .map_err(StartupError::Playtime)?;
    // Whether each installed game is still on this PC: at start, when the window is used again, after a scan
    // and when Play is pressed.
    let install_check = application::install_check::InstallCheck::new(
        database.pool().clone(),
        sources.clone(),
        Arc::new(infrastructure::volumes::NativeVolumes),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    );
    scans.check_after_scans(install_check.clone());
    let launches = launches.with_install_check(install_check.clone());
    install_check.request();
    tauri::async_runtime::spawn(install_check.clone().run(scans.clone()));
    tauri::async_runtime::block_on(async {
        let _watcher = launches.supervise();
    });
    let shutdown_launches = launches.clone();
    let metadata_settings =
        providers::settings::ProviderSettings::new(Arc::new(NativeCredentialStore), &dataset_id);
    // The artwork picker's SteamGridDB tab, with the same saved key (Round 3C).
    let sgdb_browser = application::sgdb_browser::SgdbBrowser::new(metadata_settings.clone())
        .map_err(StartupError::Metadata)?;
    // The artwork picker's Store tab: Epic's local catalog and GOG's public product images.
    let store_art = application::store_art::StoreArt::new(Arc::new(
        application::launcher_art::native_epic_catalog,
    ))
    .map_err(StartupError::Metadata)?;
    // The artwork picker's Web tab (a search the person starts).
    let web_images = application::web_images::WebImages::new().map_err(StartupError::Metadata)?;
    let mut metadata_providers: Vec<Arc<dyn plugins::MetadataProvider>> = vec![
        Arc::new(
            providers::igdb::Igdb::new(metadata_settings.clone())
                .map_err(|e| StartupError::Metadata(e.to_string()))?,
        ),
        Arc::new(
            providers::steamgriddb::SteamGridDb::new(metadata_settings.clone())
                .map_err(|e| StartupError::Metadata(e.to_string()))?,
        ),
    ];
    metadata_providers.extend(
        extension_adapters
            .iter()
            .filter(|a| {
                a.manifest
                    .capabilities
                    .contains(&extensions::manifest::Capability::MetadataProvider)
            })
            .map(|a| Arc::new(a.clone()) as Arc<dyn plugins::MetadataProvider>),
    );
    let metadata_registry = Arc::new(plugins::MetadataProviderRegistry::new(metadata_providers)?);
    let cache = infrastructure::artwork::ArtworkCache::new(&storage.paths().root)
        .map_err(StartupError::Metadata)?;
    // Games added by the user, and uninstalling games no store manages.
    let manual_games = application::manual_games::ManualGames::new(
        database.pool().clone(),
        cache.clone(),
        scans.clone(),
        vec![
            Arc::new(sources::local_support::NativeRegistry),
            Arc::new(sources::local_support::NativeUserRegistry),
        ],
        std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows")),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    );
    // Steam's own art for Steam games with none yet: low priority, paused while a game runs.
    let steam_art = application::steam_art::SteamArtService::new(
        database.pool().clone(),
        cache.clone(),
        Arc::new(|| {
            sources::steam::LocalSteamScanner::default()
                .resolve_root()
                .ok()
        }),
        true,
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    );
    tauri::async_runtime::spawn(steam_art.clone().run(
        launches.clone(),
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
    ));
    // The picture cache: its size for Settings › Disk space, the one-time tidy of pictures the old cache
    // enlarged, and putting back any picture whose file went missing. Rests while a game runs.
    let achievements_wake = Arc::new(tokio::sync::Notify::new());
    let picture_cache = application::picture_cache::PictureCache::new(
        database.pool().clone(),
        cache.clone(),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    )
    .with_steam_art(steam_art.clone())
    .with_achievements(achievements_wake.clone());
    let upkeep = picture_cache.clone();
    let upkeep_launches = launches.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(6)).await;
        loop {
            let running = upkeep_launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            if !running {
                match upkeep.tidy_enlarged().await {
                    Ok(Some(dropped)) => tracing::info!(
                        event = "pictures_tidied",
                        pictures = dropped.pictures,
                        bytes = dropped.bytes,
                        "Enlarged pictures were let go to be fetched again at their own size"
                    ),
                    Ok(None) => {}
                    Err(error) => {
                        tracing::warn!(event = "pictures_tidy_failed", message = %error, "Picture tidy skipped")
                    }
                }
                match upkeep.repair().await {
                    Ok(restored) if restored > 0 => tracing::info!(
                        event = "pictures_restored",
                        pictures = restored,
                        "Missing pictures were downloaded again"
                    ),
                    Ok(_) => {}
                    Err(error) => {
                        tracing::warn!(event = "pictures_repair_failed", message = %error, "Picture repair skipped")
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(300)).await;
        }
    });
    // Steam's own play figures for the Steam games already in the library: a few seconds after start,
    // every ten minutes, and again after a game closes. A refresh of the library is not needed.
    tauri::async_runtime::spawn(
        application::steam_play::SteamPlayRefresh::new(
            database.pool().clone(),
            Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
        )
        .run(
            launches.clone(),
            Arc::new(std::sync::atomic::AtomicBool::new(false)),
        ),
    );
    // Games played on Steam but not installed: found a few seconds after start (no refresh needed), then
    // every ten minutes, through the scan coordinator. Nothing is asked while a game runs.
    tauri::async_runtime::spawn(
        application::steam_played::SteamPlayedGames::new(
            database.pool().clone(),
            steam_catalog.clone(),
            scans.clone(),
            steam_instance,
            Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
        )
        .run(
            launches.clone(),
            Arc::new(std::sync::atomic::AtomicBool::new(false)),
        ),
    );
    // The person's own profile: local to this PC, never uploaded.
    let profile_service = application::profile_service::ProfileService::new(
        database.pool().clone(),
        cache.clone(),
        stats_service.clone(),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    );
    let media_editor =
        application::media_editor::MediaEditor::new(database.pool().clone(), cache.clone());
    // The programs a folder game could start, and the one picked (D80).
    let executables = application::executables::ExecutableService::new(database.pool().clone());
    // The launch animation, its sound and whether the first-launch intro was seen (D104).
    let launch_prefs = application::launch_prefs::LaunchPrefsService::new(database.pool().clone());
    // What the person thinks of each game and how far they got (D99).
    let progress = application::progress::ProgressService::new(database.pool().clone());
    // How each game is started: added words, start folder, administrator, tray (D97).
    let launch_settings =
        application::launch_settings::LaunchSettingsService::new(database.pool().clone());
    // Art for Epic and GOG games from what each launcher itself keeps (D55): paused while a game runs.
    let launcher_art = application::launcher_art::LauncherArtService::new(
        database.pool().clone(),
        cache.clone(),
        Arc::new(application::launcher_art::native_epic_catalog),
        Arc::new(application::launcher_art::native_gog_webcache),
        true,
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    )
    .with_steam(Arc::new(
        application::store_service::HttpStoreFeed::new().map_err(StartupError::Metadata)?,
    ));
    tauri::async_runtime::spawn(launcher_art.run(
        launches.clone(),
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
    ));
    // Art for games no store manages (added by hand or found by a folder scan), looked up by title on
    // Steam's public store (D81): once for the games that already have none, then for each new game.
    let title_art = application::title_art::TitleArtService::new(
        database.pool().clone(),
        Arc::new(application::store_service::HttpStoreFeed::new().map_err(StartupError::Metadata)?),
        Arc::new(cache.clone()),
        Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
    )
    .with_years(Arc::new(steam_store.clone()));
    tauri::async_runtime::spawn(title_art.clone().run(
        launches.clone(),
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
    ));
    // B2: Steam's own description, makers, release and genres for every Steam game, asked for slowly
    // (one game every few seconds through the shared gate) and never while a game runs. A game's page
    // asks at once for itself.
    let info_store = steam_store.clone();
    let info_launches = launches.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(90)).await;
        loop {
            let running = info_launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            let worked = !running && info_store.backfill_one().await;
            tokio::time::sleep(std::time::Duration::from_secs(if worked { 4 } else { 600 })).await;
        }
    });
    let metadata =
        tauri::async_runtime::block_on(application::metadata_service::MetadataService::new(
            persistence::metadata::MetadataStore(database.pool().clone()),
            cache.clone(),
            metadata_registry,
            scans.clone(),
        ))
        .map_err(StartupError::Metadata)?;
    let local_engine = local_achievements::service::LocalEngine::new(database.pool().clone());
    // Steam's achievements from this PC's own Steam files need no key: first, so it is the automatic
    // choice for Steam games; the key-based provider stays as the other choice.
    let achievement_launches = launches.clone();
    let mut achievement_providers: Vec<Arc<dyn plugins::AchievementProvider>> = vec![
        Arc::new(
            providers::steam_local_achievements::SteamLocalAchievementProvider::new(
                database.pool().clone(),
                sources::steam::LocalSteamScanner::default(),
                infrastructure::region::user_steam_language(),
                Arc::new(move || {
                    let launches = achievement_launches.clone();
                    Box::pin(async move {
                        launches
                            .statuses()
                            .await
                            .iter()
                            .any(|status| status.state == "running")
                    })
                }),
                Arc::new(|| persistence::playtime::now_ms().unwrap_or(0)),
            )
            .map(|provider| provider.with_steam_settings(steam_settings.clone()))
            .map_err(|error| StartupError::Metadata(error.to_string()))?,
        ),
        // With a Steam key it is the main list (Round 3A); same language as the local files.
        Arc::new(
            providers::steam_achievements::SteamAchievementProvider::new(
                steam_settings.clone(),
                infrastructure::region::user_steam_language(),
            )
            .map_err(|error| StartupError::Metadata(error.to_string()))?,
        ),
        Arc::new(
            tauri::async_runtime::block_on(
                providers::local_achievements::LocalAchievementProvider::load(
                    database.pool().clone(),
                ),
            )
            .map_err(|error| StartupError::Metadata(error.to_string()))?,
        ),
    ];
    // Without a key: Steam's public lists through our Cloud, in builds that name it.
    let mut public_list = None;
    if let Some(endpoint) = providers::steam_public_list::endpoint() {
        match providers::steam_public_list::SteamPublicListProvider::new(
            &endpoint,
            infrastructure::region::user_steam_language(),
        ) {
            Ok(provider) => {
                let provider = Arc::new(provider);
                public_list = Some(provider.clone());
                achievement_providers.push(provider);
            }
            Err(_) => tracing::warn!(
                event = "public_list_address_refused",
                "The Cloud address for achievement lists is not usable; lists need a Steam key"
            ),
        }
    }
    // A PS3 game's own trophies, read from RPCS3's folders on this PC.
    achievement_providers.push(Arc::new(sources::ps3::provider::Rpcs3TrophyProvider::new(
        database.pool().clone(),
    )));
    // An emulator game's RetroAchievements set, with the person's own username and key.
    let retro_achievements = Arc::new(
        providers::retroachievements::RetroAchievementsProvider::new(
            database.pool().clone(),
            metadata_settings.clone(),
            Arc::new(
                providers::retroachievements::api::RaApi::new().map_err(|_| {
                    StartupError::Metadata("RetroAchievements could not be set up.".into())
                })?,
            ),
        )
        .with_artwork(cache.clone()),
    );
    achievement_providers.push(retro_achievements.clone());
    achievement_providers.extend(
        tauri::async_runtime::block_on(local_engine.providers()).unwrap_or_else(|_| vec![]),
    );
    achievement_providers.extend(
        extension_adapters
            .iter()
            .filter(|a| {
                a.manifest
                    .capabilities
                    .contains(&extensions::manifest::Capability::AchievementProvider)
            })
            .map(|a| Arc::new(a.clone()) as Arc<dyn plugins::AchievementProvider>),
    );
    // Local achievement files on this PC (read only), added to the list each game shows.
    let achievement_files = Arc::new(
        tauri::async_runtime::block_on(
            providers::achievement_files::AchievementFilesProvider::new(
                database.pool().clone(),
                public_list,
            ),
        )
        .map_err(StartupError::Metadata)?,
    );
    achievement_providers.push(achievement_files.clone());
    let profile_service = profile_service.with_overlay_lists(
        achievement_providers
            .iter()
            .filter(|provider| provider.overlays_list())
            .map(|provider| provider.id().as_str().to_owned())
            .collect(),
    );
    let achievement_registry = Arc::new(plugins::AchievementProviderRegistry::new(
        achievement_providers,
    )?);
    let icon_launches = launches.clone();
    let full_games = steam_store.clone();
    let achievements =
        tauri::async_runtime::block_on(application::achievement_service::AchievementService::new(
            persistence::achievements::AchievementStore::new(database.pool().clone()),
            metadata.cache.clone(),
            achievement_registry,
        ))
        .map_err(StartupError::Metadata)?
        // Achievement icons wait while a game runs.
        .with_game_running(Arc::new(move || {
            let launches = icon_launches.clone();
            Box::pin(async move {
                launches
                    .statuses()
                    .await
                    .iter()
                    .any(|status| status.state == "running")
            })
        }))
        .with_full_game(Arc::new(move |app_id| {
            let steam = full_games.clone();
            Box::pin(async move { steam.learn_full_game(&app_id.to_string()).await })
        }));
    // Local achievement files: read once a little after start (only games that have one), never while a
    // game runs. Later reads come with Refresh and after a play session.
    let files_achievements = achievements.clone();
    let files_provider = achievement_files.clone();
    let files_launches = launches.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        loop {
            let running = files_launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            if !running {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
        achievement_files_commands::read_all(&files_provider, &files_achievements).await;
    });
    // Steam's achievements for every Steam game, from this PC's own Steam files, slowly and never while
    // a game runs: a few seconds after start, one game at a time, each looked at again after six hours.
    let background_achievements = achievements.clone();
    let background_launches = launches.clone();
    let background_pool = database.pool().clone();
    let background_wake = achievements_wake.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        loop {
            let running = background_launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            let worked = !running
                && background_achievements
                    .refresh_next_steam_game(
                        &background_pool,
                        providers::steam_local_achievements::PROVIDER_ID,
                        6 * 3_600_000,
                    )
                    .await;
            // Idle: wakes at once when pictures were let go, else looks again in ten minutes.
            let wait = std::time::Duration::from_secs(if worked { 2 } else { 600 });
            let _ = tokio::time::timeout(wait, background_wake.notified()).await;
        }
    });
    // With a Steam key, the key-based list too: slower (each game at most once a day), one game at a
    // time, never while a game runs, and backing off when Steam rate-limits.
    let keyed_achievements = achievements.clone();
    let keyed_launches = launches.clone();
    let keyed_pool = database.pool().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(90)).await;
        let mut backoff = 15 * 60;
        loop {
            let running = keyed_launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            let pass = if running {
                application::achievement_service::KeyedPass::Idle
            } else {
                keyed_achievements
                    .refresh_next_keyed(&keyed_pool, 24 * 3_600_000)
                    .await
            };
            let wait = match pass {
                application::achievement_service::KeyedPass::Worked => {
                    backoff = 15 * 60;
                    10
                }
                application::achievement_service::KeyedPass::Idle => 30 * 60,
                application::achievement_service::KeyedPass::RateLimited => {
                    tracing::info!(
                        event = "achievement_keyed_backoff",
                        seconds = backoff,
                        "Steam rate-limited the achievement refresh; waiting"
                    );
                    let wait = backoff;
                    backoff = (backoff * 2).min(6 * 3600);
                    wait
                }
            };
            tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
        }
    });
    let mut completed_sessions = launches.subscribe_completed_sessions();
    let saves = saves::service::SaveEngine::new(database.pool().clone(), storage.real_root())
        .with_runtime(launches.clone(), scans.clone())
        .with_discoveries(vec![Arc::new(
            sources::steam::save_locations::SteamSaveDiscovery::this_pc(),
        )]);
    let shutdown_saves = saves.clone();
    let cloud = cloud::service::CloudService::new(
        database.pool().clone(),
        saves.clone(),
        storage.real_root(),
        Arc::new(NativeCredentialStore),
    )
    .with_metadata(metadata.clone())
    .with_edition(edition::Edition::current());
    let shutdown_cloud = cloud.clone();
    let cloud_worker = cloud.clone();
    tauri::async_runtime::spawn(async move {
        if cloud_worker.recover_jobs().await.is_err() {
            tracing::warn!(
                event = "cloud_queue_recovery_failed",
                "Cloud queue unavailable; local saves remain available"
            );
            return;
        }
        loop {
            if cloud_worker.run_one().await.is_err() {
                tracing::warn!(
                    event = "cloud_queue_failed",
                    "Cloud queue needs attention; local saves remain available"
                );
            }
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        }
    });
    tauri::async_runtime::spawn(cloud::library::job::run_scheduler(cloud.clone()));
    let cloud_events = cloud.clone();
    let save_events = saves.clone();
    let (save_sender, mut save_receiver) = tokio::sync::mpsc::channel::<String>(16);
    tauri::async_runtime::spawn(async move {
        while let Some(game) = save_receiver.recv().await {
            let mut games = std::collections::BTreeSet::from([game]);
            for _ in 0..15 {
                if let Ok(game) = save_receiver.try_recv() {
                    games.insert(game);
                } else {
                    break;
                }
            }
            for game in games {
                if save_events.post_session(&game).await.is_err() {
                    tracing::warn!(event="save_post_session_failed",game_id=%game,"Automatic save backup unavailable; review local save status");
                }
                // Network work is performed independently by the bounded Cloud queue.
                if cloud_events.queue_game(&game).await.is_err() {
                    tracing::warn!(
                        event = "cloud_auto_queue_failed",
                        "Cloud backup unavailable; local backup result is unchanged"
                    );
                }
            }
        }
    });
    let extension_events = tauri::async_runtime::block_on(async {
        extensions::events::ExtensionEvents::start(
            extensions.clone(),
            persistence::achievements::AchievementStore::new(database.pool().clone()),
            extension_adapters,
        )
    });
    extension_events.publish(extensions::events::Event::ApplicationStarted);
    let session_events = extension_events.clone();
    let exit_achievements = achievements.clone();
    let local_events = local_engine.clone();
    let (local_sender, mut local_receiver) = tokio::sync::mpsc::channel::<String>(16);
    tauri::async_runtime::spawn(async move {
        while let Some(game) = local_receiver.recv().await {
            // Coalesce an already queued burst without growing another queue.
            let mut games = std::collections::BTreeSet::from([game]);
            for _ in 0..15 {
                if let Ok(game) = local_receiver.try_recv() {
                    games.insert(game);
                } else {
                    break;
                }
            }
            for game in games {
                local_events.refresh_game(&game).await;
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        loop {
            match completed_sessions.recv().await {
                Ok(game_id) => {
                    if save_sender.try_send(game_id.clone()).is_err() {
                        tracing::warn!(
                            event = "save_queue_full",
                            "Automatic save backup queue full; manual backup remains available"
                        );
                    }
                    let _ = local_sender.try_send(game_id.clone());
                    session_events
                        .publish(extensions::events::Event::SessionCompleted(game_id.clone()));
                    exit_achievements.schedule_refresh(game_id);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    let shutdown_achievements = achievements.clone();
    let shutdown_metadata = metadata.clone();
    let shutdown_extensions = extensions.clone();
    let shutdown_local = local_engine.clone();
    let appearance = application::appearance_service::AppearanceService::new(
        database.pool().clone(),
        &storage.paths().root,
    )
    .map_err(StartupError::Metadata)?;
    let emulation =
        sources::emulation::EmulationService::new(database.pool().clone(), emulation_source);

    tracing::info!(
        event = "application_starting",
        storage_mode = %storage.mode(),
        data_root = %storage.paths().root.display(),
        "SHADOW HUB is starting"
    );

    let app = tauri::Builder::default()
        .manage(display_commands::DisplayRuntime::default())
        .manage(database)
        .manage(library)
        .manage(collections)
        .manage(steam_store)
        .manage(store_service)
        .manage(stats_service)
        .manage(snapshots)
        .manage(identities)
        .manage(restore)
        .manage(scans)
        .manage(steam_settings)
        .manage(sources)
        .manage(diagnostic_logs)
        .manage(diagnostics_export::ExportStaging::default())
        .manage(about)
        .manage(version_notice)
        .manage(source_paths)
        .manage(playtime)
        .manage(launches)
        .manage(launch_settings)
        .manage(progress)
        .manage(launch_prefs)
        .manage(metadata)
        .manage(achievements)
        .manage(achievement_files)
        .manage(metadata_settings)
        .manage(retro_achievements)
        .manage(appearance)
        .manage(emulation)
        .manage(extensions)
        .manage(local_engine)
        .manage(saves)
        .manage(cloud)
        .manage(steam_art)
        .manage(media_editor)
        .manage(sgdb_browser)
        .manage(store_art)
        .manage(web_images)
        .manage(executables)
        .manage(title_art)
        .manage(picture_cache)
        .manage(profile_service)
        .manage(manual_games)
        .invoke_handler(tauri::generate_handler![
            cloud_commands::auth_state,
            cloud_commands::auth_action,
            cloud_commands::cloud_view,
            cloud_commands::cloud_library_status,
            cloud_commands::cloud_library_enable,
            cloud_commands::cloud_library_sync,
            cloud_commands::cloud_library_undo,
            cloud_commands::cloud_library_remote_games,
            cloud_commands::cloud_billing_read,
            cloud_commands::cloud_billing_action,
            cloud_commands::cloud_status,
            cloud_commands::cloud_devices,
            cloud_commands::cloud_profiles,
            cloud_commands::cloud_history,
            cloud_commands::cloud_pins,
            cloud_commands::cloud_pin_create,
            cloud_commands::cloud_pin_rename,
            cloud_commands::cloud_pin_delete,
            cloud_commands::cloud_pin_restore,
            cloud_commands::cloud_restore_at_preview,
            cloud_commands::cloud_restore_at,
            cloud_commands::cloud_inspect,
            cloud_commands::cloud_setup_recovery,
            cloud_commands::cloud_unlock,
            cloud_commands::cloud_action,
            save_commands::save_view,
            save_commands::save_profile_create,
            save_commands::save_profile_configure,
            save_commands::save_settings,
            save_commands::save_inspect,
            save_commands::save_backup,
            save_commands::save_restore,
            save_commands::save_recover,
            save_commands::save_restore_at_preview,
            save_commands::save_restore_at,
            save_commands::save_open_folder,
            save_commands::save_missing_roots,
            save_commands::save_restore_batches,
            save_commands::save_restore_batch_undo,
            save_commands::save_manifest,
            save_commands::save_verify,
            save_commands::save_pin,
            save_commands::save_discover,
            save_commands::save_suggestions,
            save_commands::save_suggestions_approve,
            save_commands::save_suggestions_later,
            local_achievement_commands::local_achievement_view,
            local_achievement_commands::local_unlock_explanation,
            local_achievement_commands::local_custom_create,
            local_achievement_commands::local_pack_install,
            local_achievement_commands::local_pack_bind,
            local_achievement_commands::local_file_configure,
            local_achievement_commands::local_pack_remove,
            local_achievement_commands::local_evaluate,
            local_achievement_commands::local_manual_unlock,
            extension_commands::extension_list,
            extension_commands::extension_install,
            extension_commands::extension_configure,
            extension_commands::extension_remove,
            extension_commands::extension_cancel,
            extension_commands::extension_game_actions,
            extension_commands::extension_game_action,
            metadata_commands::metadata_providers,
            display_commands::display_state,
            display_commands::save_couch_settings,
            display_commands::ui_preferences,
            display_commands::save_ui_preferences,
            display_commands::onboarding_state,
            display_commands::set_onboarding_state,
            display_commands::developer_options,
            display_commands::set_developer_options,
            display_commands::set_couch_fullscreen,
            achievement_commands::achievement_details,
            achievement_commands::set_achievement_provider,
            achievement_commands::refresh_achievements,
            achievement_commands::cancel_achievement_refresh,
            achievement_commands::correct_local_achievement,
            achievement_commands::achievement_icon_bytes,
            achievement_commands::achievement_take_unlocks,
            achievement_commands::achievement_tick,
            achievement_commands::achievement_custom_create,
            achievement_commands::achievement_custom_update,
            achievement_commands::achievement_custom_delete,
            achievement_commands::achievement_custom_reorder,
            achievement_commands::achievement_custom_icon_from_file,
            achievement_commands::achievement_steam_accounts,
            achievement_commands::set_achievement_steam_account,
            appearance_commands::appearance_state,
            appearance_commands::update_appearance,
            appearance_commands::restore_appearance_defaults,
            appearance_commands::set_detail_pane_open,
            appearance_commands::set_library_view,
            window_commands::window_minimize,
            window_commands::window_toggle_maximize,
            window_commands::window_is_maximized,
            window_commands::window_close,
            window_commands::window_start_drag,
            window_commands::window_hide_to_tray,
            window_commands::window_restore_from_tray,
            launch_settings_commands::launch_settings_get,
            launch_settings_commands::launch_settings_save,
            launch_prefs_commands::launch_prefs_get,
            launch_prefs_commands::launch_prefs_save,
            launch_prefs_commands::launch_intro_seen,
            launch_prefs_commands::launch_context,
            launch_prefs_commands::picture_trace,
            progress_commands::progress_get,
            progress_commands::progress_save,
            progress_commands::progress_clear,
            progress_commands::progress_shelves,
            progress_commands::progress_first_play,
            progress_commands::progress_set_first_play,
            window_commands::window_set_backdrop,
            window_commands::wallpaper_tint,
            art_match_commands::art_match_candidates,
            art_match_commands::art_match_search,
            art_match_commands::art_match_link,
            art_picker_commands::art_picker_candidates,
            art_picker_commands::art_picker_apply_url,
            art_picker_commands::art_picker_preview,
            art_picker_commands::art_picker_store,
            art_picker_commands::sgdb_choose_game,
            art_picker_commands::sgdb_game_art,
            art_picker_commands::web_image_search,
            art_picker_commands::web_image_thumbnail,
            art_picker_commands::web_image_preview,
            art_picker_commands::web_image_apply,
            art_picker_commands::web_image_open_search,
            art_picker_commands::art_picker_apply_bytes,
            art_picker_commands::sgdb_start,
            art_picker_commands::sgdb_search,
            art_picker_commands::sgdb_open_api_page,
            art_picker_commands::sgdb_save_key,
            art_picker_commands::sgdb_remove_key,
            art_picker_commands::sgdb_images,
            art_picker_commands::sgdb_apply,
            art_picker_commands::artwork_credits,
            art_picker_commands::artwork_in_use,
            art_picker_commands::artwork_variant_bytes,
            art_picker_commands::artwork_variant_games,
            art_picker_commands::artwork_large_icons,
            art_picker_commands::artwork_animated_bytes,
            art_picker_commands::artwork_preferences,
            art_picker_commands::set_artwork_preferences,
            art_match_commands::store_match_status,
            art_match_commands::art_match_set_skipped,
            art_match_commands::art_match_open_store_page,
            art_match_commands::open_epic_store_search,
            rpcs3_commands::rpcs3_status,
            achievement_files_commands::achievement_files_status,
            achievement_files_commands::achievement_files_set_enabled,
            achievement_files_commands::achievement_files_add_folder,
            achievement_files_commands::achievement_files_remove_folder,
            achievement_files_commands::achievement_files_read_now,
            achievement_files_commands::achievement_files_not_recording,
            retro_achievements_commands::ra_status,
            retro_achievements_commands::ra_connect,
            retro_achievements_commands::ra_disconnect,
            retro_achievements_commands::ra_match,
            retro_achievements_commands::ra_search,
            retro_achievements_commands::ra_choose_match,
            rpcs3_commands::rpcs3_save,
            rpcs3_commands::rpcs3_trophy_lists,
            rpcs3_commands::rpcs3_trophy_match,
            rpcs3_commands::rpcs3_choose_trophy_list,
            window_commands::power_action,
            appearance_commands::import_theme,
            appearance_commands::remove_theme,
            emulation_commands::emulator_presets,
            emulation_commands::emulator_detect,
            emulation_commands::rom_folder_suggestions,
            emulation_commands::emulator_identify,
            emulation_commands::rom_folder_count,
            emulation_commands::emulator_profiles,
            emulation_commands::save_emulator_profile,
            emulation_commands::delete_emulator_profile,
            emulation_commands::rom_sources,
            emulation_commands::save_rom_source,
            emulation_commands::delete_rom_source,
            emulation_commands::emulation_game_details,
            emulation_commands::set_emulation_launch_preference,
            metadata_commands::metadata_details,
            metadata_commands::open_completion_time_lookup,
            metadata_commands::artwork_progress,
            manual_commands::pick_game_program,
            manual_commands::pick_emulator_program,
            manual_commands::pick_cover_image,
            manual_commands::pick_folder,
            manual_commands::pick_extension_package,
            manual_commands::pick_rule_pack,
            manual_commands::save_recovery_key_file,
            manual_commands::add_manual_game,
            manual_commands::remove_from_library,
            manual_commands::restore_to_library,
            manual_commands::locate_manual_game,
            manual_commands::game_added_facts,
            manual_commands::game_uninstaller,
            manual_commands::run_game_uninstaller,
            metadata_commands::prioritize_artwork,
            metadata_commands::add_collection_game,
            metadata_commands::save_collection,
            metadata_commands::correct_metadata,
            metadata_commands::search_metadata,
            metadata_commands::choose_metadata_match,
            metadata_commands::start_metadata_refresh,
            metadata_commands::metadata_refresh_status,
            metadata_commands::cancel_metadata_refresh,
            metadata_commands::choose_artwork,
            metadata_commands::set_artwork_from_file,
            metadata_commands::reset_artwork,
            executable_commands::game_executables,
            executable_commands::choose_game_executable,
            executable_commands::game_skipped_programs,
            metadata_commands::artwork_bytes,
            metadata_commands::artwork_preview,
            metadata_commands::artwork_preview_stop,
            metadata_commands::artwork_connection_back,
            metadata_commands::metadata_settings_status,
            key_commands::provider_keys,
            key_commands::igdb_save_keys,
            key_commands::check_provider_key,
            key_commands::open_key_help,
            metadata_commands::remove_metadata_settings,
            commands::list_library,
            commands::launch_choices,
            commands::launch_game,
            commands::store_handoff_choices,
            commands::store_handoff,
            commands::open_install_folder,
            commands::game_folder,
            commands::game_extras,
            commands::game_players,
            commands::game_info,
            commands::game_overview,
            commands::open_steam_news,
            commands::store_browse,
            commands::stats_view,
            commands::disk_usage,
            commands::picture_cache_usage,
            profile_commands::profile_get,
            profile_commands::profile_set_name,
            profile_commands::profile_set_bio,
            profile_commands::profile_set_avatar,
            profile_commands::profile_set_banner,
            profile_commands::profile_choose_image,
            profile_commands::profile_set_showcase,
            profile_commands::profile_reset,
            profile_commands::profile_image,
            commands::clear_picture_cache,
            commands::store_search,
            commands::store_open,
            commands::wishlist_page,
            commands::wishlist_add,
            commands::wishlist_remove,
            commands::wishlist_count,
            commands::wishlist_notice_seen,
            commands::launch_statuses,
            commands::cancel_launch,
            commands::cancel_game_start,
            commands::close_game,
            commands::keep_game_open,
            commands::force_close_game,
            commands::game_playtime,
            commands::correct_playtime,
            commands::merge_library_games,
            commands::split_library_game,
            commands::set_preferred_source,
            commands::library_revision,
            commands::game_install_size,
            commands::game_playtime_rank,
            commands::library_counts,
            commands::list_collections,
            commands::create_collection,
            commands::rename_collection,
            commands::delete_collection,
            commands::add_to_collection,
            commands::game_collection_ids,
            commands::remove_from_collection,
            commands::source_scan_statuses,
            commands::source_descriptors,
            commands::source_scan_paths,
            commands::save_source_scan_paths,
            commands::start_source_scan,
            commands::open_logs_folder,
            app_info::app_about,
            app_info::open_data_folder,
            app_info::open_community_link,
            version_commands::version_notice_settings,
            version_commands::set_version_notice,
            version_commands::version_notice,
            version_commands::version_check_now,
            version_commands::version_not_now,
            version_commands::open_version_page,
            diagnostics_export::diagnostics_export_prepare,
            diagnostics_export::diagnostics_export_save,
            commands::cancel_source_scan,
            commands::diagnostic_logs,
            commands::export_library_snapshot,
            commands::preview_library_snapshot,
            commands::compare_library_snapshot,
            commands::restore_library_snapshot,
            commands::steam_settings_status,
            commands::save_steam_settings,
            commands::remove_steam_settings
        ])
        .setup(move |app| {
            events::install(app.handle().clone());
            infrastructure::controllers::watch(events::controller_connected);
            create_main_window(app, webview_data, fullscreen)?;
            // D97: a game with "close to the tray" ends: the window is brought back.
            let ended = tauri::Manager::state::<application::launch_service::LaunchService>(app)
                .inner()
                .subscribe_completed_sessions();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut ended = ended;
                while let Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) =
                    ended.recv().await
                {
                    window_commands::restore_if_in_tray(&handle);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .map_err(|error| {
            tracing::error!(
            event = "application_failed",
            error = %error,
                "SHADOW HUB failed before the event loop started"
            );
            diagnostics.flush();
            StartupError::from(error)
        })?;

    app.run(move |app, event| match event {
        // D1: the size the window had when it was closed is kept for the next start.
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { .. },
            ..
        } if label == "main" => {
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                let plain = !window.is_maximized().unwrap_or(false)
                    && !window.is_fullscreen().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(false);
                if let (true, Ok(inner), Ok(scale)) =
                    (plain, window.inner_size(), window.scale_factor())
                {
                    window_size::save(
                        &window_size_root,
                        window_size::Size {
                            width: f64::from(inner.width) / scale,
                            height: f64::from(inner.height) / scale,
                        },
                    );
                }
            }
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == "main" => app.exit(0),
        tauri::RunEvent::WindowEvent {
            label,
            event: event @ (tauri::WindowEvent::Focused(_) | tauri::WindowEvent::Resized(_)),
            ..
        } if label == "main" => {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                install_check.request();
            }
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                events::window_hidden(
                    window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true),
                );
            }
        }
        tauri::RunEvent::Exit => {
            tauri::async_runtime::block_on(shutdown_cloud.shutdown());
            tauri::async_runtime::block_on(shutdown_local.shutdown());
            tauri::async_runtime::block_on(shutdown_saves.shutdown());
            tauri::async_runtime::block_on(extension_events.shutdown());
            tauri::async_runtime::block_on(shutdown_extensions.shutdown());
            if tauri::async_runtime::block_on(shutdown_metadata.cancel()).is_err(){tracing::warn!(event="metadata_shutdown_interrupted","Metadata refresh will recover conservatively on restart");}
            tauri::async_runtime::block_on(shutdown_achievements.cancel_all());
            if let Err(error)=tauri::async_runtime::block_on(shutdown_launches.shutdown()) {
                tracing::error!(event="playtime_shutdown_failed",message=%error,"Sessions will require conservative restart recovery");
            }
            tracing::info!(event = "application_stopped", "SHADOW HUB stopped cleanly");
            diagnostics.flush();
        }
        _ => {}
    });
    Ok(())
}

fn create_main_window(
    app: &mut tauri::App,
    webview_data: PathBuf,
    fullscreen: bool,
) -> tauri::Result<()> {
    // D1: the first launch opens at about 75% of the work area, centred; later ones keep the last size.
    let data_root = webview_data
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| webview_data.clone());
    let size = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| {
            let scale = monitor.scale_factor().max(0.5);
            let work = monitor.work_area();
            window_size::initial(
                &data_root,
                window_size::Size {
                    width: f64::from(work.size.width) / scale,
                    height: f64::from(work.size.height) / scale,
                },
            )
        })
        .unwrap_or(window_size::Size {
            width: 1280.0,
            height: 800.0,
        });
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(edition::Edition::current().window_title())
        // Frameless with the app's own 40 px title bar (D35); the window keeps its resize
        // borders, shadow and Windows snapping. Minimum 960 x 600 (D33).
        .decorations(false)
        // D65: transparent so that Glass's "My desktop" can show Windows 11's Mica through it. Every theme
        // paints its own solid background on the page, so nothing else looks different.
        .transparent(true)
        .shadow(true)
        .inner_size(size.width, size.height)
        .min_inner_size(window_size::MIN_WIDTH, window_size::MIN_HEIGHT)
        .center()
        .data_directory(webview_data);
    // D104: the launch animation may make its sound before the first click of the person, in this window only.
    // WebView2 is given Tauri's own default arguments in the same string (setting any replaces them).
    #[cfg(windows)]
    let builder = builder.additional_browser_args(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required",
    );
    let window = builder.build()?;
    #[cfg(windows)]
    window_commands::set_large_window_icon(&window);
    if fullscreen {
        if let Err(error) = window.set_fullscreen(true) {
            tracing::warn!(event="fullscreen_start_failed",error=%error,"Starting in desktop mode");
        }
    }
    Ok(())
}
