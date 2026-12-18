use super::{source::EmulationSource, template::validate_argument_template};
use crate::sources::local_support::safe_absolute;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use std::{collections::BTreeSet, path::Path, sync::Arc};
use uuid::Uuid;

const MAX_EXTENSIONS: usize = 32;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EmulatorProfileInput {
    pub id: Option<String>,
    pub name: String,
    pub preset_kind: Option<String>,
    pub platform: String,
    pub executable_path: String,
    pub argument_template: String,
    pub working_directory: Option<String>,
    pub supported_extensions: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmulatorProfileView {
    pub id: String,
    pub name: String,
    pub preset_kind: Option<String>,
    pub platform: String,
    pub executable_path: String,
    pub argument_template: String,
    pub working_directory: Option<String>,
    pub supported_extensions: Vec<String>,
    pub status: String,
    pub status_message: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RomSourceInput {
    pub id: Option<String>,
    pub label: String,
    pub directory_path: String,
    pub platform: String,
    pub emulator_profile_id: String,
    pub supported_extensions: Vec<String>,
    pub recursive: bool,
    pub enabled: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RomSourceView {
    pub id: String,
    pub label: String,
    pub directory_path: String,
    pub platform: String,
    pub emulator_profile_id: String,
    pub supported_extensions: Vec<String>,
    pub recursive: bool,
    pub enabled: bool,
    pub status: String,
    pub status_message: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmulatorPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub platform: &'static str,
    pub argument_template: &'static str,
    pub supported_extensions: &'static [&'static str],
    pub documentation_url: &'static str,
    pub note: &'static str,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RomFileView {
    pub id: String,
    pub relative_path: String,
    pub disc_number: Option<i64>,
    pub is_playlist: bool,
    pub available: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmulationGameDetails {
    pub association_id: String,
    pub group_id: String,
    pub source_label: String,
    pub platform: String,
    pub imported_title: String,
    pub user_title_override: Option<String>,
    pub default_profile_id: String,
    pub selected_profile_id: String,
    pub selected_rom_file_id: Option<String>,
    pub files: Vec<RomFileView>,
    pub compatible_profiles: Vec<EmulatorProfileView>,
}

#[derive(Clone)]
pub struct EmulationService {
    pool: SqlitePool,
    source: Arc<EmulationSource>,
}

#[derive(FromRow)]
struct ProfileRow {
    id: String,
    name: String,
    preset_kind: Option<String>,
    platform: String,
    executable_path: String,
    argument_template: String,
    working_directory: Option<String>,
    supported_extensions_json: String,
}

#[derive(FromRow)]
struct SourceRow {
    id: String,
    label: String,
    directory_path: String,
    platform: String,
    emulator_profile_id: String,
    supported_extensions_json: String,
    recursive: bool,
    enabled: bool,
}

impl EmulationService {
    pub fn new(pool: SqlitePool, source: Arc<EmulationSource>) -> Self {
        Self { pool, source }
    }

    pub fn presets() -> &'static [EmulatorPreset] {
        &PRESETS
    }

    pub async fn profiles(&self) -> Result<Vec<EmulatorProfileView>, String> {
        let rows = sqlx::query_as::<_, ProfileRow>(
            "SELECT id,name,preset_kind,platform,executable_path,argument_template,working_directory,supported_extensions_json FROM emulator_profiles ORDER BY lower(name),id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Emulator profiles could not be read.")?;
        rows.into_iter().map(profile_view).collect()
    }

    pub async fn save_profile(
        &self,
        input: EmulatorProfileInput,
    ) -> Result<EmulatorProfileView, String> {
        let normalized = validate_profile(input)?;
        let now = super::scanner::now_ms()?;
        let id = normalized
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let extensions = serde_json::to_string(&normalized.supported_extensions)
            .map_err(|_| "Supported extensions could not be encoded.")?;
        let result = sqlx::query(
            "INSERT INTO emulator_profiles(id,name,preset_kind,platform,executable_path,argument_template,working_directory,supported_extensions_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,preset_kind=excluded.preset_kind,platform=excluded.platform,executable_path=excluded.executable_path,argument_template=excluded.argument_template,working_directory=excluded.working_directory,supported_extensions_json=excluded.supported_extensions_json,updated_at=excluded.updated_at",
        )
        .bind(&id)
        .bind(normalized.name.trim())
        .bind(normalized.preset_kind.as_deref())
        .bind(&normalized.platform)
        .bind(&normalized.executable_path)
        .bind(&normalized.argument_template)
        .bind(normalized.working_directory.as_deref())
        .bind(extensions)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(|error| {
            if error.to_string().contains("FOREIGN KEY") {
                String::from("The profile platform cannot change while ROM sources use it.")
            } else {
                String::from("The emulator profile could not be saved.")
            }
        })?;
        if result.rows_affected() == 0 {
            return Err("The emulator profile was not saved.".into());
        }
        self.source.refresh_cache().await?;
        self.profiles()
            .await?
            .into_iter()
            .find(|profile| profile.id == id)
            .ok_or("The saved emulator profile could not be reloaded.".into())
    }

    pub async fn delete_profile(&self, id: &str) -> Result<(), String> {
        let result = sqlx::query("DELETE FROM emulator_profiles WHERE id=?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|error| {
                if error.to_string().contains("FOREIGN KEY") {
                    String::from("This profile is still used by a ROM source or launch preference.")
                } else {
                    String::from("The emulator profile could not be deleted.")
                }
            })?;
        if result.rows_affected() != 1 {
            return Err("The emulator profile does not exist.".into());
        }
        self.source.refresh_cache().await
    }

    pub async fn rom_sources(&self) -> Result<Vec<RomSourceView>, String> {
        let rows = sqlx::query_as::<_, SourceRow>(
            "SELECT id,label,directory_path,platform,emulator_profile_id,supported_extensions_json,recursive,enabled FROM rom_sources ORDER BY lower(label),id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "ROM sources could not be read.")?;
        rows.into_iter().map(source_view).collect()
    }

    pub async fn save_rom_source(&self, input: RomSourceInput) -> Result<RomSourceView, String> {
        let normalized = validate_rom_source(input)?;
        let profile: (String, String) = sqlx::query_as(
            "SELECT platform,supported_extensions_json FROM emulator_profiles WHERE id=?",
        )
        .bind(&normalized.emulator_profile_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The emulator profile could not be checked.")?
        .ok_or("Choose an existing emulator profile.")?;
        if profile.0 != normalized.platform {
            return Err("The ROM source and emulator profile must use the same platform.".into());
        }
        let profile_extensions = decode_extensions(&profile.1)?;
        if normalized
            .supported_extensions
            .iter()
            .any(|extension| !profile_extensions.contains(extension))
        {
            return Err("ROM source extensions must be supported by the selected profile.".into());
        }
        let now = super::scanner::now_ms()?;
        let id = normalized
            .id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let extensions = serde_json::to_string(&normalized.supported_extensions)
            .map_err(|_| "Supported extensions could not be encoded.")?;
        let directory_key = path_key(&normalized.directory_path);
        sqlx::query(
            "INSERT INTO rom_sources(id,label,directory_path,directory_key,platform,emulator_profile_id,supported_extensions_json,recursive,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,directory_path=excluded.directory_path,directory_key=excluded.directory_key,platform=excluded.platform,emulator_profile_id=excluded.emulator_profile_id,supported_extensions_json=excluded.supported_extensions_json,recursive=excluded.recursive,enabled=excluded.enabled,updated_at=excluded.updated_at",
        )
        .bind(&id)
        .bind(normalized.label.trim())
        .bind(&normalized.directory_path)
        .bind(directory_key)
        .bind(&normalized.platform)
        .bind(&normalized.emulator_profile_id)
        .bind(extensions)
        .bind(normalized.recursive)
        .bind(normalized.enabled)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(|error| {
            if error.to_string().contains("UNIQUE") {
                String::from("That directory is already configured for this platform.")
            } else {
                String::from("The ROM source could not be saved.")
            }
        })?;
        self.source.refresh_cache().await?;
        self.rom_sources()
            .await?
            .into_iter()
            .find(|source| source.id == id)
            .ok_or("The saved ROM source could not be reloaded.".into())
    }

    pub async fn delete_rom_source(&self, id: &str) -> Result<(), String> {
        let groups: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM rom_groups WHERE rom_source_id=?")
                .bind(id)
                .fetch_one(&self.pool)
                .await
                .map_err(|_| "The ROM source could not be checked.")?;
        if groups > 0 {
            return Err("This source has imported games. Disable it to preserve identities, sessions, and user data.".into());
        }
        let result = sqlx::query("DELETE FROM rom_sources WHERE id=?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|_| "The ROM source could not be deleted.")?;
        if result.rows_affected() != 1 {
            return Err("The ROM source does not exist.".into());
        }
        self.source.refresh_cache().await
    }

    pub async fn game_details(&self, association_id: &str) -> Result<EmulationGameDetails, String> {
        let row = sqlx::query_as::<_, (String, String, String, String, String, Option<String>, String, Option<String>, Option<String>)>(
            "SELECT gs.id,g.id,rs.label,rs.platform,g.imported_title,g.user_title_override,rs.emulator_profile_id,p.emulator_profile_id,p.rom_file_id FROM game_sources gs JOIN rom_groups g ON g.id=gs.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id LEFT JOIN rom_launch_preferences p ON p.rom_group_id=g.id WHERE gs.id=? AND gs.source_instance_id=?",
        )
        .bind(association_id)
        .bind(super::SOURCE_INSTANCE_ID)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "Emulation details could not be read.")?
        .ok_or("This is not an emulated game association.")?;
        let files = sqlx::query_as::<_, (String, String, Option<i64>, bool, bool)>(
            "SELECT id,relative_path,disc_number,is_playlist,available FROM rom_files WHERE rom_group_id=? ORDER BY is_playlist DESC,disc_number,normalized_relative_path",
        )
        .bind(&row.1)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "ROM files could not be read.")?
        .into_iter()
        .map(|file| RomFileView { id: file.0, relative_path: file.1, disc_number: file.2, is_playlist: file.3, available: file.4 })
        .collect();
        let profiles = self
            .profiles()
            .await?
            .into_iter()
            .filter(|profile| profile.platform == row.3)
            .collect();
        Ok(EmulationGameDetails {
            association_id: row.0,
            group_id: row.1,
            source_label: row.2,
            platform: row.3,
            imported_title: row.4,
            user_title_override: row.5,
            default_profile_id: row.6.clone(),
            selected_profile_id: row.7.unwrap_or(row.6),
            selected_rom_file_id: row.8,
            files,
            compatible_profiles: profiles,
        })
    }

    pub async fn set_launch_preference(
        &self,
        association_id: &str,
        profile_id: &str,
        rom_file_id: &str,
    ) -> Result<(), String> {
        let valid: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM game_sources gs JOIN rom_groups g ON g.id=gs.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id JOIN emulator_profiles p ON p.id=? AND p.platform=rs.platform JOIN rom_files f ON f.id=? AND f.rom_group_id=g.id WHERE gs.id=? AND gs.source_instance_id=?",
        )
        .bind(profile_id)
        .bind(rom_file_id)
        .bind(association_id)
        .bind(super::SOURCE_INSTANCE_ID)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "The launch selection could not be checked.")?;
        if valid != 1 {
            return Err("Choose a compatible emulator and ROM file for this game.".into());
        }
        let group: String = sqlx::query_scalar("SELECT external_id FROM game_sources WHERE id=?")
            .bind(association_id)
            .fetch_one(&self.pool)
            .await
            .map_err(|_| "The game association no longer exists.")?;
        let now = super::scanner::now_ms()?;
        sqlx::query("INSERT INTO rom_launch_preferences VALUES(?,?,?,?) ON CONFLICT(rom_group_id) DO UPDATE SET emulator_profile_id=excluded.emulator_profile_id,rom_file_id=excluded.rom_file_id,updated_at=excluded.updated_at")
            .bind(group)
            .bind(profile_id)
            .bind(rom_file_id)
            .bind(now)
            .execute(&self.pool)
            .await
            .map_err(|_| "The launch selection could not be saved.")?;
        self.source.refresh_cache().await
    }
}

