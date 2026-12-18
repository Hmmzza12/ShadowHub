use crate::{
    domain::{
        InstallationObservation, InstallationState, OwnershipState, ScanCompletion, ScanContext,
        ScanObservation, ScanSummary, SourceError, SourceGameRef, SourceInstanceId,
    },
    plugins::ScanSink,
    sources::local_support::safe_absolute,
};
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_FILES: usize = 100_000;
const MAX_DEPTH: usize = 32;
const MAX_SCAN_TIME: Duration = Duration::from_secs(30);
const MAX_PLAYLIST_BYTES: u64 = 256 * 1024;
const MAX_PLAYLIST_ENTRIES: usize = 64;

#[derive(Clone, Debug, FromRow)]
struct Config {
    id: String,
    directory_path: String,
    platform: String,
    supported_extensions_json: String,
    recursive: bool,
}

#[derive(Clone, Debug)]
struct Discovered {
    relative_path: String,
    normalized_relative_path: String,
    file_size: i64,
    modified_at: i64,
    disc_number: Option<i64>,
    is_playlist: bool,
    group_key: String,
    title: String,
}

#[derive(Clone, Debug, FromRow)]
struct GroupRow {
    id: String,
    group_key: String,
    imported_title: String,
    user_title_override: Option<String>,
    directory_path: String,
}

#[derive(Clone, Debug, FromRow)]
struct FileRow {
    id: String,
    relative_path: String,
    available: bool,
}

