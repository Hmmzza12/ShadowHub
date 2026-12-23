//! Closing a running game: which processes are the game's own, asking their windows to close, and ending
//! them when the person says so. A process is never picked by its name alone, only by what SHADOW HUB started
//! itself or by the game's own folder, and it is recognised again by its start time, so a reused process id is
//! never taken for the game. Administrator rights are never asked for: a refusal by Windows is an answer.
use super::launch::{path_key, PathKey};
use std::{
    collections::{BTreeSet, HashSet},
    path::{Path, PathBuf},
};

/// A running program whose file is known.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunningProcess {
    pub process_id: u32,
    pub parent_id: u32,
    pub path: PathBuf,
    /// When it started, as Windows counts it; with the id this names one process for good.
    pub started: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CloseAnswer {
    /// Asked, or nothing left to ask.
    Asked,
    /// Windows did not let the request through.
    Refused,
}

pub trait ProcessControl: Send + Sync {
    fn running(&self) -> Result<Vec<RunningProcess>, String>;
    /// Asks the process's windows to close, as their own ✕ does. Windows in `asked` were asked before and are
    /// left alone, so a "Save first?" question is not asked again and again.
    fn ask_to_close(&self, process: &RunningProcess, asked: &mut HashSet<isize>) -> CloseAnswer;
    /// Ends the process at once.
    fn end(&self, process: &RunningProcess) -> CloseAnswer;
}

/// What is known about the game that is running.
#[derive(Clone, Debug)]
pub enum GameScope {
    /// SHADOW HUB started this process itself. Its helpers in the same folder belong to it; another copy of
    /// the same program does not (an emulator can be running another game).
    Started {
        process_id: u32,
        path: PathBuf,
        started: Option<u64>,
    },
    /// A store started it: everything that runs from the game's own folders.
    Folders(Vec<PathBuf>),
}

/// The game's own processes. `others` are ids that belong to other games being tracked.
pub fn game_processes(
    scope: &GameScope,
    running: &[RunningProcess],
    others: &HashSet<u32>,
    own_process: u32,
) -> Vec<RunningProcess> {
    let allowed = |process: &RunningProcess| {
        process.process_id != own_process && !others.contains(&process.process_id)
    };
    match scope {
        GameScope::Folders(folders) => {
            let keys: BTreeSet<PathKey> = folders
                .iter()
                .filter(|folder| one_game(folder))
                .map(|folder| path_key(folder))
                .collect();
            running
                .iter()
                .filter(|process| allowed(process) && inside(&process.path, &keys))
                .cloned()
                .collect()
        }
        GameScope::Started {
            process_id,
            path,
            started,
        } => {
            let Some(root) = running.iter().find(|process| {
                process.process_id == *process_id
                    && path_key(&process.path) == path_key(path)
                    && started.is_none_or(|started| started == process.started)
            }) else {
                return Vec::new();
            };
            if !allowed(root) {
                return Vec::new();
            }
            let folder: BTreeSet<PathKey> = root
                .path
                .parent()
                .filter(|folder| one_game(folder))
                .map(path_key)
                .into_iter()
                .collect();
            let mut found = vec![root.clone()];
            let mut next = 0;
            while next < found.len() {
                let parent = found[next].clone();
                next += 1;
                for child in running {
                    // A child is never older than its parent; an older one only carries a reused id.
                    if child.parent_id == parent.process_id
                        && child.started >= parent.started
                        && allowed(child)
                        && inside(&child.path, &folder)
                        && !found
                            .iter()
                            .any(|known| known.process_id == child.process_id)
                    {
                        found.push(child.clone());
                    }
                }
            }
            found
        }
    }
}

fn inside(path: &Path, folders: &BTreeSet<PathKey>) -> bool {
    path.ancestors()
        .skip(1)
        .any(|folder| folders.contains(&path_key(folder)))
}

/// A folder deep enough to be one game's: never a drive, a "Program Files" or a store's folder of games.
fn one_game(folder: &Path) -> bool {
    let shared = [
        "program files",
        "program files (x86)",
        "programdata",
        "windows",
        "system32",
        "syswow64",
        "users",
        "games",
        "steam",
        "steamapps",
        "common",
        "epic games",
        "gog galaxy",
        "gog games",
        "ea games",
        "desktop",
        "downloads",
    ];
    folder.parent().is_some()
        && folder.file_name().is_some_and(|name| {
            let name = name.to_string_lossy().to_lowercase();
            !shared.contains(&name.as_str())
        })
}

pub struct NativeProcessControl;

