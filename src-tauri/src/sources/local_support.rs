//! Small shared boundary for blocking, read-only local discovery.
use crate::{
    domain::{
        InstallationObservation, InstallationState, OwnershipState, ScanCompletion, ScanContext,
        ScanObservation, ScanSummary, SourceError, SourceGameRef, SourceInstanceId, SourceTypeId,
    },
    plugins::{InstalledCopy, Presence, ScanSink, SourceCapabilities, SourceDescriptor},
};
use std::{
    collections::BTreeMap,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

pub fn descriptor(id: &str, label: &str) -> SourceDescriptor {
    SourceDescriptor {
        source_type_id: SourceTypeId::new(id),
        display_name: label.into(),
        capabilities: SourceCapabilities {
            library_scan: true,
            launch_target: false,
        },
        required_configuration: vec![],
    }
}

pub fn safe_absolute(path: &Path) -> bool {
    path.is_absolute()
        && !path
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
}

/// Whether a program carries an icon of its own (a real game's program almost always does; a helper often
/// does not). Only the icon table is counted: the file is not run, and nothing is drawn.
#[cfg(windows)]
pub fn has_icon(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: `wide` is a NUL-terminated path; with index -1 and no output buffers Windows only counts.
    let count = unsafe {
        windows_sys::Win32::UI::Shell::ExtractIconExW(
            wide.as_ptr(),
            -1,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        )
    };
    // Windows answers u32::MAX when the file cannot be read as a program.
    count > 0 && count != u32::MAX
}

#[cfg(not(windows))]
pub fn has_icon(_path: &Path) -> bool {
    false
}

pub fn launch_id<'a>(
    game: &'a SourceGameRef,
    instance: &SourceInstanceId,
    numeric: bool,
) -> Result<&'a str, SourceError> {
    let id = game.source_game_id.as_str();
    if &game.source_instance_id != instance
        || id.is_empty()
        || id.len() > 128
        || !id.bytes().all(|c| {
            if numeric {
                c.is_ascii_digit()
            } else {
                c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b':')
            }
        })
        || (numeric && id.parse::<u64>().map_or(true, |n| n == 0))
    {
        return Err(SourceError::Unavailable {
            reason: "Invalid source-specific launch identity.".into(),
        });
    }
    Ok(id)
}

pub fn read_text(path: &Path) -> io::Result<String> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    let file = std::fs::File::open(path)?;
    let mut data = String::new();
    file.take(LIMIT + 1).read_to_string(&mut data)?;
    if data.len() as u64 > LIMIT {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "manifest exceeds size limit",
        ));
    }
    Ok(data)
}

pub fn installed(
    instance: &SourceInstanceId,
    id: String,
    title: String,
    path: PathBuf,
) -> Result<ScanObservation, SourceError> {
    if id.trim().is_empty() || title.trim().is_empty() || !safe_absolute(&path) {
        return Err(failure(
            "Invalid source identity, title, or installation path.",
        ));
    }
    Ok(ScanObservation {
        reported_playtime_ms: None,
        reported_last_played_at: None,
        identifiers: vec![],
        game: SourceGameRef {
            source_instance_id: instance.clone(),
            source_game_id: id,
        },
        title: Some(title),
        ownership: OwnershipState::Unknown,
        installations: vec![InstallationObservation {
            location_key: path.to_string_lossy().replace('/', "\\").to_lowercase(),
            state: if path.is_dir() {
                InstallationState::Installed
            } else {
                InstallationState::Unknown
            },
            install_path: Some(path),
        }],
    })
}

/// Whether the game's folder is still there and holds anything. Only "not found" counts as gone: a folder
/// that cannot be read keeps what the library knew.
pub fn folder_presence(copy: &InstalledCopy) -> Presence {
    match &copy.install_path {
        Some(folder) => folder_state(folder),
        None => Presence::Unknown,
    }
}

pub fn folder_state(folder: &Path) -> Presence {
    if !safe_absolute(folder) {
        return Presence::Unknown;
    }
    match std::fs::read_dir(folder) {
        // Uninstallers often leave the empty folder behind.
        Ok(mut entries) => match entries.next() {
            None => Presence::Gone,
            Some(_) => Presence::Present,
        },
        Err(error) => missing(&error),
    }
}

