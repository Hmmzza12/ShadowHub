//! OS dispatch and process inspection boundary. Never constructs shell commands.
use crate::domain::LaunchTarget;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

pub trait Launcher: Send + Sync {
    fn validate(&self, target: &LaunchTarget) -> Result<(), String>;
    fn dispatch(&self, target: &LaunchTarget) -> Result<DispatchEvidence, String>;
    /// Starts a program with administrator rights (Windows asks the person each time). A target that is not a
    /// program starts as it always does.
    fn dispatch_elevated(&self, target: &LaunchTarget) -> Result<DispatchEvidence, String> {
        self.dispatch(target)
    }
}
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct DispatchEvidence {
    pub process_id: Option<u32>,
    pub image_path: Option<PathBuf>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProcessInfo {
    pub process_id: u32,
    pub path: PathBuf,
}
#[derive(Clone, Debug, Default)]
pub struct ProcessSnapshot {
    pub processes: Vec<ProcessInfo>,
    pub paths: Vec<PathBuf>,
    /// Names whose full path could not be queried. Never infer absence from these.
    pub unresolved_names: Vec<String>,
}
pub trait ProcessEnumerator: Send + Sync {
    fn snapshot(&self) -> Result<ProcessSnapshot, String>;
}

/// Windows ordinal, case-insensitive path ordering (not Unicode lowercase expansion).
#[derive(Clone, Debug, Eq)]
pub struct PathKey(Vec<u16>);
impl Ord for PathKey {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Globalization::CompareStringOrdinal;
            let result = unsafe {
                CompareStringOrdinal(
                    self.0.as_ptr(),
                    self.0.len() as i32,
                    other.0.as_ptr(),
                    other.0.len() as i32,
                    1,
                )
            };
            match result {
                1 => std::cmp::Ordering::Less,
                2 => std::cmp::Ordering::Equal,
                3 => std::cmp::Ordering::Greater,
                _ => self.0.cmp(&other.0),
            }
        }
        #[cfg(not(windows))]
        {
            self.0.cmp(&other.0)
        }
    }
}
impl PartialOrd for PathKey {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl PartialEq for PathKey {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == std::cmp::Ordering::Equal
    }
}
pub fn path_key(path: &Path) -> PathKey {
    #[cfg(windows)]
    let mut wide: Vec<u16> = {
        use std::os::windows::ffi::OsStrExt;
        path.as_os_str().encode_wide().collect()
    };
    #[cfg(not(windows))]
    let mut wide: Vec<u16> = path
        .to_string_lossy()
        .to_lowercase()
        .encode_utf16()
        .collect();
    if wide.starts_with(&[92, 92, 63, 92, 85, 78, 67, 92]) {
        wide.splice(..8, [92, 92]);
    } else if wide.starts_with(&[92, 92, 63, 92]) {
        wide.drain(..4);
    }
    for c in &mut wide {
        if *c == 47 {
            *c = 92;
        }
    }
    PathKey(wide)
}
pub fn reparse(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return true;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
fn junk(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    ["unins", "setup", "crash", "vcredist", "dxsetup"]
        .iter()
        .any(|p| name.starts_with(p))
        || name.contains("_launcher_installer")
        || matches!(
            name.as_str(),
            "redist"
                | "_commonredist"
                | "thirdparty"
                | "directx"
                | "$recycle.bin"
                | "system volume information"
        )
}

pub fn candidates(roots: &[PathBuf], cancelled: &AtomicBool) -> Result<Vec<PathBuf>, String> {
    if roots.is_empty() || roots.len() > 16 {
        return Err("No installed directory, or too many installation roots.".into());
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    let mut found = BTreeSet::new();
    let mut visited = 0;
    for root in roots {
        if !root.is_absolute() || root.ancestors().any(reparse) {
            return Err(
                "Installed path is unsafe, inaccessible, or traverses a reparse point.".into(),
            );
        }
        let root = root
            .canonicalize()
            .map_err(|_| "Installed directory is unavailable.")?;
        let mut pending = vec![(root.clone(), 0)];
        while let Some((dir, depth)) = pending.pop() {
            if depth > 32 {
                return Err("Candidate discovery depth limit reached.".into());
            }
            for entry in
                std::fs::read_dir(dir).map_err(|_| "Candidate directory cannot be read.")?
            {
                if cancelled.load(Ordering::Relaxed) {
                    return Err("Candidate discovery cancelled.".into());
                }
                visited += 1;
                if visited > 100_000 || std::time::Instant::now() > deadline {
                    return Err("Candidate discovery safety limit reached.".into());
                }
                let path = entry.map_err(|_| "Candidate entry cannot be read.")?.path();
                std::fs::symlink_metadata(&path)
                    .map_err(|_| "Candidate entry cannot be inspected safely.")?;
                if junk(&path) || reparse(&path) {
                    continue;
                }
                let meta =
                    std::fs::metadata(&path).map_err(|_| "Candidate metadata cannot be read.")?;
                if meta.is_dir() {
                    pending.push((path, depth + 1));
                } else if meta.is_file()
                    && path
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
                {
                    let path = path
                        .canonicalize()
                        .map_err(|_| "Candidate executable disappeared.")?;
                    if !path.starts_with(&root) {
                        return Err("Candidate escaped its installation root.".into());
                    }
                    found.insert(path);
                    if found.len() > 2048 {
                        return Err(
                            "Too many executable candidates; narrow the installed directory."
                                .into(),
                        );
                    }
                }
            }
        }
    }
    if found.is_empty() {
        return Err("No safe executable candidates found; tracking cannot be verified.".into());
    }
    Ok(found.into_iter().collect())
}

pub struct NativeLauncher;
pub struct NativeProcesses;

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
        System::{Diagnostics::ToolHelp::*, Threading::*},
        UI::{Shell::*, WindowsAndMessaging::SW_SHOWNORMAL},
    };
    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(Some(0)).collect()
    }
    impl Launcher for NativeLauncher {
        fn validate(&self, target: &LaunchTarget) -> Result<(), String> {
            match target {
                LaunchTarget::Executable {
                    program,
                    arguments,
                    working_directory,
                } => {
                    if !program.is_absolute()
                        || !program.is_file()
                        || program.ancestors().any(reparse)
                        || !program
                            .extension()
                            .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
                        || arguments.len() > 64
                        || arguments.iter().any(|a| a.encode_wide().any(|c| c == 0))
                        || working_directory.as_deref().is_some_and(|directory| {
                            !directory.is_absolute()
                                || !directory.is_dir()
                                || directory.ancestors().any(reparse)
                        })
                    {
                        return Err("Invalid executable target or arguments.".into());
                    }
                    Ok(())
                }
                LaunchTarget::Uri(uri) => {
                    let scheme = uri
                        .split_once("://")
                        .map(|x| x.0)
                        .ok_or("Invalid launch URI.")?;
                    if uri.len() > 2048
                        || !scheme.bytes().all(|c| {
                            c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'.' || c == b'-'
                        })
                        || !matches!(
                            scheme,
                            "steam"
                                | "com.epicgames.launcher"
                                | "goggalaxy"
                                | "uplay"
                                | "origin2"
                                | "battlenet"
                        )
                        || uri.chars().any(|c| {
                            c.is_control() || c.is_whitespace() || matches!(c, '"' | '\'' | '\\')
                        })
                    {
                        return Err("Unsafe or unsupported launch URI.".into());
                    }
                    let scheme = wide(scheme.as_ref());
                    let mut size = 32768u32;
                    let mut buffer = vec![0u16; size as usize];
                    // Ask Windows for the registered protocol handler; never execute registry text.
                    let result = unsafe {
                        AssocQueryStringW(
                            ASSOCF_IS_PROTOCOL,
                            ASSOCSTR_EXECUTABLE,
                            scheme.as_ptr(),
                            ptr::null(),
                            buffer.as_mut_ptr(),
                            &mut size,
                        )
                    };
                    if result != 0 {
                        return Err("This launch protocol has no usable installed handler.".into());
                    }
                    Ok(())
                }
            }
        }
        fn dispatch_elevated(&self, target: &LaunchTarget) -> Result<DispatchEvidence, String> {
            self.validate(target)?;
            match target {
                LaunchTarget::Executable {
                    program,
                    arguments,
                    working_directory,
                } => self.start_elevated(program, arguments, working_directory.as_deref()),
                LaunchTarget::Uri(_) => self.dispatch(target),
            }
        }
        fn dispatch(&self, target: &LaunchTarget) -> Result<DispatchEvidence, String> {
            self.validate(target)?;
            match target {
                LaunchTarget::Executable {
                    program,
                    arguments,
                    working_directory,
                } => {
                    let image_path = program
                        .canonicalize()
                        .map_err(|_| "Executable path could not be verified.")?;
                    let child = std::process::Command::new(&image_path)
                        .args(arguments)
                        .current_dir(
                            working_directory
                                .as_deref()
                                .or_else(|| image_path.parent())
                                .ok_or("Missing executable parent.")?,
                        )
                        .spawn()
                        .map_err(|_| "Executable could not be started.")?;
                    Ok(DispatchEvidence {
                        process_id: Some(child.id()),
                        image_path: Some(image_path),
                    })
                }
                LaunchTarget::Uri(uri) => {
                    let uri = wide(uri.as_ref());
                    let verb = wide("open".as_ref());
                    let result = unsafe {
                        ShellExecuteW(
                            ptr::null_mut(),
                            verb.as_ptr(),
                            uri.as_ptr(),
                            ptr::null(),
                            ptr::null(),
                            SW_SHOWNORMAL,
                        )
                    };
                    if result as isize <= 32 {
                        return Err("Windows could not dispatch the launch request.".into());
                    }
                    Ok(DispatchEvidence::default())
                }
            }
        }
    }
    const BACKSLASH: u16 = 0x5C;
    /// One word as the command line wants it: quoted when it holds spaces or quotes, quotes and the backslashes
    /// before them escaped (the rules every Windows program parses its arguments by).
    fn quote(argument: &std::ffi::OsStr) -> Vec<u16> {
        let text: Vec<u16> = argument.encode_wide().collect();
        let plain = !text.is_empty()
            && !text
                .iter()
                .any(|c| matches!(*c, 0x20 | 0x09 | 0x0A | 0x0B | 0x22));
        if plain {
            return text;
        }
        let mut out = vec![b'"' as u16];
        let mut slashes = 0usize;
        for c in text {
            if c == BACKSLASH {
                slashes += 1;
                continue;
            }
            if c == b'"' as u16 {
                out.extend(std::iter::repeat_n(BACKSLASH, slashes * 2 + 1));
            } else {
                out.extend(std::iter::repeat_n(BACKSLASH, slashes));
            }
            slashes = 0;
            out.push(c);
        }
        out.extend(std::iter::repeat_n(BACKSLASH, slashes * 2));
        out.push(b'"' as u16);
        out
    }
    impl NativeLauncher {
        /// "Run as administrator": Windows shows its own consent prompt, and hands back the new process.
        fn start_elevated(
            &self,
            program: &Path,
            arguments: &[std::ffi::OsString],
            working_directory: Option<&Path>,
        ) -> Result<DispatchEvidence, String> {
            let image_path = program
                .canonicalize()
                .map_err(|_| "Executable path could not be verified.")?;
            let directory = working_directory
                .or_else(|| image_path.parent())
                .ok_or("Missing executable parent.")?;
            let mut parameters: Vec<u16> = Vec::new();
            for (at, argument) in arguments.iter().enumerate() {
                if at > 0 {
                    parameters.push(b' ' as u16);
                }
                parameters.extend(quote(argument));
            }
            parameters.push(0);
            let verb = wide("runas".as_ref());
            let file = wide(image_path.as_os_str());
            let folder = wide(directory.as_os_str());
            let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
            info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = parameters.as_ptr();
            info.lpDirectory = folder.as_ptr();
            info.nShow = SW_SHOWNORMAL;
            if unsafe { ShellExecuteExW(&mut info) } == 0 {
                // Declining Windows' prompt lands here too: nothing started, and the game is not tracked.
                return Err("Windows did not start the game as administrator.".into());
            }
            let process = info.hProcess;
            let process_id = if process.is_null() {
                None
            } else {
                let id = unsafe { GetProcessId(process) };
                unsafe {
                    CloseHandle(process);
                }
                (id != 0).then_some(id)
            };
            Ok(DispatchEvidence {
                process_id,
                image_path: Some(image_path),
            })
        }
    }
    impl ProcessEnumerator for NativeProcesses {
        fn snapshot(&self) -> Result<ProcessSnapshot, String> {
            let handle = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
            if handle == INVALID_HANDLE_VALUE {
                return Err("Windows process enumeration failed.".into());
            }
            let mut output = ProcessSnapshot::default();
            let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut next = unsafe { Process32FirstW(handle, &mut entry) };
            let mut count = 0;
            while next != 0 {
                count += 1;
                if count > 65536 {
                    unsafe {
                        CloseHandle(handle);
                    }
                    return Err("Process enumeration safety limit reached.".into());
                }
                let name = String::from_utf16_lossy(
                    &entry.szExeFile[..entry
                        .szExeFile
                        .iter()
                        .position(|c| *c == 0)
                        .unwrap_or(entry.szExeFile.len())],
                );
                let process = unsafe {
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID)
                };
                let mut path = vec![0u16; 32768];
                let mut size = path.len() as u32;
                if !process.is_null()
                    && unsafe {
                        QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut size)
                    } != 0
                {
                    use std::os::windows::ffi::OsStringExt;
                    let path: PathBuf =
                        std::ffi::OsString::from_wide(&path[..size as usize]).into();
                    output.paths.push(path.clone());
                    output.processes.push(ProcessInfo {
                        process_id: entry.th32ProcessID,
                        path,
                    });
                } else {
                    output.unresolved_names.push(name);
                }
                if !process.is_null() {
                    unsafe {
                        CloseHandle(process);
                    }
                }
                next = unsafe { Process32NextW(handle, &mut entry) };
            }
            // A failed enumeration must never be interpreted as proof of absence.
            let error = unsafe { GetLastError() };
            unsafe {
                CloseHandle(handle);
            }
            if error != ERROR_NO_MORE_FILES {
                return Err("Windows process enumeration was incomplete.".into());
            }
            Ok(output)
        }
    }
}
#[cfg(not(windows))]
impl Launcher for NativeLauncher {
    fn validate(&self, _: &LaunchTarget) -> Result<(), String> {
        Err("Launching is supported on Windows only.".into())
    }
    fn dispatch(&self, t: &LaunchTarget) -> Result<DispatchEvidence, String> {
        self.validate(t)?;
        Ok(DispatchEvidence::default())
    }
}
#[cfg(not(windows))]
impl ProcessEnumerator for NativeProcesses {
    fn snapshot(&self) -> Result<ProcessSnapshot, String> {
        Err("Process tracking is supported on Windows only.".into())
    }
}