pub async fn scan(
    pool: &SqlitePool,
    context: &ScanContext,
    sink: &mut dyn ScanSink,
) -> Result<ScanSummary, SourceError> {
    let configs = sqlx::query_as::<_, Config>(
        "SELECT id,directory_path,platform,supported_extensions_json,recursive FROM rom_sources WHERE enabled=1 ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| failed("ROM source configuration could not be read."))?;
    let mut observations = 0_u64;
    let mut batches = 0_u64;
    let mut issues = 0_usize;
    for config in configs {
        if context.is_cancelled() {
            return Err(failed("ROM scan cancelled."));
        }
        let scan_at = now_ms().map_err(|_| failed("The system clock is unavailable."))?;
        let extensions: BTreeSet<String> =
            serde_json::from_str::<Vec<String>>(&config.supported_extensions_json)
                .map_err(|_| failed("Stored ROM extensions are invalid."))?
                .into_iter()
                .collect();
        let config_for_worker = config.clone();
        let context_for_worker = context.clone();
        let discovered = match tokio::task::spawn_blocking(move || {
            discover(&config_for_worker, &extensions, &context_for_worker)
        })
        .await
        {
            Ok(Ok(files)) => files,
            Ok(Err(_)) | Err(_) => {
                issues += 1;
                continue;
            }
        };
        let mut touched_groups = BTreeSet::new();
        for file in discovered {
            if context.is_cancelled() {
                return Err(failed("ROM scan cancelled."));
            }
            match upsert_file(pool, &config, &file, scan_at).await {
                Ok(group) => {
                    touched_groups.insert(group);
                }
                Err(_) => issues += 1,
            }
        }
        // This source directory was traversed completely. Only now may an unseen
        // physical file become unavailable; partial directories never imply removal.
        sqlx::query(
            "UPDATE rom_files SET available=0 WHERE rom_source_id=? AND last_seen_at<? AND available=1",
        )
        .bind(&config.id)
        .bind(scan_at)
        .execute(pool)
        .await
        .map_err(|_| failed("ROM availability could not be reconciled."))?;
        touched_groups.extend(
            sqlx::query_scalar::<_, String>(
                "SELECT id FROM rom_groups WHERE rom_source_id=? ORDER BY id",
            )
            .bind(&config.id)
            .fetch_all(pool)
            .await
            .map_err(|_| failed("ROM groups could not be read."))?,
        );
        let emitted = emit_groups(pool, context, sink, touched_groups).await?;
        observations += emitted.0;
        batches += emitted.1;
    }
    Ok(ScanSummary {
        observations,
        batches,
        completion: if issues == 0 {
            ScanCompletion::Complete
        } else {
            ScanCompletion::Partial {
                reason: format!("{issues} ROM source scopes or files could not be verified."),
            }
        },
    })
}

fn discover(
    config: &Config,
    extensions: &BTreeSet<String>,
    context: &ScanContext,
) -> Result<Vec<Discovered>, String> {
    let root = PathBuf::from(&config.directory_path);
    if !safe_absolute(&root) || !root.is_dir() || reparse(&root) {
        return Err("The ROM directory is missing, inaccessible, or a reparse point.".into());
    }
    let root = root
        .canonicalize()
        .map_err(|_| "The ROM directory could not be canonicalized.")?;
    let deadline = Instant::now() + MAX_SCAN_TIME;
    let mut pending = vec![(root.clone(), 0_usize)];
    let mut visited = 0_usize;
    let mut paths = HashSet::new();
    let mut files = Vec::new();
    // PlayStation 3 games are folders, not files: each game folder is one game (PARAM.SFO's title and
    // title id), and loose files are not games. A folder chosen for one game is that game.
    let ps3 = config.platform == crate::sources::ps3::PLATFORM;
    if ps3 {
        if let Some(found) = ps3_discovered(&root, &root, &config.platform)? {
            return Ok(vec![found]);
        }
    }
    while let Some((directory, depth)) = pending.pop() {
        if context.is_cancelled() {
            return Err("ROM scan cancelled.".into());
        }
        if depth > MAX_DEPTH || Instant::now() > deadline {
            return Err("ROM scan safety limit reached.".into());
        }
        let entries = fs::read_dir(&directory)
            .map_err(|_| "A ROM directory could not be read completely.")?;
        for entry in entries {
            if context.is_cancelled() {
                return Err("ROM scan cancelled.".into());
            }
            visited += 1;
            if visited > MAX_FILES {
                return Err("ROM source contains more than 100,000 entries.".into());
            }
            let entry = entry.map_err(|_| "A ROM directory entry could not be read.")?;
            let path = entry.path();
            if reparse(&path) {
                continue;
            }
            let metadata = entry
                .metadata()
                .map_err(|_| "A ROM entry could not be inspected.")?;
            if metadata.is_dir() {
                // Windows' own hidden system folders (System Volume Information, $RECYCLE.BIN when a whole
                // drive is chosen) hold no games, and reading them is refused: skip them.
                if hidden_system(&metadata) {
                    continue;
                }
                if ps3 {
                    if let Some(found) = ps3_discovered(&path, &root, &config.platform)? {
                        if paths.insert(found.normalized_relative_path.clone()) {
                            files.push(found);
                        }
                        continue;
                    }
                }
                if config.recursive {
                    pending.push((path, depth + 1));
                }
                continue;
            }
            if !metadata.is_file() || ps3 {
                continue;
            }
            let extension = path
                .extension()
                .map(|value| value.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            let playlist = extension == "m3u";
            if !playlist && !extensions.contains(&extension) {
                continue;
            }
            let canonical = path
                .canonicalize()
                .map_err(|_| "A ROM file disappeared during discovery.")?;
            if !canonical.starts_with(&root) {
                return Err("A ROM file escaped its configured directory.".into());
            }
            let relative = canonical
                .strip_prefix(&root)
                .map_err(|_| "A ROM file escaped its configured directory.")?;
            if relative
                .components()
                .any(|component| matches!(component, Component::ParentDir | Component::CurDir))
            {
                return Err("A ROM file contains unsafe traversal components.".into());
            }
            let normalized = relative.to_string_lossy().replace('/', "\\").to_lowercase();
            if !paths.insert(normalized.clone()) {
                continue;
            }
            if playlist {
                validate_playlist(&canonical, &root, extensions)?;
            }
            let (title, disc_number) = title_and_disc(&canonical, playlist);
            let parent = relative
                .parent()
                .unwrap_or_else(|| Path::new(""))
                .to_string_lossy()
                .replace('/', "\\")
                .to_lowercase();
            let group_key = format!("{}|{}|{}", config.platform, parent, normalize_title(&title));
            let modified_at = metadata
                .modified()
                .ok()
                .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
                .and_then(|value| i64::try_from(value.as_millis()).ok())
                .unwrap_or(0);
            files.push(Discovered {
                relative_path: relative.to_string_lossy().replace('/', "\\"),
                normalized_relative_path: normalized,
                file_size: i64::try_from(metadata.len())
                    .map_err(|_| "A ROM file size is too large to represent.")?,
                modified_at,
                disc_number,
                is_playlist: playlist,
                group_key,
                title,
            });
        }
    }
    files.sort_by(|left, right| {
        left.normalized_relative_path
            .cmp(&right.normalized_relative_path)
    });
    Ok(files)
}

fn validate_playlist(
    playlist: &Path,
    root: &Path,
    extensions: &BTreeSet<String>,
) -> Result<(), String> {
    let root = root
        .canonicalize()
        .map_err(|_| "The playlist root could not be canonicalized.")?;
    let mut file = fs::File::open(playlist).map_err(|_| "A playlist could not be opened.")?;
    let mut text = String::new();
    file.by_ref()
        .take(MAX_PLAYLIST_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|_| "A playlist is not valid UTF-8 text.")?;
    if text.len() as u64 > MAX_PLAYLIST_BYTES {
        return Err("A playlist exceeds the 256 KiB safety limit.".into());
    }
    let mut count = 0;
    for line in text.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        count += 1;
        if count > MAX_PLAYLIST_ENTRIES {
            return Err("A playlist contains too many entries.".into());
        }
        let relative = Path::new(line);
        if relative.is_absolute()
            || relative.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
            || relative
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("m3u"))
        {
            return Err("A playlist contains an unsafe or nested path.".into());
        }
        let resolved = playlist.parent().unwrap_or(root.as_path()).join(relative);
        let canonical = resolved
            .canonicalize()
            .map_err(|_| "A playlist entry is missing or inaccessible.")?;
        let extension = canonical
            .extension()
            .map(|value| value.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if !canonical.starts_with(&root) || reparse(&resolved) || !extensions.contains(&extension) {
            return Err("A playlist entry escapes the source or has an unsupported format.".into());
        }
    }
    if count == 0 {
        return Err("A playlist contains no launchable entries.".into());
    }
    Ok(())
}

/// A PS3 game folder inside a ROM folder, as the file RPCS3 boots (its EBOOT.BIN). The group is keyed by
/// title id, so the same game is one game wherever its copy sits.
fn ps3_discovered(
    folder: &Path,
    root: &Path,
    platform: &str,
) -> Result<Option<Discovered>, String> {
    let Some(game) = crate::sources::ps3::game_folder(folder) else {
        return Ok(None);
    };
    if reparse(&game.eboot) {
        return Ok(None);
    }
    let eboot = game
        .eboot
        .canonicalize()
        .map_err(|_| "A PS3 game file disappeared during discovery.")?;
    if !eboot.starts_with(root) {
        return Err("A PS3 game escaped its configured directory.".into());
    }
    let relative = eboot
        .strip_prefix(root)
        .map_err(|_| "A PS3 game escaped its configured directory.")?;
    let metadata = fs::metadata(&eboot).map_err(|_| "A PS3 game file could not be inspected.")?;
    let modified_at = metadata
        .modified()
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .unwrap_or(0);
    Ok(Some(Discovered {
        relative_path: relative.to_string_lossy().replace('/', "\\"),
        normalized_relative_path: relative.to_string_lossy().replace('/', "\\").to_lowercase(),
        file_size: i64::try_from(metadata.len()).map_err(|_| "A PS3 game file is too large.")?,
        modified_at,
        disc_number: None,
        is_playlist: false,
        group_key: format!("{platform}|title|{}", game.title_id),
        title: game.title,
    }))
}

async fn upsert_file(
    pool: &SqlitePool,
    config: &Config,
    file: &Discovered,
    now: i64,
) -> Result<String, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    let existing_group: Option<String> =
        sqlx::query_scalar("SELECT id FROM rom_groups WHERE rom_source_id=? AND group_key=?")
            .bind(&config.id)
            .bind(&file.group_key)
            .fetch_optional(&mut *transaction)
            .await?;
    let group_id = existing_group.unwrap_or_else(|| Uuid::new_v4().to_string());
    sqlx::query("INSERT INTO rom_groups(id,rom_source_id,group_key,imported_title,user_title_override,created_at,updated_at) VALUES(?,?,?,?,NULL,?,?) ON CONFLICT(rom_source_id,group_key) DO UPDATE SET imported_title=excluded.imported_title,updated_at=excluded.updated_at")
        .bind(&group_id).bind(&config.id).bind(&file.group_key).bind(&file.title).bind(now).bind(now).execute(&mut *transaction).await?;
    let stable_group: String =
        sqlx::query_scalar("SELECT id FROM rom_groups WHERE rom_source_id=? AND group_key=?")
            .bind(&config.id)
            .bind(&file.group_key)
            .fetch_one(&mut *transaction)
            .await?;
    let existing = sqlx::query_as::<_, (String, String)>(
        "SELECT id,rom_group_id FROM rom_files WHERE rom_source_id=? AND normalized_relative_path=?",
    )
    .bind(&config.id)
    .bind(&file.normalized_relative_path)
    .fetch_optional(&mut *transaction)
    .await?;
    let (file_id, retained_group) =
        existing.unwrap_or_else(|| (Uuid::new_v4().to_string(), stable_group.clone()));
    // Existing physical identities retain their original group. A scanner rule
    // change must not silently move a user's ROM between canonical games.
    sqlx::query("INSERT INTO rom_files(id,rom_source_id,rom_group_id,relative_path,normalized_relative_path,file_size,modified_at,disc_number,is_playlist,available,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(rom_source_id,normalized_relative_path) DO UPDATE SET relative_path=excluded.relative_path,file_size=excluded.file_size,modified_at=excluded.modified_at,disc_number=excluded.disc_number,is_playlist=excluded.is_playlist,available=1,last_seen_at=excluded.last_seen_at")
        .bind(file_id).bind(&config.id).bind(&retained_group).bind(&file.relative_path).bind(&file.normalized_relative_path).bind(file.file_size).bind(file.modified_at).bind(file.disc_number).bind(file.is_playlist).bind(now).execute(&mut *transaction).await?;
    transaction.commit().await?;
    Ok(retained_group)
}

