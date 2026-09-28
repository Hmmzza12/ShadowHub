use crate::{
    application::{launch_service::LaunchService, ScanCoordinator},
    sources::emulation::{
        EmulationGameDetails, EmulationService, EmulatorPreset, EmulatorProfileInput,
        EmulatorProfileView, RomSourceInput, RomSourceView, SOURCE_INSTANCE_ID,
    },
};
use tauri::State;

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
