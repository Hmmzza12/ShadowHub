use crate::cloud::{
    model::{History, RemoteAccount, View},
    restore_points::{CloudPreview, Pins},
    service::CloudService,
};
use crate::saves::batch::Batch;
use serde::Deserialize;
use std::collections::BTreeMap;
use tauri::State;
type Result<T> = std::result::Result<T, String>;

#[tauri::command]
pub async fn auth_state(
    cloud: State<'_, CloudService>,
) -> Result<crate::cloud::identity::AuthState> {
    cloud.auth_state().await
}
#[tauri::command]
pub async fn auth_action(
    cloud: State<'_, CloudService>,
    action: crate::cloud::identity::Action,
) -> Result<serde_json::Value> {
    cloud.auth_action(action).await
}

#[tauri::command]
pub async fn cloud_billing_read(
    cloud: State<'_, CloudService>,
    plans: bool,
) -> Result<serde_json::Value> {
    cloud.billing_read(plans).await
}
#[tauri::command]
pub async fn cloud_billing_action(
    cloud: State<'_, CloudService>,
    action: crate::cloud::billing::BillingAction,
    plan: Option<String>,
    version: Option<String>,
    confirmed: bool,
) -> Result<serde_json::Value> {
    cloud.billing_action(action, plan, version, confirmed).await
}

#[tauri::command]
pub async fn cloud_view(cloud: State<'_, CloudService>) -> Result<View> {
    cloud.view().await
}
#[tauri::command]
pub async fn cloud_status(cloud: State<'_, CloudService>) -> Result<RemoteAccount> {
    cloud.status().await
}
#[tauri::command]
pub async fn cloud_devices(cloud: State<'_, CloudService>) -> Result<serde_json::Value> {
    cloud.devices().await
}
#[tauri::command]
pub async fn cloud_profiles(cloud: State<'_, CloudService>) -> Result<serde_json::Value> {
    cloud.remote_profiles().await
}
#[tauri::command]
pub async fn cloud_history(
    cloud: State<'_, CloudService>,
    profile_id: String,
    before: Option<String>,
) -> Result<History> {
    cloud.history_page(&profile_id, before.as_deref()).await
}
#[tauri::command]
pub async fn cloud_inspect(
    cloud: State<'_, CloudService>,
    profile_id: String,
) -> Result<crate::cloud::model::Inspection> {
    cloud.inspect_remote_profile(&profile_id).await
}
#[tauri::command]
pub async fn cloud_setup_recovery(cloud: State<'_, CloudService>) -> Result<String> {
    cloud.setup_recovery().await
}
#[tauri::command]
pub async fn cloud_unlock(cloud: State<'_, CloudService>, recovery: String) -> Result<()> {
    let recovery = zeroize::Zeroizing::new(recovery);
    cloud.recover_key(&recovery).await
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    ImportVersion {
        profile: String,
        snapshot: String,
        confirmed: bool,
    },
    SignIn {
        endpoint: String,
        fixture: String,
        device_name: String,
        confirmed: bool,
    },
    SignOut {
        confirmed: bool,
    },
    ConfirmRecovery {
        saved: bool,
    },
    FixtureEntitlement {
        confirmed: bool,
    },
    BindProfile {
        profile: String,
        remote: Option<String>,
        mapping: BTreeMap<String, String>,
        enabled: bool,
        confirmed: bool,
    },
    Toggle {
        profile: String,
        enabled: bool,
    },
    Enqueue {
        profile: String,
        action: String,
        confirmed: bool,
        review_local: Option<String>,
        review_remote: Option<String>,
    },
    Discard {
        profile: String,
        confirmed: bool,
    },
    Cancel,
    RevokeDevice {
        device: String,
        confirmed: bool,
    },
    DeleteAccount {
        confirmed: bool,
    },
    TrimHistory {
        confirmed: bool,
    },
}
#[tauri::command]
pub async fn cloud_action(cloud: State<'_, CloudService>, action: Action) -> Result<()> {
    match action {
        Action::ImportVersion {
            profile,
            snapshot,
            confirmed,
        } => cloud.import_history(profile, snapshot, confirmed).await,
        Action::SignIn {
            endpoint,
            fixture,
            device_name,
            confirmed,
        } => {
            cloud
                .sign_in_fixture(&endpoint, &fixture, &device_name, confirmed)
                .await
        }
        Action::SignOut { confirmed } => cloud.sign_out(confirmed).await,
        Action::ConfirmRecovery { saved } => cloud.confirm_recovery(saved).await,
        Action::FixtureEntitlement { confirmed } => cloud.fixture_entitlement(confirmed).await,
        Action::BindProfile {
            profile,
            remote,
            mapping,
            enabled,
            confirmed,
        } => {
            cloud
                .bind_profile(&profile, remote.as_deref(), mapping, enabled, confirmed)
                .await
        }
        Action::Toggle { profile, enabled } => cloud.toggle(&profile, enabled).await,
        Action::Enqueue {
            profile,
            action,
            confirmed,
            review_local,
            review_remote,
        } => {
            cloud
                .enqueue(&profile, &action, confirmed, review_local, review_remote)
                .await
        }
        Action::Discard { profile, confirmed } => cloud.discard_job(&profile, confirmed).await,
        Action::Cancel => {
            cloud.cancel();
            Ok(())
        }
        Action::RevokeDevice { device, confirmed } => cloud.revoke_device(&device, confirmed).await,
        Action::DeleteAccount { confirmed } => cloud.delete_account(confirmed).await,
        Action::TrimHistory { confirmed } => cloud.trim_history(confirmed).await,
    }
}