async fn emit_groups(
    pool: &SqlitePool,
    context: &ScanContext,
    sink: &mut dyn ScanSink,
    groups: BTreeSet<String>,
) -> Result<(u64, u64), SourceError> {
    let mut pending = Vec::new();
    let mut observations = 0_u64;
    let mut batches = 0_u64;
    for group_id in groups {
        if context.is_cancelled() {
            return Err(failed("ROM scan cancelled."));
        }
        let group = sqlx::query_as::<_, GroupRow>(
            "SELECT g.id,g.group_key,g.imported_title,g.user_title_override,rs.directory_path FROM rom_groups g JOIN rom_sources rs ON rs.id=g.rom_source_id WHERE g.id=?",
        )
        .bind(&group_id)
        .fetch_one(pool)
        .await
        .map_err(|_| failed("A ROM group could not be read."))?;
        let files = sqlx::query_as::<_, FileRow>(
            "SELECT id,relative_path,available FROM rom_files WHERE rom_group_id=? ORDER BY normalized_relative_path",
        )
        .bind(&group_id)
        .fetch_all(pool)
        .await
        .map_err(|_| failed("ROM files could not be read."))?;
        let installations = files
            .into_iter()
            .map(|file| InstallationObservation {
                location_key: file.id,
                state: if file.available {
                    InstallationState::Installed
                } else {
                    InstallationState::NotInstalled
                },
                install_path: file
                    .available
                    .then(|| Path::new(&group.directory_path).join(file.relative_path)),
            })
            .collect();
        pending.push(ScanObservation {
            reported_playtime_ms: None,
            reported_last_played_at: None,
            // A PS3 game reports its title id, so the copy RPCS3 lists is the same library game.
            identifiers: group
                .group_key
                .split_once("|title|")
                .filter(|(platform, id)| {
                    *platform == crate::sources::ps3::PLATFORM
                        && crate::sources::ps3::valid_title_id(id)
                })
                .map(|(_, id)| crate::domain::ExternalIdentifier {
                    namespace: crate::sources::ps3::TITLE_ID_NAMESPACE.into(),
                    value: id.into(),
                })
                .into_iter()
                .collect(),
            game: SourceGameRef {
                source_instance_id: SourceInstanceId::new(super::SOURCE_INSTANCE_ID),
                source_game_id: group.id,
            },
            title: Some(group.user_title_override.unwrap_or(group.imported_title)),
            ownership: OwnershipState::Accessible,
            installations,
        });
        if pending.len() == context.max_batch_size().get() {
            observations += pending.len() as u64;
            sink.send(context.batch(std::mem::take(&mut pending))?)
                .await?;
            batches += 1;
        }
    }
    if !pending.is_empty() {
        observations += pending.len() as u64;
        sink.send(context.batch(pending)?).await?;
        batches += 1;
    }
    Ok((observations, batches))
}

