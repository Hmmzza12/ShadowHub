//! "Export diagnostics" (Settings › Privacy & diagnostics): one .zip a person can send with a bug
//! report. It holds the app's own logs (with anything secret-shaped masked), the app, database
//! and Windows versions, and a short allowlist of interface settings. Never saves, accounts,
//! tokens, keys, emails or file paths. The page shows the file list first, and the zip that is
//! saved is the very one that was listed (it is built once and kept until it is saved).

use std::{path::Path, sync::Mutex};

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager, State};

use crate::{
    app_info::AppAbout, infrastructure::diagnostics::DiagnosticsLogReader, persistence::Database,
};

/// A log file larger than this is cut to its newest lines (the app's logs rotate at 1 MiB).
const MAX_LOG_FILE_BYTES: u64 = 2 * 1_048_576;

/// The only settings that leave this PC in a diagnostics file: interface and backup choices.
/// Anything not listed here (accounts, Steam or store ids, paths, extension settings) never is.
pub const SETTINGS_ALLOWLIST: &[(&str, &[&str])] = &[
    (
        "presentation_settings",
        &[
            "theme_id",
            "library_layout",
            "tile_size",
            "reduce_motion",
            "detail_pane_open",
            "library_sort",
            "library_installed_only",
        ],
    ),
    (
        "couch_settings",
        &[
            "startup_fullscreen",
            "deadzone",
            "allow_unmapped",
            "tv_layout",
            "tv_library_style",
            "rumble",
            "tv_top_bar",
            "tv_landscape_focus",
            "open_on_connect",
            "background_trailers",
        ],
    ),
    (
        "ui_preferences",
        &[
            "motion_ignore_system",
            "performance_mode",
            "open_details_first",
            "hint_style",
            "hold_power_menu",
            "launch_window_desktop",
            "launch_window_tv",
            "sound_enabled",
            "sound_volume",
            "sound_where",
            "sidebar_pinned",
            "player_bar",
            "aurora_palette",
            "glass_background",
            "glass_strength",
            "startup_animation",
            "library_tiles",
            "game_logos",
            "onboarding",
            "developer_options",
        ],
    ),
    (
        "save_settings",
        &[
            "auto_backup",
            "keep_latest",
            "daily_days",
            "cap_bytes",
            "game_cap_bytes",
        ],
    ),
];

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFile {
    pub name: String,
    pub bytes: u64,
    /// One plain sentence on what the file holds.
    pub what: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreview {
    /// Names this preparation; saving it saves exactly the files listed.
    pub id: String,
    pub files: Vec<ExportFile>,
    pub total_bytes: u64,
    pub file_name: String,
}

/// What goes into the zip, before it is zipped.
pub struct Parts {
    pub about: String,
    pub settings: String,
    /// (file name, text) of each log file, already masked.
    pub logs: Vec<(String, String)>,
    pub unix_seconds: i64,
}

pub struct Package {
    pub files: Vec<ExportFile>,
    pub zip: Vec<u8>,
}

const README: &str = "SHADOW HUB diagnostics\r\n\
\r\n\
This zip is what you chose to send with a bug report. It holds:\r\n\
  about.txt     the SHADOW HUB, database and Windows versions\r\n\
  settings.json interface and backup choices (themes, layout, sound, controller)\r\n\
  logs\\         SHADOW HUB's own log, with emails, tokens, keys and your user name masked\r\n\
\r\n\
It never holds your saves, your games' files, accounts, passwords, tokens or recovery keys.\r\n";

/// Builds the zip and the list the page shows. The list is read back from the entries, so the
/// two cannot differ.
pub fn package(parts: Parts) -> Package {
    let mut entries: Vec<(String, Vec<u8>, &str)> = vec![
        (
            "README.txt".into(),
            README.as_bytes().to_vec(),
            "What is in this zip, and what never is.",
        ),
        (
            "about.txt".into(),
            parts.about.into_bytes(),
            "The SHADOW HUB, database and Windows versions.",
        ),
        (
            "settings.json".into(),
            parts.settings.into_bytes(),
            "Interface and backup choices: theme, layout, sound, controller.",
        ),
    ];
    for (name, text) in parts.logs {
        entries.push((
            format!("logs/{name}"),
            text.into_bytes(),
            "SHADOW HUB's own log, with secrets masked.",
        ));
    }
    let files = entries
        .iter()
        .map(|(name, bytes, what)| ExportFile {
            name: name.clone(),
            bytes: bytes.len() as u64,
            what: (*what).to_owned(),
        })
        .collect();
    let zip = zip_stored(
        &entries
            .iter()
            .map(|(name, bytes, _)| (name.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
        parts.unix_seconds,
    );
    Package { files, zip }
}

// ---------------------------------------------------------------------------------------------
// Masking

/// Masks what looks secret in one piece of log text: emails, tokens, long opaque runs, URL query
/// strings and the user's profile name. Errs on the side of hiding.
pub fn mask(text: &str, user_name: Option<&str>) -> String {
    let text = mask_emails(text);
    let text = mask_tokens(&text);
    let text = mask_queries(&text);
    let text = mask_profile_paths(&text);
    let text = mask_long_runs(&text);
    match user_name.filter(|name| name.chars().count() >= 3) {
        Some(name) => text.replace(name, "[user]"),
        None => text,
    }
}

fn is_email_local(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-')
}

fn is_email_domain(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '-')
}

fn mask_emails(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '@' {
            let mut left = out.chars().rev().take_while(|c| is_email_local(*c)).count();
            let mut right = 0;
            while i + 1 + right < chars.len() && is_email_domain(chars[i + 1 + right]) {
                right += 1;
            }
            let domain: String = chars[i + 1..i + 1 + right].iter().collect();
            if left > 0 && domain.contains('.') && !domain.ends_with('.') {
                while left > 0 {
                    out.pop();
                    left -= 1;
                }
                out.push_str("[email]");
                i += 1 + right;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn is_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')
}

/// `eyJ…` JSON web tokens (three dot-separated parts).
fn mask_tokens(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let starts = chars[i..].starts_with(&['e', 'y', 'J'])
            && (i == 0 || !chars[i - 1].is_ascii_alphanumeric());
        if starts {
            let mut end = i;
            while end < chars.len() && is_token_char(chars[end]) {
                end += 1;
            }
            let run: String = chars[i..end].iter().collect();
            if run.matches('.').count() >= 2 {
                out.push_str("[token]");
                i = end;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// `?…` after a URL: query strings carry codes and tokens.
fn mask_queries(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let stops = |c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '\\' | '<' | '>' | ')');
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '?' {
            let word: String = out
                .chars()
                .rev()
                .take_while(|c| !stops(*c))
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            if word.contains("://") || word.contains(":\\/\\/") {
                out.push_str("?[query]");
                i += 1;
                while i < chars.len() && !stops(chars[i]) {
                    i += 1;
                }
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// `C:\Users\<name>\…` (also `C:\\Users\\<name>` inside JSON, and forward slashes).
fn mask_profile_paths(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = lower[at..].find("users") {
        let start = at + found;
        let end_word = start + "users".len();
        let before_ok = start > 0 && matches!(bytes[start - 1], b'\\' | b'/');
        let mut name_start = end_word;
        while name_start < bytes.len() && matches!(bytes[name_start], b'\\' | b'/') {
            name_start += 1;
        }
        if before_ok && name_start > end_word {
            let mut name_end = name_start;
            while name_end < bytes.len()
                && !matches!(
                    bytes[name_end],
                    b'\\' | b'/' | b'"' | b'\'' | b' ' | b'\t' | b'\r' | b'\n' | b',' | b';'
                )
            {
                name_end += 1;
            }
            out.push_str(&text[at..name_start]);
            if name_end > name_start {
                out.push_str("[user]");
            }
            at = name_end;
        } else {
            out.push_str(&text[at..end_word]);
            at = end_word;
        }
    }
    out.push_str(&text[at..]);
    out
}

fn is_uuid(run: &str) -> bool {
    let groups: Vec<&str> = run.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(group, len)| group.len() == len && group.chars().all(|c| c.is_ascii_hexdigit()))
}

/// Runs of 32 or more letters, digits and `+/=_-` (keys, hashes, codes), except plain UUIDs.
fn mask_long_runs(text: &str) -> String {
    let is_run = |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=' | '_' | '-');
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if is_run(chars[i]) {
            let mut end = i;
            while end < chars.len() && is_run(chars[end]) {
                end += 1;
            }
            let run: String = chars[i..end].iter().collect();
            if run.chars().count() >= 32 && !is_uuid(&run) {
                out.push_str("[redacted]");
            } else {
                out.push_str(&run);
            }
            i = end;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// A stored (uncompressed) zip: small, valid, and openable by Windows Explorer.

fn zip_stored(entries: &[(&str, &[u8])], unix_seconds: i64) -> Vec<u8> {
    let (dos_date, dos_time) = dos_stamp(unix_seconds);
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let crc = crc32fast::hash(data);
        let name = name.as_bytes();
        // Local file header.
        out.extend_from_slice(&0x0403_4b50_u32.to_le_bytes());
        out.extend_from_slice(&20_u16.to_le_bytes());
        out.extend_from_slice(&0x0800_u16.to_le_bytes()); // UTF-8 names
        out.extend_from_slice(&0_u16.to_le_bytes()); // stored
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(name);
        out.extend_from_slice(data);
        // Central directory entry.
        central.extend_from_slice(&0x0201_4b50_u32.to_le_bytes());
        central.extend_from_slice(&20_u16.to_le_bytes());
        central.extend_from_slice(&20_u16.to_le_bytes());
        central.extend_from_slice(&0x0800_u16.to_le_bytes());
        central.extend_from_slice(&0_u16.to_le_bytes());
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0; 8]); // extra, comment, disk, internal attributes
        central.extend_from_slice(&0_u32.to_le_bytes()); // external attributes
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }
    let central_offset = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50_u32.to_le_bytes());
    out.extend_from_slice(&[0; 4]); // disk numbers
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());
    out
}

/// (DOS date, DOS time) in UTC for a Unix time; 1980-01-01 at the earliest.
fn dos_stamp(unix_seconds: i64) -> (u16, u16) {
    let days = unix_seconds.div_euclid(86_400);
    let secs = unix_seconds.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    if year < 1980 {
        return (0x0021, 0);
    }
    let date = (((year - 1980) as u16) << 9) | ((month as u16) << 5) | day as u16;
    let time = (((secs / 3_600) as u16) << 11)
        | ((((secs % 3_600) / 60) as u16) << 5)
        | (((secs % 60) / 2) as u16);
    (date, time)
}

// ---------------------------------------------------------------------------------------------
// Collecting from this PC

fn clock(unix_seconds: i64) -> (String, String) {
    let (date, time) = dos_stamp(unix_seconds);
    let (year, month, day) = (1980 + (date >> 9), (date >> 5) & 0xf, date & 0x1f);
    let (hour, minute) = (time >> 11, (time >> 5) & 0x3f);
    (
        format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02} UTC"),
        format!("{year:04}{month:02}{day:02}-{hour:02}{minute:02}"),
    )
}

#[cfg(windows)]
fn windows_version() -> String {
    #[repr(C)]
    struct OsVersionInfo {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut OsVersionInfo) -> i32;
    }
    // SAFETY: the structure is the documented OSVERSIONINFOW; RtlGetVersion only fills it.
    let mut info: OsVersionInfo = unsafe { std::mem::zeroed() };
    info.size = std::mem::size_of::<OsVersionInfo>() as u32;
    if unsafe { RtlGetVersion(&mut info) } == 0 {
        format!("Windows {}.{} build {}", info.major, info.minor, info.build)
    } else {
        "Windows (version unknown)".to_owned()
    }
}

#[cfg(not(windows))]
fn windows_version() -> String {
    "not Windows".to_owned()
}

async fn settings_json(pool: &SqlitePool) -> Result<String, String> {
    let mut all = serde_json::Map::new();
    for (table, columns) in SETTINGS_ALLOWLIST {
        let pairs = columns
            .iter()
            .map(|column| format!("'{column}', {column}"))
            .collect::<Vec<_>>()
            .join(", ");
        // The names come only from SETTINGS_ALLOWLIST above (constants), never from input.
        let sql = sqlx::AssertSqlSafe(format!("SELECT json_object({pairs}) FROM {table} LIMIT 1"));
        let row: Option<String> = sqlx::query_scalar(sql)
            .fetch_optional(pool)
            .await
            .map_err(|_| "settings".to_owned())?;
        let value = row
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(serde_json::Value::Null);
        all.insert((*table).to_owned(), value);
    }
    serde_json::to_string_pretty(&all).map_err(|_| "settings".to_owned())
}

/// The newest lines of one log file, masked.
fn read_log(path: &Path, user_name: Option<&str>) -> Option<(String, String)> {
    let name = path.file_name()?.to_str()?.to_owned();
    let length = std::fs::metadata(path).ok()?.len();
    let bytes = std::fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let text = if length > MAX_LOG_FILE_BYTES {
        let keep = text.len().saturating_sub(MAX_LOG_FILE_BYTES as usize);
        let from = text[keep..].find('\n').map_or(keep, |at| keep + at + 1);
        text[from..].to_owned()
    } else {
        text
    };
    let masked = text
        .lines()
        .map(|line| mask(line, user_name))
        .collect::<Vec<_>>()
        .join("\r\n");
    Some((name, masked))
}

pub async fn collect(
    pool: &SqlitePool,
    about: &AppAbout,
    logs: &DiagnosticsLogReader,
    unix_seconds: i64,
) -> Result<Package, String> {
    let schema: Option<i64> =
        sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
            .fetch_one(pool)
            .await
            .map_err(|_| "The database version could not be read.".to_owned())?;
    let (stamp, _) = clock(unix_seconds);
    let about_text = format!(
        "SHADOW HUB diagnostics\r\nApp version: {}\r\nEdition: {}\r\nStorage: {}\r\n\
         Database version: {}\r\n{}\r\nExported: {}\r\n",
        about.version,
        about.edition,
        if about.portable {
            "portable"
        } else {
            "this PC"
        },
        schema.unwrap_or(0),
        windows_version(),
        stamp,
    );
    let settings = settings_json(pool)
        .await
        .map_err(|_| "The settings could not be read.".to_owned())?;
    let user_name = std::env::var("USERNAME").ok();
    let paths = logs
        .log_files()
        .map_err(|_| "The logs could not be read.".to_owned())
        .unwrap_or_default();
    let logs = paths
        .iter()
        .filter_map(|path| read_log(path, user_name.as_deref()))
        .collect();
    Ok(package(Parts {
        about: about_text,
        settings,
        logs,
        unix_seconds,
    }))
}

// ---------------------------------------------------------------------------------------------
// Commands

struct Staged {
    id: String,
    file_name: String,
    zip: Vec<u8>,
}

/// The one prepared export waiting to be saved.
#[derive(Default)]
pub struct ExportStaging(Mutex<Option<Staged>>);

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs() as i64)
}

/// Builds the zip and returns what is in it. Nothing is written anywhere yet.
#[tauri::command]
pub async fn diagnostics_export_prepare(
    database: State<'_, Database>,
    about: State<'_, AppAbout>,
    logs: State<'_, DiagnosticsLogReader>,
    staging: State<'_, ExportStaging>,
) -> Result<ExportPreview, String> {
    let at = now();
    let package = collect(database.pool(), about.inner(), logs.inner(), at).await?;
    let id = uuid::Uuid::new_v4().to_string();
    let (_, file_stamp) = clock(at);
    let file_name = format!("SHADOW HUB diagnostics {file_stamp}.zip");
    let preview = ExportPreview {
        id: id.clone(),
        total_bytes: package.zip.len() as u64,
        files: package.files,
        file_name: file_name.clone(),
    };
    *staging.0.lock().map_err(|_| "Try again.".to_owned())? = Some(Staged {
        id,
        file_name,
        zip: package.zip,
    });
    Ok(preview)
}

/// Asks where to save the prepared zip (Windows' Save dialog; the page passes no path) and
/// writes it. Returns false when the person cancels.
#[tauri::command]
pub async fn diagnostics_export_save(
    app: AppHandle,
    id: String,
    staging: State<'_, ExportStaging>,
) -> Result<bool, String> {
    let (file_name, zip) = {
        let guard = staging.0.lock().map_err(|_| "Try again.".to_owned())?;
        match guard.as_ref() {
            Some(staged) if staged.id == id => (staged.file_name.clone(), staged.zip.clone()),
            _ => return Err("That export is no longer ready. Open it again.".to_owned()),
        }
    };
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title("Save diagnostics")
        .set_file_name(&file_name)
        .add_filter("Zip", &["zip"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let Some(handle) = dialog.save_file().await else {
        return Ok(false);
    };
    let path = handle.path().to_path_buf();
    tokio::task::spawn_blocking(move || std::fs::write(path, zip))
        .await
        .map_err(|_| "The file could not be saved.".to_owned())?
        .map_err(|_| "The file could not be saved. Choose another folder.".to_owned())?;
    if let Ok(mut guard) = staging.0.lock() {
        *guard = None;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER: &str = "MadeUpUser";

    #[test]
    fn masks_emails_tokens_keys_queries_and_the_user_name() {
        let line = format!(
            "{{\"msg\":\"sign in for someone.name+tag@example.co.uk failed\",\
             \"jwt\":\"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlX3BhcnQ\",\
             \"key\":\"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd\",\
             \"url\":\"https://example.test/cb?code=abc123&state=xyz\",\
             \"path\":\"C:\\\\Users\\\\{USER}\\\\AppData\\\\Local\\\\SHADOW HUB\",\
             \"also\":\"saved by {USER}\"}}"
        );
        let masked = mask(&line, Some(USER));
        for secret in [
            "someone.name",
            "example.co.uk",
            "eyJhbGci",
            "c2lnbmF0dXJl",
            "AbCdEfGhIjKl",
            "code=abc123",
            "state=xyz",
            USER,
        ] {
            assert!(!masked.contains(secret), "{secret} is still in: {masked}");
        }
        for kept in ["[email]", "[token]", "[redacted]", "?[query]", "[user]"] {
            assert!(masked.contains(kept), "{kept} missing from: {masked}");
        }
        assert!(masked.contains("AppData"), "the rest of a path stays");
    }

    #[test]
    fn keeps_what_helps_a_bug_report() {
        let line = r#"{"level":"WARN","event":"cloud_queue_failed","game_id":"0b0e8a7e-3d5f-4a1e-9c33-1f2a3b4c5d6e","count":1234}"#;
        assert_eq!(mask(line, Some(USER)), line);
        // A user name that is too short to tell apart from other text is left alone.
        assert_eq!(mask("ab is here", Some("ab")), "ab is here");
        // Not an address: no domain dot.
        assert_eq!(mask("at@home", None), "at@home");
    }

    #[test]
    fn masks_profile_folders_in_every_spelling() {
        for path in [
            "C:\\Users\\Someone Else\\Documents",
            "C:\\\\Users\\\\Someone\\\\AppData",
            "C:/Users/Someone/Saved Games",
        ] {
            let masked = mask(path, None);
            assert!(!masked.contains("Someone"), "{masked}");
            assert!(masked.contains("[user]"), "{masked}");
        }
    }

    /// Reads back what `zip_stored` wrote: (name, bytes) from the central directory, checking each
    /// stored length and CRC.
    fn unzip(zip: &[u8]) -> Vec<(String, Vec<u8>)> {
        let u16_at = |at: usize| u16::from_le_bytes(zip[at..at + 2].try_into().unwrap()) as usize;
        let u32_at = |at: usize| u32::from_le_bytes(zip[at..at + 4].try_into().unwrap());
        let end = zip.len() - 22;
        assert_eq!(u32_at(end), 0x0605_4b50);
        let count = u16_at(end + 10);
        let mut at = u32_at(end + 16) as usize;
        let mut out = Vec::new();
        for _ in 0..count {
            assert_eq!(u32_at(at), 0x0201_4b50);
            let crc = u32_at(at + 16);
            let size = u32_at(at + 24) as usize;
            let name_len = u16_at(at + 28);
            let local = u32_at(at + 42) as usize;
            let name = String::from_utf8(zip[at + 46..at + 46 + name_len].to_vec()).unwrap();
            assert_eq!(u32_at(local), 0x0403_4b50);
            let data_at = local + 30 + u16_at(local + 26) + u16_at(local + 28);
            let data = zip[data_at..data_at + size].to_vec();
            assert_eq!(crc32fast::hash(&data), crc, "{name}");
            out.push((name, data));
            at += 46 + name_len;
        }
        out
    }

    fn parts() -> Parts {
        Parts {
            about: "App version: 0.9.0-beta.2\r\n".into(),
            settings: "{\"ui_preferences\":{\"sound_volume\":60}}".into(),
            logs: vec![
                ("shadow-hub.jsonl".into(), "{\"a\":1}\r\n{\"b\":2}".into()),
                ("shadow-hub.jsonl.1".into(), "older".into()),
            ],
            unix_seconds: 1_796_473_200, // 2026-12-05 12:20 UTC
        }
    }

    #[test]
    fn the_listed_files_are_exactly_the_zipped_files() {
        let package = package(parts());
        let zipped = unzip(&package.zip);
        let listed: Vec<(&str, u64)> = package
            .files
            .iter()
            .map(|file| (file.name.as_str(), file.bytes))
            .collect();
        let inside: Vec<(&str, u64)> = zipped
            .iter()
            .map(|(name, data)| (name.as_str(), data.len() as u64))
            .collect();
        assert_eq!(listed, inside);
        assert_eq!(
            listed.iter().map(|(name, _)| *name).collect::<Vec<_>>(),
            [
                "README.txt",
                "about.txt",
                "settings.json",
                "logs/shadow-hub.jsonl",
                "logs/shadow-hub.jsonl.1"
            ]
        );
        assert!(package.files.iter().all(|file| !file.what.is_empty()));
        let log = &zipped
            .iter()
            .find(|(n, _)| n == "logs/shadow-hub.jsonl")
            .unwrap()
            .1;
        assert_eq!(log, b"{\"a\":1}\r\n{\"b\":2}");
    }

    #[test]
    fn dates_are_dos_dates_in_utc() {
        // 2026-12-05 12:20:00 UTC
        let (date, time) = dos_stamp(1_796_473_200);
        assert_eq!(
            (1980 + (date >> 9), (date >> 5) & 15, date & 31),
            (2026, 12, 5)
        );
        assert_eq!((time >> 11, (time >> 5) & 63), (12, 20));
        assert_eq!(dos_stamp(-5), (0x0021, 0));
        assert_eq!(clock(1_796_473_200).1, "20261205-1220");
    }

    /// Windows' own PowerShell opens the zip, and what it extracts is the listed files: same names,
    /// same sizes, same bytes.
    #[cfg(windows)]
    #[test]
    fn windows_expands_the_zip_exactly_as_listed() {
        let package = package(parts());
        let temp = tempfile::tempdir().unwrap();
        let zip = temp.path().join("diagnostics.zip");
        let out = temp.path().join("out");
        std::fs::write(&zip, &package.zip).unwrap();
        let result = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!(
                "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
                zip.display(),
                out.display()
            ))
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "Expand-Archive failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let mut extracted = Vec::new();
        for file in &package.files {
            let path = out.join(file.name.replace('/', "\\"));
            let bytes =
                std::fs::read(&path).unwrap_or_else(|_| panic!("{} was not extracted", file.name));
            assert_eq!(bytes.len() as u64, file.bytes, "{}", file.name);
            extracted.push((file.name.clone(), bytes));
        }
        // Nothing extra came out, and the bytes are the ones that were zipped.
        let count = walk(&out);
        assert_eq!(count, package.files.len());
        assert_eq!(extracted, unzip(&package.zip));
    }

    #[cfg(windows)]
    fn walk(folder: &Path) -> usize {
        std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path)
                } else {
                    1
                }
            })
            .sum()
    }

    async fn database(root: &Path) -> Database {
        std::fs::create_dir_all(root.join("data/backups")).unwrap();
        let data = root.join("data");
        let paths = crate::infrastructure::storage::StoragePaths {
            database: data.join("shadow-hub.db"),
            logs: data.join("logs"),
            backups: data.join("backups"),
            temp: data.join("temp"),
            webview: data.join("webview"),
            root: data,
        };
        Database::initialize(&paths).await.unwrap()
    }

    #[tokio::test]
    async fn every_allowlisted_setting_exists_and_nothing_else_is_read() {
        let temp = tempfile::tempdir().unwrap();
        let database = database(temp.path()).await;
        // Secret-shaped rows elsewhere in the database must never reach the settings file.
        sqlx::query("UPDATE presentation_settings SET theme_id = 'aurora'")
            .execute(database.pool())
            .await
            .unwrap();
        let text = settings_json(database.pool()).await.unwrap();
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        for (table, columns) in SETTINGS_ALLOWLIST {
            let object = value[table]
                .as_object()
                .unwrap_or_else(|| panic!("{table} is empty"));
            assert_eq!(object.len(), columns.len(), "{table}");
        }
        assert_eq!(value["presentation_settings"]["theme_id"], "aurora");
        for forbidden in [
            "cloud_account",
            "endpoint",
            "credential",
            "token",
            "bindings_json",
        ] {
            assert!(!text.contains(forbidden), "{forbidden} is in the settings");
        }
    }

    #[tokio::test]
    async fn the_zip_masks_the_logs_and_leaves_out_saves_and_accounts() {
        let temp = tempfile::tempdir().unwrap();
        let database = database(temp.path()).await;
        let logs_dir = temp.path().join("logs");
        std::fs::create_dir_all(&logs_dir).unwrap();
        std::fs::write(
            logs_dir.join("shadow-hub.jsonl"),
            "{\"msg\":\"hello a.b@example.org eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln\"}\n",
        )
        .unwrap();
        // A file that is not one of the app's own log files is never included.
        std::fs::write(logs_dir.join("private.txt"), "password=hunter2").unwrap();
        std::fs::write(logs_dir.join("shadow-hub.jsonl.9"), "not a known rotation").unwrap();
        // Saves and the like live elsewhere and are never read.
        let saves = temp.path().join("data/saves");
        std::fs::create_dir_all(&saves).unwrap();
        std::fs::write(saves.join("slot1.sav"), "SYNTHETIC SAVE BYTES").unwrap();
        sqlx::query(
            "INSERT INTO cloud_account(singleton,endpoint,account_id,device_id,credential_ref,recovery_confirmed) \
             VALUES(1,'https://secret-endpoint.example','acct-secret','dev','cred-secret-ref',0)",
        )
        .execute(database.pool())
        .await
        .ok();
        let about = AppAbout {
            version: "0.9.0-beta.2".into(),
            portable: false,
            data_folder: "C:\\Users\\Someone\\AppData\\Local\\SHADOW HUB".into(),
            edition: "beta".into(),
            community: Vec::new(),
        };
        let reader = DiagnosticsLogReader::new(logs_dir);
        let package = collect(database.pool(), &about, &reader, 1_796_473_200)
            .await
            .unwrap();
        let zipped = unzip(&package.zip);
        let names: Vec<&str> = zipped.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(
            names,
            [
                "README.txt",
                "about.txt",
                "settings.json",
                "logs/shadow-hub.jsonl"
            ]
        );
        let everything: String = zipped
            .iter()
            .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
            .collect();
        for secret in [
            "a.b@example.org",
            "eyJhbGci",
            "hunter2",
            "SYNTHETIC SAVE BYTES",
            "secret-endpoint",
            "acct-secret",
            "cred-secret-ref",
            "Someone",
        ] {
            assert!(!everything.contains(secret), "{secret} reached the zip");
        }
        assert!(everything.contains("App version: 0.9.0-beta.2"));
        assert!(everything.contains("Edition: beta"));
        assert!(everything.contains("Database version: "));
        assert!(everything.contains("Exported: 2026-12-05 12:20 UTC"));
        assert!(everything.contains("[email]") && everything.contains("[token]"));
    }
}