#[cfg(not(windows))]
impl ProcessControl for NativeProcessControl {
    fn running(&self) -> Result<Vec<RunningProcess>, String> {
        Err("Closing a game is supported on Windows only.".into())
    }
    fn ask_to_close(&self, _: &RunningProcess, _: &mut HashSet<isize>) -> CloseAnswer {
        CloseAnswer::Refused
    }
    fn end(&self, _: &RunningProcess) -> CloseAnswer {
        CloseAnswer::Refused
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ACCESS_DENIED, FILETIME, HANDLE, HWND,
            INVALID_HANDLE_VALUE, LPARAM,
        },
        System::{Diagnostics::ToolHelp::*, Threading::*},
        UI::WindowsAndMessaging::{
            EnumWindows, GetWindow, GetWindowThreadProcessId, IsWindowVisible, PostMessageW,
            GW_OWNER, WM_CLOSE,
        },
    };

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: the handle was opened here and is closed once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    fn open(process_id: u32, access: u32) -> Option<Handle> {
        // SAFETY: plain call; a null handle is an answer.
        let handle = unsafe { OpenProcess(access, 0, process_id) };
        (!handle.is_null()).then_some(Handle(handle))
    }

    fn started(handle: &Handle) -> Option<u64> {
        let mut created = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut exited, mut kernel, mut user) = (created, created, created);
        // SAFETY: all four outputs are valid and the handle is open.
        let read =
            unsafe { GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user) };
        (read != 0)
            .then(|| (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }

    fn image(handle: &Handle) -> Option<PathBuf> {
        use std::os::windows::ffi::OsStringExt;
        let mut path = vec![0_u16; 32768];
        let mut size = path.len() as u32;
        // SAFETY: the buffer holds `size` characters and the handle is open.
        let read = unsafe { QueryFullProcessImageNameW(handle.0, 0, path.as_mut_ptr(), &mut size) };
        (read != 0).then(|| std::ffi::OsString::from_wide(&path[..size as usize]).into())
    }

    struct Search {
        process_id: u32,
        windows: Vec<HWND>,
    }

    unsafe extern "system" fn collect(window: HWND, search: LPARAM) -> i32 {
        // SAFETY: `search` is the Search given to EnumWindows below, alive for the whole call.
        let search = unsafe { &mut *(search as *mut Search) };
        let mut owner = 0;
        // SAFETY: `window` comes from Windows and `owner` is a valid output.
        unsafe {
            GetWindowThreadProcessId(window, &mut owner);
            if owner == search.process_id
                && IsWindowVisible(window) != 0
                && GetWindow(window, GW_OWNER).is_null()
            {
                search.windows.push(window);
            }
        }
        1
    }

    impl ProcessControl for NativeProcessControl {
        fn running(&self) -> Result<Vec<RunningProcess>, String> {
            // SAFETY: plain call; the handle is checked and closed.
            let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
            if snapshot == INVALID_HANDLE_VALUE {
                return Err("Windows didn’t say what is running.".into());
            }
            let snapshot = Handle(snapshot);
            // SAFETY: an all-zero entry is valid once its size is set.
            let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut found = Vec::new();
            // SAFETY: the snapshot is open and `entry` has its size set.
            let mut next = unsafe { Process32FirstW(snapshot.0, &mut entry) };
            while next != 0 && found.len() < 65_536 {
                if let Some(handle) = open(entry.th32ProcessID, PROCESS_QUERY_LIMITED_INFORMATION) {
                    if let (Some(path), Some(started)) = (image(&handle), started(&handle)) {
                        found.push(RunningProcess {
                            process_id: entry.th32ProcessID,
                            parent_id: entry.th32ParentProcessID,
                            path,
                            started,
                        });
                    }
                }
                // SAFETY: as above.
                next = unsafe { Process32NextW(snapshot.0, &mut entry) };
            }
            Ok(found)
        }

        fn ask_to_close(
            &self,
            process: &RunningProcess,
            asked: &mut HashSet<isize>,
        ) -> CloseAnswer {
            // Held open while its windows are asked: Windows cannot give the id to another process meanwhile.
            let Some(handle) = open(process.process_id, PROCESS_QUERY_LIMITED_INFORMATION) else {
                return CloseAnswer::Asked;
            };
            if started(&handle) != Some(process.started) {
                return CloseAnswer::Asked;
            }
            let mut search = Search {
                process_id: process.process_id,
                windows: Vec::new(),
            };
            // SAFETY: `collect` only uses `search`, which outlives the call.
            unsafe {
                EnumWindows(Some(collect), &mut search as *mut Search as LPARAM);
            }
            let mut answer = CloseAnswer::Asked;
            for window in search.windows {
                if !asked.insert(window as isize) {
                    continue;
                }
                // SAFETY: a window that is gone by now makes the call fail, nothing else.
                let posted = unsafe { PostMessageW(window, WM_CLOSE, 0, 0) };
                // SAFETY: read right after the failed call.
                if posted == 0 && unsafe { GetLastError() } == ERROR_ACCESS_DENIED {
                    answer = CloseAnswer::Refused;
                }
            }
            answer
        }

        fn end(&self, process: &RunningProcess) -> CloseAnswer {
            let Some(handle) = open(
                process.process_id,
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
            ) else {
                // SAFETY: read right after the failed call.
                return if unsafe { GetLastError() } == ERROR_ACCESS_DENIED {
                    CloseAnswer::Refused
                } else {
                    CloseAnswer::Asked
                };
            };
            if started(&handle) != Some(process.started) {
                return CloseAnswer::Asked;
            }
            // SAFETY: the handle is this very process, opened with the right to end it.
            if unsafe { TerminateProcess(handle.0, 1) } == 0 && !ended(&handle) {
                return CloseAnswer::Refused;
            }
            CloseAnswer::Asked
        }
    }

    /// Ending a process that is already on its way out is refused too; that is not a refusal to report.
    fn ended(handle: &Handle) -> bool {
        let mut code = 0;
        const STILL_ACTIVE: u32 = 259;
        // SAFETY: the handle is open and `code` is a valid output.
        unsafe { GetExitCodeProcess(handle.0, &mut code) != 0 && code != STILL_ACTIVE }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(process_id: u32, parent_id: u32, path: &str, started: u64) -> RunningProcess {
        RunningProcess {
            process_id,
            parent_id,
            path: path.into(),
            started,
        }
    }
    fn ids(found: Vec<RunningProcess>) -> Vec<u32> {
        found
            .into_iter()
            .map(|process| process.process_id)
            .collect()
    }

    #[test]
    fn a_store_game_is_only_what_runs_from_its_own_folder() {
        let running = [
            process(1, 0, r"C:\Steam\steam.exe", 1),
            process(2, 1, r"C:\Steam\steamapps\common\Star\star.exe", 5),
            process(3, 2, r"C:\Steam\steamapps\common\Star\bin\render.exe", 6),
            process(4, 1, r"C:\Steam\steamapps\common\Other\star.exe", 6),
            process(5, 2, r"C:\Windows\explorer.exe", 7),
            process(6, 1, r"C:\Steam\steamapps\common\Star 2\star.exe", 7),
        ];
        let scope = GameScope::Folders(vec![r"c:\steam\steamapps\common\star".into()]);
        assert_eq!(
            ids(game_processes(&scope, &running, &HashSet::new(), 99)),
            [2, 3]
        );
        // SHADOW HUB itself and another tracked game are never part of it.
        assert_eq!(
            ids(game_processes(&scope, &running, &HashSet::from([3]), 2)),
            Vec::<u32>::new()
        );
    }

    #[test]
    fn a_folder_that_is_not_one_game_closes_nothing() {
        let running = [process(2, 1, r"C:\Program Files\Star\star.exe", 5)];
        for folder in [r"C:\", r"C:\Program Files", r"D:\Games"] {
            let scope = GameScope::Folders(vec![folder.into()]);
            assert!(
                game_processes(&scope, &running, &HashSet::new(), 99).is_empty(),
                "{folder}"
            );
        }
    }

    #[test]
    fn a_started_game_is_its_own_process_and_helpers_not_another_copy() {
        let running = [
            process(10, 1, r"D:\Emu\emu.exe", 100),
            process(11, 1, r"D:\Emu\emu.exe", 90),
            process(12, 10, r"D:\Emu\helper.exe", 101),
            process(13, 10, r"C:\Browser\browser.exe", 102),
            // Its parent's id was used again: it started before the game did.
            process(14, 10, r"D:\Emu\old.exe", 50),
        ];
        let scope = |started| GameScope::Started {
            process_id: 10,
            path: r"d:\emu\EMU.exe".into(),
            started,
        };
        assert_eq!(
            ids(game_processes(
                &scope(Some(100)),
                &running,
                &HashSet::new(),
                99
            )),
            [10, 12]
        );
        assert_eq!(
            ids(game_processes(&scope(None), &running, &HashSet::new(), 99)),
            [10, 12]
        );
        // The same id and program, started at another time: another process.
        assert!(game_processes(&scope(Some(7)), &running, &HashSet::new(), 99).is_empty());
    }
}