#[tauri::command]
pub async fn cloud_library_status(
    cloud: State<'_, CloudService>,
) -> Result<crate::cloud::library::job::Status> {
    cloud.library_status().await
}
#[tauri::command]
pub async fn cloud_library_enable(cloud: State<'_, CloudService>, enabled: bool) -> Result<()> {
    cloud.library_enable(enabled).await
}
#[tauri::command]
pub async fn cloud_library_sync(
    cloud: State<'_, CloudService>,
    confirm: Option<crate::cloud::library::job::Confirm>,
) -> Result<crate::cloud::library::job::Outcome> {
    cloud.library_sync(confirm).await
}
#[tauri::command]
pub async fn cloud_library_undo(
    cloud: State<'_, CloudService>,
) -> Result<crate::cloud::library::apply::Summary> {
    cloud.library_undo().await
}
#[tauri::command]
pub async fn cloud_library_remote_games(
    cloud: State<'_, CloudService>,
) -> Result<Vec<crate::cloud::library::collect::RemoteGame>> {
    cloud.library_remote_games().await
}

/// Restore points (Plus): pinned Cloud versions with encrypted labels.
#[tauri::command]
pub async fn cloud_pins(cloud: State<'_, CloudService>) -> Result<Pins> {
    cloud.pins().await
}
#[tauri::command]
pub async fn cloud_pin_create(
    cloud: State<'_, CloudService>,
    profile: String,
    snapshot: Option<String>,
    label: String,
) -> Result<String> {
    cloud.pin_create(&profile, snapshot, &label).await
}
#[tauri::command]
pub async fn cloud_pin_rename(
    cloud: State<'_, CloudService>,
    snapshot: String,
    label: String,
) -> Result<()> {
    cloud.pin_rename(&snapshot, &label).await
}
#[tauri::command]
pub async fn cloud_pin_delete(
    cloud: State<'_, CloudService>,
    snapshot: String,
    confirmed: bool,
) -> Result<()> {
    cloud.pin_delete(&snapshot, confirmed).await
}
#[tauri::command]
pub async fn cloud_pin_restore(
    cloud: State<'_, CloudService>,
    snapshot: String,
    confirmed: bool,
) -> Result<String> {
    cloud.pin_restore(&snapshot, confirmed).await
}
/// Whole PC at a date with Cloud history (Plus), or (`latest`) every save's
/// newest Cloud version from any PC (Cloud and Plus).
#[tauri::command]
pub async fn cloud_restore_at_preview(
    cloud: State<'_, CloudService>,
    at: i64,
    latest: Option<bool>,
) -> Result<CloudPreview> {
    cloud.restore_at_preview(at, latest.unwrap_or(false)).await
}
#[tauri::command]
pub async fn cloud_restore_at(
    cloud: State<'_, CloudService>,
    at: i64,
    latest: Option<bool>,
    confirmed: bool,
) -> Result<Batch> {
    cloud
        .restore_at(at, latest.unwrap_or(false), confirmed)
        .await
}
