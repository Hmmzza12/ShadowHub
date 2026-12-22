use tauri::State;

use crate::application::version_notice::{
    Checked, NewVersion, NoticeSettings, Page, VersionNotice,
};

/// Settings › System and the Privacy page: whether this build can look, and whether it may.
#[tauri::command]
pub async fn version_notice_settings(
    versions: State<'_, VersionNotice>,
) -> Result<NoticeSettings, String> {
    versions.settings().await
}

#[tauri::command]
pub async fn set_version_notice(
    on: bool,
    versions: State<'_, VersionNotice>,
) -> Result<NoticeSettings, String> {
    versions.set_enabled(on).await?;
    versions.settings().await
}

/// The line above the library: a newer version, or nothing. Looks at most once a day.
#[tauri::command]
pub async fn version_notice(
    versions: State<'_, VersionNotice>,
) -> Result<Option<NewVersion>, String> {
    versions.notice().await
}

#[tauri::command]
pub async fn version_check_now(versions: State<'_, VersionNotice>) -> Result<Checked, String> {
    versions.check_now().await
}

/// "Not now", for this version only.
#[tauri::command]
pub async fn version_not_now(
    version: String,
    versions: State<'_, VersionNotice>,
) -> Result<(), String> {
    versions.hide(&version).await
}

/// Download and What's new: the page names one of the two and never passes an address.
#[tauri::command]
pub fn open_version_page(page: String, versions: State<'_, VersionNotice>) -> Result<(), String> {
    let page = match page.as_str() {
        "download" => Page::Download,
        "whatsNew" => Page::WhatsNew,
        _ => return Err("That page is not available.".into()),
    };
    let url = versions.page(page).ok_or("That page is not available.")?;
    crate::infrastructure::external_lookup::open_fixed_page(url)
}
