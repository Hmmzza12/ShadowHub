use crate::sources::emulation::detect::DetectedEmulator;
use crate::{
    application::{launch_service::LaunchService, ScanCoordinator},
    sources::emulation::{
        EmulationGameDetails, EmulationService, EmulatorPreset, EmulatorProfileInput,
        EmulatorProfileView, RomSourceInput, RomSourceView, SOURCE_INSTANCE_ID,
    },
};
use tauri::State;

/// "Found on this PC": the known emulators installed in the usual places. Read-only.
#[tauri::command]
pub async fn emulator_detect() -> Result<Vec<DetectedEmulator>, String> {
    tokio::task::spawn_blocking(crate::sources::emulation::detect::detect)
        .await
        .map_err(|_| "Emulators could not be looked for.".to_owned())
}

/// Game folders the found emulators already list in their own settings (PCSX2, DuckStation, Dolphin).
/// Suggestions only: the page asks before any is added.
#[tauri::command]
pub async fn rom_folder_suggestions(
) -> Result<Vec<crate::sources::emulation::rom_suggestions::RomFolderSuggestion>, String> {
    tokio::task::spawn_blocking(|| {
        let found = crate::sources::emulation::detect::detect();
        crate::sources::emulation::rom_suggestions::suggestions(&found)
    })
    .await
    .map_err(|_| "Emulator settings could not be read.".to_owned())
}

/// Which known emulator a program the person picked is (None: one the presets don't know).
#[tauri::command]
pub async fn emulator_identify(path: String) -> Result<Option<DetectedEmulator>, String> {
    let program = std::path::PathBuf::from(&path);
    if !crate::sources::local_support::safe_absolute(&program) {
        return Err("Choose a program on this PC.".into());
    }
    tokio::task::spawn_blocking(move || crate::sources::emulation::detect::identify(&program))
        .await
        .map_err(|_| "The program could not be checked.".to_owned())
}

/// "Found N games in this folder": a count only; nothing is saved or added to the library.
#[tauri::command]
pub async fn rom_folder_count(
    directory: String,
    platform: Option<String>,
    extensions: Vec<String>,
    recursive: bool,
) -> Result<usize, String> {
    if extensions.len() > 32 {
        return Err("Choose fewer file types.".into());
    }
    tokio::task::spawn_blocking(move || {
        crate::sources::emulation::count_games(
            &directory,
            platform.as_deref().unwrap_or_default(),
            &extensions,
            recursive,
        )
    })
    .await
    .map_err(|_| "The folder could not be counted.".to_owned())?
    .map_err(|_| "This folder can't be read completely.".to_owned())
}

#[tauri::command]
pub fn emulator_presets() -> Vec<EmulatorPreset> {
    EmulationService::presets().to_vec()
}

#[tauri::command]
pub async fn emulator_profiles(
    service: State<'_, EmulationService>,
) -> Result<Vec<EmulatorProfileView>, String> {
    service.profiles().await
}

#[tauri::command]
pub async fn save_emulator_profile(
    profile: EmulatorProfileInput,
    service: State<'_, EmulationService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<EmulatorProfileView, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing emulator settings.")?;
    require_idle(&scans).await?;
    service.save_profile(profile).await
}

#[tauri::command]
pub async fn delete_emulator_profile(
    id: String,
    service: State<'_, EmulationService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing emulator settings.")?;
    require_idle(&scans).await?;
    service.delete_profile(&id).await
}

#[tauri::command]
pub async fn rom_sources(
    service: State<'_, EmulationService>,
) -> Result<Vec<RomSourceView>, String> {
    service.rom_sources().await
}

#[tauri::command]
pub async fn save_rom_source(
    source: RomSourceInput,
    service: State<'_, EmulationService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<RomSourceView, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing ROM sources.")?;
    require_idle(&scans).await?;
    service.save_rom_source(source).await
}

#[tauri::command]
pub async fn delete_rom_source(
    id: String,
    service: State<'_, EmulationService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing ROM sources.")?;
    require_idle(&scans).await?;
    service.delete_rom_source(&id).await
}

#[tauri::command]
pub async fn emulation_game_details(
    association_id: String,
    service: State<'_, EmulationService>,
) -> Result<EmulationGameDetails, String> {
    service.game_details(&association_id).await
}

#[tauri::command]
pub async fn set_emulation_launch_preference(
    association_id: String,
    profile_id: String,
    rom_file_id: String,
    service: State<'_, EmulationService>,
    scans: State<'_, ScanCoordinator>,
    launches: State<'_, LaunchService>,
) -> Result<(), String> {
    let _launch_guard = launches.maintenance_guard().await?;
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "A restore is pending. Restart before changing launch settings.")?;
    require_idle(&scans).await?;
    service
        .set_launch_preference(&association_id, &profile_id, &rom_file_id)
        .await
}

async fn require_idle(scans: &ScanCoordinator) -> Result<(), String> {
    if scans
        .active_scans()
        .await
        .map_err(|_| "Scan status could not be read.")?
        .iter()
        .any(|scan| scan.source_instance_id.as_str() == SOURCE_INSTANCE_ID)
    {
        Err("Cancel the active ROM scan before changing emulation settings.".into())
    } else {
        Ok(())
    }
}
