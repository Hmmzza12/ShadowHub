//! Pure transition logic: process presence, not dispatch completion, starts a session.
use crate::infrastructure::launch::{path_key, ProcessSnapshot};
use std::{collections::BTreeSet, path::PathBuf, time::Duration};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WatchAction {
    Wait,
    Start,
    Observe,
    Complete,
    Timeout,
    Ambiguous,
}
#[derive(Clone, Debug)]
pub struct Watcher {
    pub candidates: Vec<PathBuf>,
    pub running: bool,
    direct_attribution: bool,
    spawned_process: Option<(u32, PathBuf)>,
    absent: u8,
    last_poll: Option<Duration>,
}
impl Watcher {
    pub fn new(candidates: Vec<PathBuf>) -> Self {
        Self {
            candidates,
            running: false,
            direct_attribution: false,
            spawned_process: None,
            absent: 0,
            last_poll: None,
        }
    }
    pub fn direct(program: PathBuf) -> Self {
        let mut watcher = Self::new(vec![program]);
        watcher.direct_attribution = true;
        watcher
    }
    pub fn claim_spawned(&mut self, process_id: u32, image_path: PathBuf) -> Result<(), String> {
        if process_id == 0
            || !self
                .candidates
                .iter()
                .any(|candidate| path_key(candidate) == path_key(&image_path))
        {
            return Err("Spawned process evidence does not match the validated executable.".into());
        }
        self.spawned_process = Some((process_id, image_path));
        Ok(())
    }
    pub fn claimed_process_id(&self) -> Option<u32> {
        self.spawned_process.as_ref().map(|claim| claim.0)
    }
    pub fn claimed_process(&self) -> Option<(u32, PathBuf)> {
        self.spawned_process.clone()
    }
    /// SHADOW HUB starts the program itself (a store does not).
    pub fn is_direct(&self) -> bool {
        self.direct_attribution
    }
    pub fn overlaps(&self, other: &Self) -> bool {
        if self.direct_attribution || other.direct_attribution {
            return self.spawned_process.as_ref().is_some_and(|left| {
                other
                    .spawned_process
                    .as_ref()
                    .is_some_and(|right| left.0 == right.0)
            });
        }
        let keys: BTreeSet<_> = self.candidates.iter().map(|p| path_key(p)).collect();
        other.candidates.iter().any(|p| keys.contains(&path_key(p)))
    }
    pub fn step(&mut self, snapshot: &ProcessSnapshot, elapsed: Duration) -> WatchAction {
        let gap = self
            .last_poll
            .replace(elapsed)
            .map(|last| elapsed.saturating_sub(last));
        if self.running && gap.is_some_and(|gap| gap > Duration::from_secs(10)) {
            // A suspended/stalled observer cannot safely count a long unobserved interval.
            return WatchAction::Ambiguous;
        }
        let (found, uncertain) = if let Some((process_id, image_path)) = &self.spawned_process {
            (
                snapshot.processes.iter().any(|process| {
                    process.process_id == *process_id
                        && path_key(&process.path) == path_key(image_path)
                }),
                false,
            )
        } else {
            let keys: BTreeSet<_> = self.candidates.iter().map(|p| path_key(p)).collect();
            let found = snapshot.paths.iter().any(|p| keys.contains(&path_key(p)));
            let uncertain = snapshot.unresolved_names.iter().any(|n| {
                self.candidates.iter().any(|p| {
                    p.file_name()
                        .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case(n))
                })
            });
            (found, uncertain)
        };
        if found {
            self.absent = 0;
            if !self.running {
                self.running = true;
                return WatchAction::Start;
            }
            return WatchAction::Observe;
        }
        if uncertain {
            return WatchAction::Ambiguous;
        }
        if !self.running {
            return if elapsed >= Duration::from_secs(120) {
                WatchAction::Timeout
            } else {
                WatchAction::Wait
            };
        }
        self.absent += 1;
        if self.absent >= 2 {
            WatchAction::Complete
        } else {
            WatchAction::Wait
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn snapshot(paths: &[&str]) -> ProcessSnapshot {
        ProcessSnapshot {
            paths: paths.iter().map(PathBuf::from).collect(),
            ..Default::default()
        }
    }
    #[test]
    fn delayed_uri_start_timeout_and_two_absent_polls() {
        let mut w = Watcher::new(vec![r"C:\Game\game.exe".into()]);
        assert_eq!(
            w.step(&snapshot(&[]), Duration::from_secs(119)),
            WatchAction::Wait
        );
        assert_eq!(
            w.step(&snapshot(&[r"c:\GAME\GAME.exe"]), Duration::from_secs(119)),
            WatchAction::Start
        );
        assert_eq!(
            w.step(&snapshot(&[]), Duration::from_secs(121)),
            WatchAction::Wait
        );
        assert_eq!(
            w.step(&snapshot(&[]), Duration::from_secs(123)),
            WatchAction::Complete
        );
        let mut w = Watcher::new(vec![r"C:\Game\game.exe".into()]);
        assert_eq!(
            w.step(&snapshot(&[]), Duration::from_secs(120)),
            WatchAction::Timeout
        );
    }
    #[test]
    fn handoffs_multiple_instances_and_wrong_path() {
        let mut w = Watcher::new(vec![
            r"C:\Game\bootstrap.exe".into(),
            r"C:\Game\game.exe".into(),
        ]);
        assert_eq!(
            w.step(&snapshot(&[r"D:\Other\game.exe"]), Duration::ZERO),
            WatchAction::Wait
        );
        assert_eq!(
            w.step(&snapshot(&[r"C:\Game\bootstrap.exe"]), Duration::ZERO),
            WatchAction::Start
        );
        assert_eq!(w.step(&snapshot(&[]), Duration::ZERO), WatchAction::Wait);
        assert_eq!(
            w.step(
                &snapshot(&[r"C:\Game\game.exe", r"C:\Game\game.exe"]),
                Duration::ZERO
            ),
            WatchAction::Observe
        );
        assert_eq!(w.step(&snapshot(&[]), Duration::ZERO), WatchAction::Wait);
        assert_eq!(
            w.step(&snapshot(&[]), Duration::ZERO),
            WatchAction::Complete
        );
    }
    #[test]
    fn inaccessible_candidate_is_ambiguous_and_overlap_is_case_insensitive() {
        let mut w = Watcher::new(vec![r"C:\Game\game.exe".into()]);
        assert_eq!(
            w.step(
                &ProcessSnapshot {
                    processes: vec![],
                    paths: vec![],
                    unresolved_names: vec!["GAME.EXE".into()]
                },
                Duration::ZERO
            ),
            WatchAction::Ambiguous
        );
        assert!(w.overlaps(&Watcher::new(vec![r"c:\game\GAME.exe".into()])));
        assert!(!w.overlaps(&Watcher::new(vec![r"D:\Game\game.exe".into()])));
    }
    #[test]
    fn extended_paths_and_unicode_use_windows_ordinal_semantics() {
        assert_eq!(
            path_key(std::path::Path::new(r"\\?\C:\Games Ω\GAME.exe")),
            path_key(std::path::Path::new(r"c:\games Ω\game.exe"))
        );
        assert_eq!(
            path_key(std::path::Path::new(r"\\?\UNC\server\share\game.exe")),
            path_key(std::path::Path::new(r"\\server\share\GAME.exe"))
        );
        #[cfg(windows)]
        assert_ne!(
            path_key(std::path::Path::new("C:\\İ\\game.exe")),
            path_key(std::path::Path::new("C:\\i\u{307}\\game.exe"))
        );
    }
    #[test]
    fn long_observation_gaps_never_inflate_a_session() {
        let mut watcher = Watcher::new(vec![r"C:\Game\game.exe".into()]);
        let present = snapshot(&[r"C:\Game\game.exe"]);
        assert_eq!(watcher.step(&present, Duration::ZERO), WatchAction::Start);
        assert_eq!(
            watcher.step(&present, Duration::from_secs(3600)),
            WatchAction::Ambiguous
        );
    }

    #[test]
    fn direct_process_requires_the_claimed_pid_and_full_path() {
        use crate::infrastructure::launch::ProcessInfo;
        let mut watcher = Watcher::direct(r"C:\Emulator\emu.exe".into());
        watcher
            .claim_spawned(42, r"c:\emulator\EMU.exe".into())
            .unwrap();
        assert_eq!(watcher.claimed_process_id(), Some(42));
        let wrong_pid = ProcessSnapshot {
            processes: vec![ProcessInfo {
                process_id: 41,
                path: r"C:\Emulator\emu.exe".into(),
            }],
            ..Default::default()
        };
        assert_eq!(watcher.step(&wrong_pid, Duration::ZERO), WatchAction::Wait);
        let claimed = ProcessSnapshot {
            processes: vec![ProcessInfo {
                process_id: 42,
                path: r"C:\Emulator\emu.exe".into(),
            }],
            ..Default::default()
        };
        assert_eq!(watcher.step(&claimed, Duration::ZERO), WatchAction::Start);
    }
}