fn title_and_disc(path: &Path, playlist: bool) -> (String, Option<i64>) {
    let mut title = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .trim()
        .to_owned();
    let mut disc = None;
    if !playlist {
        if let Some((base, value)) = strip_disc_suffix(&title) {
            title = base;
            disc = Some(value);
        }
    }
    while let Some((base, tag)) = strip_final_tag(&title) {
        let normalized = tag.trim().to_ascii_lowercase();
        if is_region_or_revision(&normalized) {
            title = base;
        } else {
            break;
        }
    }
    let title = title.trim_matches([' ', '-', '_']).trim().to_owned();
    if title.is_empty() {
        (
            path.file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            disc,
        )
    } else {
        (title, disc)
    }
}

fn strip_disc_suffix(value: &str) -> Option<(String, i64)> {
    let lower = value.to_ascii_lowercase();
    for (prefix, suffix) in [
        (" (disc ", ")"),
        (" (disk ", ")"),
        (" [disc ", "]"),
        (" [disk ", "]"),
    ] {
        if lower.ends_with(suffix) {
            let start = lower.rfind(prefix)?;
            let number = lower[start + prefix.len()..lower.len() - suffix.len()]
                .parse::<i64>()
                .ok()?;
            if (1..=99).contains(&number) {
                return Some((value[..start].to_owned(), number));
            }
        }
    }
    for prefix in [" cd", " disc ", " disk "] {
        if let Some(start) = lower.rfind(prefix) {
            let number = lower[start + prefix.len()..].parse::<i64>().ok()?;
            if (1..=99).contains(&number) {
                return Some((value[..start].to_owned(), number));
            }
        }
    }
    None
}