fn validate_profile(mut input: EmulatorProfileInput) -> Result<EmulatorProfileInput, String> {
    validate_id(input.id.as_deref())?;
    validate_text(&input.name, 128, "profile name")?;
    validate_platform(&input.platform)?;
    if let Some(kind) = &input.preset_kind {
        validate_text(kind, 64, "preset kind")?;
    }
    validate_path(&input.executable_path, "emulator executable")?;
    if !Path::new(&input.executable_path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        return Err("The emulator executable must be an .exe path.".into());
    }
    if let Some(directory) = &input.working_directory {
        validate_path(directory, "working directory")?;
    }
    validate_argument_template(&input.argument_template)?;
    input.platform = input.platform.trim().to_ascii_lowercase();
    input.supported_extensions = normalize_extensions(input.supported_extensions)?;
    Ok(input)
}

fn validate_rom_source(mut input: RomSourceInput) -> Result<RomSourceInput, String> {
    validate_id(input.id.as_deref())?;
    validate_text(&input.label, 128, "ROM source label")?;
    validate_platform(&input.platform)?;
    validate_id(Some(&input.emulator_profile_id))?;
    validate_path(&input.directory_path, "ROM directory")?;
    input.platform = input.platform.trim().to_ascii_lowercase();
    input.supported_extensions = normalize_extensions(input.supported_extensions)?;
    Ok(input)
}

