//! Whether the drive a path is on is connected, and which drive it is. Reads only.
use std::path::{Component, Path, PathBuf, Prefix};

/// A drive as it answers right now.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Volume {
    /// Connected, with its serial number when Windows tells it.
    Connected(Option<u32>),
    /// Unplugged, unreachable, locked, or an empty reader.
    Away,
}

pub trait Volumes: Send + Sync {
    /// The root of the drive or network share a path is on; none for a path that names neither.
    fn root(&self, path: &Path) -> Option<PathBuf>;
    /// Asks the drive. A network share that is gone can take a while to say so: never call this on an async
    /// thread, and never wait for it without a limit.
    fn state(&self, root: &Path) -> Volume;
}

pub struct NativeVolumes;

impl Volumes for NativeVolumes {
    fn root(&self, path: &Path) -> Option<PathBuf> {
        volume_root(path)
    }

    fn state(&self, root: &Path) -> Volume {
        #[cfg(windows)]
        {
            quiet_errors();
            if std::fs::metadata(root).is_err() {
                return Volume::Away;
            }
            Volume::Connected(serial(root))
        }
        #[cfg(not(windows))]
        {
            if root.exists() {
                Volume::Connected(None)
            } else {
                Volume::Away
            }
        }
    }
}

/// `D:\` or `\\server\share\`.
pub fn volume_root(path: &Path) -> Option<PathBuf> {
    match path.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                Some(format!("{}:\\", char::from(letter).to_ascii_uppercase()).into())
            }
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => Some(
                format!(
                    r"\\{}\{}\",
                    server.to_string_lossy(),
                    share.to_string_lossy()
                )
                .into(),
            ),
            _ => None,
        },
        _ => None,
    }
}

/// An empty card reader answers with an error, never with Windows' "insert a disk" window.
#[cfg(windows)]
fn quiet_errors() {
    use windows_sys::Win32::System::Diagnostics::Debug::{
        SetThreadErrorMode, SEM_FAILCRITICALERRORS,
    };
    // SAFETY: changes only this thread's error mode; the previous mode is not asked for.
    unsafe {
        SetThreadErrorMode(SEM_FAILCRITICALERRORS, std::ptr::null_mut());
    }
}

#[cfg(windows)]
fn serial(root: &Path) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut serial = 0_u32;
    // SAFETY: `wide` is NUL-terminated, the serial is a valid output, and every other output is left out.
    let found = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW(
            wide.as_ptr(),
            std::ptr::null_mut(),
            0,
            &mut serial,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        )
    };
    (found != 0 && serial != 0).then_some(serial)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_path_names_its_drive_or_share() {
        let root = |path: &str| volume_root(Path::new(path)).map(|p| p.display().to_string());
        assert_eq!(root(r"d:\Games\Star").as_deref(), Some(r"D:\"));
        assert_eq!(root(r"\\?\E:\Shelf").as_deref(), Some(r"E:\"));
        assert_eq!(root(r"\\nas\games\Star").as_deref(), Some(r"\\nas\games\"));
        assert_eq!(root(r"Games\Star"), None);
    }

    #[test]
    fn a_connected_drive_has_a_serial_and_a_missing_letter_is_away() {
        let temp = std::env::temp_dir();
        let here = volume_root(&temp).unwrap();
        assert!(matches!(
            NativeVolumes.state(&here),
            Volume::Connected(Some(_))
        ));
        let missing = ('A'..='Z')
            .rev()
            .map(|letter| PathBuf::from(format!("{letter}:\\")))
            .find(|root| std::fs::metadata(root).is_err());
        if let Some(missing) = missing {
            assert_eq!(NativeVolumes.state(&missing), Volume::Away);
        }
    }
}