/// Whether a file (a program, a ROM) is still there.
pub fn file_state(file: &Path) -> Presence {
    if !safe_absolute(file) {
        return Presence::Unknown;
    }
    match std::fs::metadata(file) {
        Ok(meta) if meta.is_file() => Presence::Present,
        Ok(_) => Presence::Gone,
        Err(error) => missing(&error),
    }
}

fn missing(error: &io::Error) -> Presence {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => Presence::Gone,
        _ => Presence::Unknown,
    }
}

/// Lower case, backslashes, no trailing separator: two spellings of one folder compare equal.
pub fn folder_key(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// The presence of a copy whose store keeps a list of what is installed. Leftover files do not make a game
/// installed when the store no longer lists it; but that is only believed of a list read whole (`complete`).
/// Otherwise the folder alone decides, and one that is still there proves nothing.
pub fn listed_presence(copy: &InstalledCopy, known: &[ListedInstall], complete: bool) -> Presence {
    let folder = folder_presence(copy);
    let here = copy.install_path.as_deref().map(folder_key);
    let mut elsewhere = false;
    for entry in known.iter().filter(|entry| entry.id == copy.source_game_id) {
        if here.as_deref() == Some(folder_key(&entry.folder).as_str()) {
            return match folder {
                Presence::Present if !entry.ready => Presence::Unknown,
                state => state,
            };
        }
        elsewhere |= entry.ready && folder_state(&entry.folder) == Presence::Present;
    }
    if elsewhere {
        return Presence::FoundElsewhere;
    }
    if copy.install_path.is_none() {
        return Presence::Unknown;
    }
    if complete || folder == Presence::Gone {
        Presence::Gone
    } else {
        Presence::Unknown
    }
}

/// `listed_presence` for every copy, with the list read off the async threads.
pub async fn listed_presences<F>(copies: Vec<InstalledCopy>, read: F) -> Vec<Presence>
where
    F: FnOnce() -> (Vec<ListedInstall>, bool) + Send + 'static,
{
    let count = copies.len();
    tokio::task::spawn_blocking(move || {
        let (known, complete) = read();
        copies
            .iter()
            .map(|copy| listed_presence(copy, &known, complete))
            .collect()
    })
    .await
    .unwrap_or_else(|_| vec![Presence::Unknown; count])
}

/// One installed game in a store's own list.
#[derive(Clone, Debug)]
pub struct ListedInstall {
    pub id: String,
    pub folder: PathBuf,
    pub ready: bool,
}

pub fn failure(reason: &str) -> SourceError {
    SourceError::ScanFailed {
        reason: reason.into(),
    }
}

pub async fn stream_local<F>(
    context: &ScanContext,
    sink: &mut dyn ScanSink,
    scan: F,
) -> Result<ScanSummary, SourceError>
where
    F: FnOnce(&mut dyn FnMut(ScanObservation) -> bool) -> Result<usize, SourceError>
        + Send
        + 'static,
{
    let (sender, mut receiver) = tokio::sync::mpsc::channel(100);
    let worker =
        tokio::task::spawn_blocking(move || scan(&mut |game| sender.blocking_send(game).is_ok()));
    let mut pending = Vec::new();
    let mut observations = 0;
    let mut batches = 0;
    while let Some(game) = receiver.recv().await {
        pending.push(game);
        if pending.len() == context.max_batch_size().get() {
            observations += pending.len() as u64;
            sink.send(context.batch(std::mem::take(&mut pending))?)
                .await?;
            batches += 1;
        }
    }
    // Commit valid observations even when a later file fails.
    if !pending.is_empty() {
        observations += pending.len() as u64;
        sink.send(context.batch(pending)?).await?;
        batches += 1;
    }
    let issues = worker
        .await
        .map_err(|_| failure("Local discovery worker failed."))??;
    Ok(ScanSummary {
        observations,
        batches,
        completion: if issues == 0 {
            ScanCompletion::Complete
        } else {
            ScanCompletion::Partial {
                reason: format!("{issues} local discovery entries could not be verified."),
            }
        },
    })
}

#[derive(Clone, Debug, Default)]
pub struct RegistryEntry {
    pub key: String,
    pub values: BTreeMap<String, String>,
}

pub trait RegistryReader: Send + Sync {
    fn children(&self, path: &str, fields: &[&str]) -> Result<Vec<RegistryEntry>, SourceError>;
}

/// Read-only HKEY_LOCAL_MACHINE reader.
pub struct NativeRegistry;
/// Read-only HKEY_CURRENT_USER reader (per-user installs register their uninstallers here).
pub struct NativeUserRegistry;

#[cfg(windows)]
impl RegistryReader for NativeRegistry {
    fn children(&self, path: &str, fields: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        native_children(
            windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE,
            path,
            fields,
        )
    }
}

#[cfg(windows)]
impl RegistryReader for NativeUserRegistry {
    fn children(&self, path: &str, fields: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        native_children(
            windows_sys::Win32::System::Registry::HKEY_CURRENT_USER,
            path,
            fields,
        )
    }
}

#[cfg(windows)]
fn native_children(
    root: windows_sys::Win32::System::Registry::HKEY,
    path: &str,
    fields: &[&str],
) -> Result<Vec<RegistryEntry>, SourceError> {
    {
        use windows_sys::Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
            System::Registry::*,
        };
        fn wide(s: &str) -> Vec<u16> {
            s.encode_utf16().chain(Some(0)).collect()
        }
        struct Key(HKEY);
        impl Drop for Key {
            fn drop(&mut self) {
                unsafe {
                    RegCloseKey(self.0);
                }
            }
        }
        let mut handle = std::ptr::null_mut();
        // Read-only handle; no writes to launcher registry data.
        let status = unsafe { RegOpenKeyExW(root, wide(path).as_ptr(), 0, KEY_READ, &mut handle) };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(vec![]);
        }
        if status != ERROR_SUCCESS {
            return Err(failure("Launcher registry cannot be read."));
        }
        let key = Key(handle);
        let mut output = Vec::new();
        for index in 0..100_000 {
            let mut name = [0u16; 256];
            let mut length = name.len() as u32;
            let status = unsafe {
                RegEnumKeyExW(
                    key.0,
                    index,
                    name.as_mut_ptr(),
                    &mut length,
                    std::ptr::null(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            if status == ERROR_NO_MORE_ITEMS {
                return Ok(output);
            }
            if status != ERROR_SUCCESS {
                return Err(failure("Launcher registry enumeration failed."));
            }
            let name = String::from_utf16(&name[..length as usize])
                .map_err(|_| failure("Invalid registry key."))?;
            let mut entry = RegistryEntry {
                key: name.clone(),
                ..Default::default()
            };
            for field in fields {
                let mut buffer = vec![0u16; 32768];
                let mut size = (buffer.len() * 2) as u32;
                let status = unsafe {
                    RegGetValueW(
                        key.0,
                        wide(&name).as_ptr(),
                        wide(field).as_ptr(),
                        RRF_RT_REG_SZ,
                        std::ptr::null_mut(),
                        buffer.as_mut_ptr().cast(),
                        &mut size,
                    )
                };
                if status == ERROR_FILE_NOT_FOUND {
                    continue;
                }
                if status != ERROR_SUCCESS {
                    return Err(failure("Launcher registry value cannot be read."));
                }
                let len = buffer.iter().position(|x| *x == 0).unwrap_or(buffer.len());
                let value = String::from_utf16(&buffer[..len])
                    .map_err(|_| failure("Invalid registry value."))?;
                entry.values.insert((*field).into(), value);
            }
            output.push(entry);
        }
        Err(failure("Launcher registry exceeds discovery bound."))
    }
}

#[cfg(not(windows))]
impl RegistryReader for NativeRegistry {
    fn children(&self, _path: &str, _fields: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        Ok(vec![])
    }
}

#[cfg(not(windows))]
impl RegistryReader for NativeUserRegistry {
    fn children(&self, _path: &str, _fields: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        Ok(vec![])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_reject_relative_and_parent_traversal() {
        assert!(!safe_absolute(Path::new("relative")));
        assert!(!safe_absolute(Path::new("C:\\Games\\..\\secret")));
        assert!(safe_absolute(Path::new("C:\\Games Ω\\Game")));
    }
    #[test]
    fn local_text_read_is_bounded() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("large");
        std::fs::write(&file, vec![b'a'; 4 * 1024 * 1024 + 1]).unwrap();
        assert!(read_text(&file).is_err());
    }
}