fn validate_path(value: &str, label: &str) -> Result<(), String> {
    if value.chars().count() > 32768 || !safe_absolute(Path::new(value)) {
        return Err(format!(
            "The {label} must be an absolute path without parent traversal."
        ));
    }
    Ok(())
}

fn validate_id(value: Option<&str>) -> Result<(), String> {
    if value.is_some_and(|id| id.trim().is_empty() || id.chars().count() > 128) {
        return Err("A configuration ID is invalid.".into());
    }
    Ok(())
}

fn validate_text(value: &str, maximum: usize, label: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.chars().count() > maximum || value.contains('\0') {
        return Err(format!("The {label} is missing or too long."));
    }
    Ok(())
}

fn validate_platform(value: &str) -> Result<(), String> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("Use a short platform ID containing letters, numbers, '-' or '_'.".into());
    }
    Ok(())
}

fn normalize_extensions(values: Vec<String>) -> Result<Vec<String>, String> {
    if values.is_empty() || values.len() > MAX_EXTENSIONS {
        return Err("Choose 1–32 supported ROM extensions.".into());
    }
    let mut output = BTreeSet::new();
    for value in values {
        let value = value.trim().trim_start_matches('.').to_ascii_lowercase();
        if value.is_empty()
            || value.len() > 16
            || !value.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            return Err("ROM extensions may contain 1–16 ASCII letters or numbers.".into());
        }
        output.insert(value);
    }
    Ok(output.into_iter().collect())
}