fn strip_final_tag(value: &str) -> Option<(String, String)> {
    let value = value.trim_end();
    let (open, close) = match value.chars().last()? {
        ')' => ('(', ')'),
        ']' => ('[', ']'),
        _ => return None,
    };
    let start = value.rfind(open)?;
    Some((
        value[..start].trim_end().to_owned(),
        value[start + 1..value.len() - close.len_utf8()].to_owned(),
    ))
}

fn is_region_or_revision(value: &str) -> bool {
    matches!(
        value,
        "usa" | "us" | "europe" | "eu" | "japan" | "jp" | "world" | "asia" | "korea"
    ) || value.starts_with("rev ")
        || value.starts_with("revision ")
        || (value.starts_with('v')
            && value.len() > 1
            && value[1..]
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'.'))
}

fn normalize_title(value: &str) -> String {
    value
        .chars()
        .flat_map(char::to_lowercase)
        .map(|character| {
            if character.is_alphanumeric() {
                character
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn hidden_system(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x6 == 0x6
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

/// "Found N games in this folder" (Add a ROM folder): the same walk and limits as a scan, but nothing is
/// written. Files with the same name in the same folder (a .cue and its .bin, discs) count as one game.
pub fn count_games(
    directory: &str,
    platform: &str,
    extensions: &[String],
    recursive: bool,
) -> Result<usize, String> {
    let extensions: BTreeSet<String> = extensions
        .iter()
        .map(|value| value.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|value| !value.is_empty())
        .collect();
    if extensions.is_empty() && platform != crate::sources::ps3::PLATFORM {
        return Ok(0);
    }
    let config = Config {
        id: String::new(),
        directory_path: directory.into(),
        platform: platform.into(),
        supported_extensions_json: String::new(),
        recursive,
    };
    let context = ScanContext::new(std::num::NonZeroUsize::MIN);
    let files = discover(&config, &extensions, &context)?;
    Ok(files
        .iter()
        .map(|file| file.group_key.as_str())
        .collect::<BTreeSet<_>>()
        .len())
}

fn reparse(path: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return true;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(crate) fn now_ms() -> Result<i64, String> {
    let value = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The system clock is before the Unix epoch.")?
        .as_millis();
    i64::try_from(value).map_err(|_| "The current timestamp is too large.".into())
}

fn failed(reason: &str) -> SourceError {
    SourceError::ScanFailed {
        reason: reason.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disc_region_revision_normalization_is_conservative() {
        assert_eq!(
            title_and_disc(Path::new("Game (USA) (Rev A) (Disc 2).chd"), false),
            ("Game".into(), Some(2))
        );
        assert_eq!(
            title_and_disc(Path::new("Game (Hack) [T-En] CD1.iso"), false),
            ("Game (Hack) [T-En]".into(), Some(1))
        );
        assert_eq!(
            title_and_disc(Path::new("Game Demo (USA).iso"), false).0,
            "Game Demo"
        );
    }

    #[test]
    fn playlists_reject_escape_nested_and_unsupported_entries() {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path();
        fs::write(root.join("disc.iso"), b"").unwrap();
        let extensions = BTreeSet::from(["iso".into()]);
        for (contents, valid) in [
            ("disc.iso\n", true),
            ("../disc.iso\n", false),
            ("nested.m3u\n", false),
            ("missing.iso\n", false),
        ] {
            let list = root.join("game.m3u");
            fs::write(&list, contents).unwrap();
            assert_eq!(validate_playlist(&list, root, &extensions).is_ok(), valid);
        }
    }
}
