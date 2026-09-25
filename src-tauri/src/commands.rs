use serde::Serialize;
use tauri::State;

use crate::{
    application::{
        LibraryService, ScanCoordinator, SteamCredentialStatus, SteamSettingsError,
        SteamSettingsService,
    },
    domain::{ScanProgress, ScanRunState, ScopeCompleteness},
    persistence::{
        LibraryInstallation, LibraryItem, LibraryPage, LibraryPageRequest, LibrarySourceState,
    },
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPageDto {
    revision: u64,
    total: u64,
    items: Vec<LibraryItemDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryItemDto {
    id: String,
    title: String,
    sources: Vec<LibrarySourceDto>,
    installations: Vec<LibraryInstallationDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibrarySourceDto {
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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamSettingsStatusDto {
    state: &'static str,
    steam_id: Option<String>,
    message: Option<&'static str>,
}

#[tauri::command]
pub async fn list_library(
    offset: u64,
    limit: u32,
    library: State<'_, LibraryService>,
) -> Result<LibraryPageDto, String> {
    let request = LibraryPageRequest::new(offset, limit)
        .map_err(|_| "The requested library page is invalid.".to_owned())?;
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
pub fn steam_settings_status(settings: State<'_, SteamSettingsService>) -> SteamSettingsStatusDto {
    settings.status().into()
}

#[tauri::command]
pub fn save_steam_settings(
    steam_id: String,
    api_key: String,
    settings: State<'_, SteamSettingsService>,
) -> Result<SteamSettingsStatusDto, String> {
    settings
        .save(&steam_id, &api_key)
        .map_err(safe_settings_error)?;
    Ok(settings.status().into())
}

#[tauri::command]
pub fn remove_steam_settings(
    settings: State<'_, SteamSettingsService>,
) -> Result<SteamSettingsStatusDto, String> {
    settings.remove().map_err(safe_settings_error)?;
    Ok(settings.status().into())
}

impl From<LibraryPage> for LibraryPageDto {
    fn from(page: LibraryPage) -> Self {
        Self {
            revision: page.revision,
            total: page.total,
            items: page.items.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<LibraryItem> for LibraryItemDto {
    fn from(item: LibraryItem) -> Self {
        Self {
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