fn decode_extensions(json: &str) -> Result<Vec<String>, String> {
    serde_json::from_str(json).map_err(|_| "Stored ROM extensions are invalid.".into())
}

fn path_key(value: &str) -> String {
    value
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn profile_view(row: ProfileRow) -> Result<EmulatorProfileView, String> {
    let executable = Path::new(&row.executable_path);
    let (status, status_message) = if !executable.is_file() {
        (
            "unavailable".into(),
            Some("The configured emulator executable is not available.".into()),
        )
    } else if row
        .working_directory
        .as_deref()
        .is_some_and(|path| !Path::new(path).is_dir())
    {
        (
            "invalid".into(),
            Some("The configured working directory is not available.".into()),
        )
    } else if let Err(error) = validate_argument_template(&row.argument_template) {
        ("invalid".into(), Some(error))
    } else {
        ("available".into(), None)
    };
    Ok(EmulatorProfileView {
        id: row.id,
        name: row.name,
        preset_kind: row.preset_kind,
        platform: row.platform,
        executable_path: row.executable_path,
        argument_template: row.argument_template,
        working_directory: row.working_directory,
        supported_extensions: decode_extensions(&row.supported_extensions_json)?,
        status,
        status_message,
    })
}

fn source_view(row: SourceRow) -> Result<RomSourceView, String> {
    let directory = Path::new(&row.directory_path);
    let (status, status_message) = if !row.enabled {
        ("disabled".into(), None)
    } else if !directory.is_dir() {
        (
            "unavailable".into(),
            Some("The configured ROM directory is not available.".into()),
        )
    } else {
        ("available".into(), None)
    };
    Ok(RomSourceView {
        id: row.id,
        label: row.label,
        directory_path: row.directory_path,
        platform: row.platform,
        emulator_profile_id: row.emulator_profile_id,
        supported_extensions: decode_extensions(&row.supported_extensions_json)?,
        recursive: row.recursive,
        enabled: row.enabled,
        status,
        status_message,
    })
}

const PRESETS: [EmulatorPreset; 8] = [
    EmulatorPreset { id: "retroarch", name: "RetroArch", platform: "libretro", argument_template: "\"{rom}\"", supported_extensions: &["zip", "7z"], documentation_url: "https://docs.libretro.com/guides/cli-intro/", note: "Choose a platform-specific core and add its documented -L arguments before use." },
    EmulatorPreset { id: "pcsx2", name: "PCSX2", platform: "playstation-2", argument_template: "\"{rom}\"", supported_extensions: &["iso", "chd", "cso", "zso", "bin", "cue", "gz"], documentation_url: "https://pcsx2.net/docs/", note: "Uses the documented positional disc-image argument." },
    EmulatorPreset { id: "dolphin", name: "Dolphin", platform: "gamecube", argument_template: "-e \"{rom}\"", supported_extensions: &["iso", "gcm", "rvz", "wbfs", "wad", "dol", "elf"], documentation_url: "https://github.com/dolphin-emu/dolphin#command-line-usage", note: "The -e/--exec option is documented by the Dolphin project." },
    EmulatorPreset { id: "duckstation", name: "DuckStation", platform: "playstation", argument_template: "-- \"{rom}\"", supported_extensions: &["cue", "chd", "iso", "m3u", "pbp"], documentation_url: "https://github.com/stenzek/duckstation/wiki/Command-Line-Arguments", note: "-- ends options before the documented boot filename." },
    EmulatorPreset { id: "ppsspp", name: "PPSSPP", platform: "psp", argument_template: "\"{rom}\"", supported_extensions: &["iso", "cso", "pbp", "elf"], documentation_url: "https://www.ppsspp.org/docs/reference/command-line/", note: "Uses PPSSPP's documented positional FILE argument." },
    EmulatorPreset { id: "mgba", name: "mGBA", platform: "game-boy-advance", argument_template: "\"{rom}\"", supported_extensions: &["gba", "gb", "gbc", "zip", "7z"], documentation_url: "https://github.com/mgba-emu/mgba/blob/master/src/feature/commandline.c", note: "Uses mGBA's documented positional file argument." },
    EmulatorPreset { id: "cemu", name: "Cemu", platform: "wii-u", argument_template: "-g \"{rom}\"", supported_extensions: &["rpx", "wud", "wux", "wua"], documentation_url: "https://github.com/cemu-project/Cemu", note: "Review -g against the installed Cemu version before use; the template remains editable." },
    EmulatorPreset { id: "rpcs3", name: "RPCS3", platform: "playstation-3", argument_template: "--no-gui \"{rom}\"", supported_extensions: &["bin"], documentation_url: "https://wiki.rpcs3.net/index.php?title=Help:Command_line", note: "Boots a game's EBOOT.BIN; --no-gui starts the game without RPCS3's game list." },
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_are_structured_and_templates_validate() {
        assert_eq!(PRESETS.len(), 8);
        for preset in PRESETS {
            assert!(validate_argument_template(preset.argument_template).is_ok());
            assert!(!preset.documentation_url.is_empty());
        }
    }

    #[test]
    fn extensions_are_normalized_deduplicated_and_bounded() {
        assert_eq!(
            normalize_extensions(vec![".ISO".into(), "iso".into(), "ChD".into()]).unwrap(),
            vec!["chd", "iso"]
        );
        assert!(normalize_extensions(vec!["tar.gz".into()]).is_err());
    }
}
