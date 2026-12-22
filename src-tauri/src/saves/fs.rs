//! Windows filesystem boundary. Guards live for the entire operation, not just validation.
use super::model::*;
use crate::infrastructure::{launch::path_key, links};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

pub struct Guards {
    _directories: Vec<File>,
}
pub struct Captured {
    pub entries: Vec<Entry>,
    files: Vec<File>,
    _guards: Vec<Guards>,
}
pub fn check_cancel(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Acquire) {
        Err("save_cancelled".into())
    } else {
        Ok(())
    }
}
pub fn validate(path: &Path) -> Result<()> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err("save_absolute_path_required".into());
    }
    #[cfg(windows)]
    crate::local_achievements::windows::validate_local_path(path)?;
    // From the drive down, so the first thing that is wrong is the one named. Only real links are refused: a
    // OneDrive folder is an ordinary place, whatever Windows marks it with.
    for part in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        match links::kind(part) {
            Ok(links::Kind::Link) => return Err("save_path_link".into()),
            Ok(_) => {}
            Err(error) if links::is_missing(&error) => return Err("save_path_missing".into()),
            Err(_) => return Err("save_path_unavailable".into()),
        }
    }
    Ok(())
}
/// How to open a file for reading: as itself, never through a link. A cloud file is opened the ordinary way,
/// so Windows downloads what is not on this PC; the callers then check that it is still the file at that path.
#[cfg(windows)]
fn open_flags(path: &Path) -> u32 {
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
    match links::kind(path) {
        Ok(links::Kind::Cloud { .. }) => 0,
        _ => FILE_FLAG_OPEN_REPARSE_POINT,
    }
}
/// A file that could not be opened or read: its contents are only in the cloud, or `otherwise`.
fn unread(error: &std::io::Error, online_only: bool, otherwise: &str) -> String {
    if online_only || links::cloud_failure(error) {
        "save_file_online_only".into()
    } else {
        otherwise.into()
    }
}
fn is_online_only(kind: std::io::Result<links::Kind>) -> bool {
    matches!(kind, Ok(links::Kind::Cloud { online_only: true }))
}
#[cfg(windows)]
fn directory(path: &Path) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };
    OpenOptions::new()
        .access_mode(0)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| "save_directory_busy_or_unavailable".into())
}
#[cfg(not(windows))]
fn directory(_: &Path) -> Result<File> {
    Err("save_unsupported_os".into())
}
#[cfg(windows)]
fn identity(file: &File) -> Result<(PathBuf, String)> {
    crate::local_achievements::windows::identity(file)
}
#[cfg(not(windows))]
fn identity(_: &File) -> Result<(PathBuf, String)> {
    Err("save_unsupported_os".into())
}
pub fn guard(path: &Path) -> Result<Guards> {
    validate(path)?;
    let mut directories = Vec::new();
    for ancestor in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let file = directory(ancestor)?;
        let (resolved, _) = identity(&file)?;
        if path_key(&resolved) != path_key(ancestor)
            || !file
                .metadata()
                .map_err(|_| "save_path_unavailable")?
                .is_dir()
        {
            return Err("save_path_changed".into());
        }
        directories.push(file);
    }
    Ok(Guards {
        _directories: directories,
    })
}
pub fn safe_root(path: &Path, data: &Path) -> Result<()> {
    let canonical = match fs::symlink_metadata(path) {
        Ok(_) => {
            validate(path)?;
            fs::canonicalize(path).map_err(|_| "save_root_unavailable")?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let parent = path.parent().ok_or("save_root_unavailable")?;
            validate(parent)?;
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("save_filename")?;
            if !valid_relative(name) {
                return Err("save_unsafe_filename".into());
            }
            fs::canonicalize(parent)
                .map_err(|_| "save_root_unavailable")?
                .join(name)
        }
        Err(_) => return Err("save_root_unavailable".into()),
    };
    let raw = canonical
        .to_string_lossy()
        .replace(r"\\?\", "")
        .to_lowercase();
    if canonical.components().count() < 4 {
        return Err("save_root_too_broad".into());
    }
    let under =
        |child: &str, parent: &str| child == parent || child.starts_with(&format!("{parent}\\"));
    for key in [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
    ] {
        if let Some(value) = std::env::var_os(key) {
            let base = value.to_string_lossy().to_lowercase();
            if raw == base || (key == "SystemRoot" && under(&raw, &base)) {
                return Err("save_protected_root".into());
            }
            if key == "USERPROFILE"
                && [
                    "documents",
                    "saved games",
                    "downloads",
                    "desktop",
                    "appdata",
                ]
                .iter()
                .any(|n| raw == format!("{base}\\{n}"))
            {
                return Err("save_root_too_broad".into());
            }
        }
    }
    let data = fs::canonicalize(data)
        .map_err(|_| "save_storage_unavailable")?
        .to_string_lossy()
        .replace(r"\\?\", "")
        .to_lowercase();
    if under(&raw, &data) || under(&data, &raw) {
        return Err("save_root_overlaps_storage".into());
    }
    Ok(())
}
pub fn approve(path: &Path, data: &Path) -> Result<(String, String, String)> {
    safe_root(path, data)?;
    let kind = if path.is_dir() {
        "directory"
    } else if path.is_file() {
        "file"
    } else {
        return Err("save_root_not_regular".into());
    };
    let anchor = if kind == "directory" {
        path
    } else {
        path.parent().ok_or("save_root_unavailable")?
    };
    let _guard = guard(anchor)?;
    let (canonical, id) = identity(&directory(anchor)?)?;
    let path = if kind == "file" {
        canonical.join(path.file_name().ok_or("save_filename")?)
    } else {
        canonical
    };
    if kind == "file" {
        let _file = open_read(&path)?;
    }
    Ok((
        path.to_str().ok_or("save_path_encoding")?.into(),
        kind.into(),
        id,
    ))
}
pub fn root_guard(root: &Root, data: &Path) -> Result<Guards> {
    let path = Path::new(&root.path);
    safe_root(path, data)?;
    let anchor = if root.kind == "file" {
        path.parent().ok_or("save_root_unavailable")?
    } else {
        path
    };
    let guard = guard(anchor)?;
    if identity(&directory(anchor)?)?.1 != root.identity {
        return Err("save_root_replaced_revalidate".into());
    }
    Ok(guard)
}
#[cfg(windows)]
pub fn open_read(path: &Path) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(open_flags(path))
        .open(path)
        .map_err(|error| {
            unread(
                &error,
                is_online_only(links::kind(path)),
                "save_file_busy_or_unavailable",
            )
        })?;
    let (resolved, _) = identity(&file)?;
    if path_key(&resolved) != path_key(path)
        || !file
            .metadata()
            .map_err(|_| "save_file_unavailable")?
            .is_file()
    {
        return Err("save_file_not_regular".into());
    }
    Ok(file)
}
#[cfg(not(windows))]
pub fn open_read(_: &Path) -> Result<File> {
    Err("save_unsupported_os".into())
}
struct WalkBudget<'a> {
    visited: usize,
    cancel: &'a AtomicBool,
}
fn walk(
    path: &Path,
    relative: &str,
    depth: usize,
    files: &mut Vec<(String, PathBuf)>,
    guards: &mut Vec<Guards>,
    filters: &Filters,
    budget: &mut WalkBudget<'_>,
) -> Result<()> {
    check_cancel(budget.cancel)?;
    budget.visited += 1;
    if budget.visited > 8192 || depth > 16 {
        return Err("save_traversal_limit".into());
    }
    validate(path)?;
    if path.is_dir() {
        guards.push(guard(path)?);
        for child in fs::read_dir(path).map_err(|_| "save_directory_unreadable")? {
            let child = child.map_err(|_| "save_directory_unreadable")?;
            let name = child
                .file_name()
                .into_string()
                .map_err(|_| "save_path_encoding")?;
            if name.starts_with(".shadow-restore-") {
                return Err("save_restore_artifacts_require_recovery".into());
            }
            let rel = if relative.is_empty() {
                name
            } else {
                format!("{relative}/{name}")
            };
            if !valid_relative(&rel) {
                return Err("save_unsafe_filename".into());
            }
            walk(
                &child.path(),
                &rel,
                depth + 1,
                files,
                guards,
                filters,
                budget,
            )?;
        }
    } else if filters.accepts(relative) {
        if files.len() >= MAX_FILES {
            return Err("save_file_count_limit".into());
        }
        files.push((relative.into(), path.into()));
    }
    Ok(())
}
pub fn capture(roots: &[Root], data: &Path, cancel: &AtomicBool) -> Result<Captured> {
    if roots.is_empty() || roots.len() > MAX_ROOTS {
        return Err("save_root_count_limit".into());
    }
    let mut guards = Vec::new();
    let mut files = Vec::new();
    let mut entries = Vec::new();
    let mut keys = BTreeSet::new();
    let mut total = 0u64;
    for root in roots {
        guards.push(root_guard(root, data)?);
        let filters: Filters =
            serde_json::from_str(&root.filters_json).map_err(|_| "invalid_save_filters")?;
        filters.validate()?;
        let path = Path::new(&root.path);
        let mut paths = Vec::new();
        if root.kind == "file" {
            if path.try_exists().map_err(|_| "save_root_unavailable")? {
                paths.push((
                    path.file_name()
                        .and_then(|s| s.to_str())
                        .ok_or("save_filename")?
                        .into(),
                    path.to_owned(),
                ));
            }
        } else {
            walk(
                path,
                "",
                0,
                &mut paths,
                &mut guards,
                &filters,
                &mut WalkBudget { visited: 0, cancel },
            )?;
        }
        for (relative, path) in paths {
            check_cancel(cancel)?;
            if !valid_relative(&relative) || !keys.insert(path_key(&path)) {
                return Err("save_overlapping_or_invalid_path".into());
            }
            let mut file = open_read(&path)?;
            let size = file.metadata().map_err(|_| "save_file_unavailable")?.len();
            total = total.checked_add(size).ok_or("save_size_limit")?;
            if size > MAX_FILE_BYTES || total > MAX_SNAPSHOT_BYTES || entries.len() >= MAX_FILES {
                return Err("save_size_limit".into());
            }
            let hash = hash_file(&mut file, size, cancel)?;
            entries.push(Entry {
                root_id: root.id.clone(),
                path: relative,
                size,
                hash,
            });
            files.push(file);
        }
    }
    let mut paired: Vec<_> = entries.into_iter().zip(files).collect();
    paired.sort_by(|a, b| (&a.0.root_id, &a.0.path).cmp(&(&b.0.root_id, &b.0.path)));
    let (entries, files) = paired.into_iter().unzip();
    Ok(Captured {
        entries,
        files,
        _guards: guards,
    })
}
pub fn hash_file(file: &mut File, expected: u64, cancel: &AtomicBool) -> Result<String> {
    file.rewind().map_err(|_| "save_read_failed")?;
    let mut hash = Sha256::new();
    let mut total = 0u64;
    let mut buffer = [0; 65536];
    loop {
        check_cancel(cancel)?;
        let n = file.read(&mut buffer).map_err(|error| {
            unread(
                &error,
                is_online_only(links::file_kind(file)),
                "save_read_failed",
            )
        })?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > expected {
            return Err("save_unstable_file".into());
        }
        hash.update(&buffer[..n]);
    }
    if total != expected {
        return Err("save_unstable_file".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}
impl Captured {
    /// Import boundary for verified byte handles, not filesystem paths. This is
    /// deliberately transport-agnostic and cannot write into a live save folder.
    pub fn imported(
        entries: Vec<Entry>,
        mut content: std::collections::BTreeMap<String, File>,
        cancel: &AtomicBool,
    ) -> Result<Self> {
        let mut files = Vec::with_capacity(entries.len());
        for entry in &entries {
            let file = content
                .get_mut(&entry.hash)
                .ok_or("save_import_content_missing")?;
            file.rewind().map_err(|_| "save_read_failed")?;
            if hash_file(file, entry.size, cancel)? != entry.hash {
                return Err("save_import_content_corrupt".into());
            }
            files.push(file.try_clone().map_err(|_| "save_read_failed")?);
        }
        Ok(Self {
            entries,
            files,
            _guards: vec![],
        })
    }
    pub fn publish(&mut self, base: &Path, manifest: &Manifest, cancel: &AtomicBool) -> Result<()> {
        manifest.validate()?;
        let _guard = guard(base)?;
        let stage = base.join(format!("staging-{}", manifest.id));
        fs::create_dir(&stage).map_err(|_| "save_stage_create_failed")?;
        let stage_guard = guard(&stage)?;
        for (entry, file) in self.entries.iter().zip(&mut self.files) {
            check_cancel(cancel)?;
            let dest = stage.join(&entry.hash);
            if dest.exists() {
                continue;
            }
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(dest)
                .map_err(|_| "save_storage_write_failed")?;
            file.rewind().map_err(|_| "save_read_failed")?;
            copy_checked(file, &mut output, entry.size, cancel)?;
            output.sync_all().map_err(|_| "save_storage_flush_failed")?;
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(stage.join("manifest.json"))
            .map_err(|_| "save_storage_write_failed")?;
        file.write_all(json(manifest)?.as_bytes())
            .map_err(|_| "save_storage_write_failed")?;
        file.sync_all().map_err(|_| "save_storage_flush_failed")?;
        drop(file);
        check_cancel(cancel)?;
        drop(stage_guard);
        move_new(&stage, &base.join(&manifest.id))
    }
}
/// Bounded copy shared by publication and restore; cancellation never publishes a prefix.
pub fn copy_checked(
    input: &mut impl Read,
    output: &mut impl Write,
    expected: u64,
    cancel: &AtomicBool,
) -> Result<()> {
    if expected > MAX_FILE_BYTES {
        return Err("save_size_limit".into());
    }
    let mut total = 0u64;
    let mut buffer = [0; 65536];
    loop {
        check_cancel(cancel)?;
        let n = input.read(&mut buffer).map_err(|_| "save_read_failed")?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > expected {
            return Err("save_unstable_file".into());
        }
        output
            .write_all(&buffer[..n])
            .map_err(|_| "save_storage_write_failed")?;
    }
    if total != expected {
        return Err("save_unstable_file".into());
    }
    Ok(())
}
/// Unlike std::fs::rename, NEVER replaces an existing destination.
#[cfg(windows)]
pub fn move_new(from: &Path, to: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let from: Vec<_> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        Err("save_move_failed_or_conflict".into())
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
pub fn move_new(_: &Path, _: &Path) -> Result<()> {
    Err("save_unsupported_os".into())
}
pub fn verify(base: &Path, manifest: &Manifest, cancel: &AtomicBool) -> Result<()> {
    manifest.validate()?;
    let dir = base.join(&manifest.id);
    let _guard = guard(&dir)?;
    let mut bytes = Vec::new();
    open_read(&dir.join("manifest.json"))?
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "save_manifest_unreadable")?;
    if bytes.len() > 4 * 1024 * 1024 || bytes != json(manifest)?.as_bytes() {
        return Err("save_manifest_corrupt".into());
    }
    for entry in &manifest.files {
        let mut file = open_read(&dir.join(&entry.hash))?;
        if hash_file(&mut file, entry.size, cancel)? != entry.hash {
            return Err("save_content_corrupt".into());
        }
    }
    Ok(())
}

/// Allocated-file lengths (not filesystem cluster overhead), including staging/orphans.
/// Only the app-owned, flat snapshot directory is visited; never follows links.
pub fn storage_bytes(base: &Path, cancel: &AtomicBool) -> Result<u64> {
    if !base.try_exists().map_err(|_| "save_storage_unavailable")? {
        return Ok(0);
    }
    let _guard = guard(base)?;
    let mut total = 0u64;
    let mut visited = 0usize;
    for directory in fs::read_dir(base).map_err(|_| "save_storage_unavailable")? {
        check_cancel(cancel)?;
        visited += 1;
        if visited > 250_000 {
            return Err("save_storage_inventory_limit".into());
        }
        let path = directory.map_err(|_| "save_storage_unavailable")?.path();
        let _directory = guard(&path)?;
        for file in fs::read_dir(path).map_err(|_| "save_storage_unavailable")? {
            check_cancel(cancel)?;
            visited += 1;
            if visited > 250_000 {
                return Err("save_storage_inventory_limit".into());
            }
            let file = open_read(&file.map_err(|_| "save_storage_unavailable")?.path())?;
            total = total
                .checked_add(
                    file.metadata()
                        .map_err(|_| "save_storage_unavailable")?
                        .len(),
                )
                .ok_or("save_size_limit")?;
        }
    }
    Ok(total)
}

/// DELETE access is kept by this handle, while denying other writers/deleters.
#[cfg(windows)]
pub fn movable(path: &Path, create: bool) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::{
        Foundation::{GENERIC_READ, GENERIC_WRITE},
        Storage::FileSystem::{DELETE, FILE_SHARE_READ},
    };
    let f = OpenOptions::new()
        .read(true)
        .write(create)
        .access_mode(GENERIC_READ | DELETE | if create { GENERIC_WRITE } else { 0 })
        .share_mode(FILE_SHARE_READ)
        .custom_flags(open_flags(path))
        .create_new(create)
        .open(path)
        .map_err(|error| {
            unread(
                &error,
                !create && is_online_only(links::kind(path)),
                "save_restore_file_busy_or_unavailable",
            )
        })?;
    let (resolved, _) = identity(&f)?;
    if path_key(&resolved) != path_key(path)
        || !f.metadata().map_err(|_| "save_file_unavailable")?.is_file()
    {
        return Err("save_restore_path_changed".into());
    }
    Ok(f)
}
#[cfg(not(windows))]
pub fn movable(_: &Path, _: bool) -> Result<File> {
    Err("save_unsupported_os".into())
}
#[cfg(windows)]
pub fn rename_handle(file: &File, to: &Path) -> Result<()> {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FileRenameInfo, SetFileInformationByHandle, FILE_RENAME_INFO,
    };
    if !to.is_absolute() {
        return Err("save_absolute_path_required".into());
    }
    let name: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    let size = std::mem::offset_of!(FILE_RENAME_INFO, FileName) + name.len() * 2;
    // usize storage supplies HANDLE alignment and the flexible-array tail.
    let mut words = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
    unsafe {
        let p = words.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        (*p).FileNameLength = ((name.len() - 1) * 2) as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            std::ptr::addr_of_mut!((*p).FileName).cast::<u16>(),
            name.len(),
        );
        // Zeroed ReplaceIfExists=false: external files are never overwritten.
        if SetFileInformationByHandle(
            file.as_raw_handle() as _,
            FileRenameInfo,
            p.cast(),
            size as u32,
        ) == 0
        {
            return Err("save_restore_rename_conflict".into());
        }
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn rename_handle(_: &File, _: &Path) -> Result<()> {
    Err("save_unsupported_os".into())
}
#[cfg(windows)]
pub fn delete_handle(file: File) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };
    let info = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as _,
            FileDispositionInfo,
            (&info as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    } == 0
    {
        return Err("save_cleanup_pending".into());
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn delete_handle(_: File) -> Result<()> {
    Err("save_unsupported_os".into())
}
