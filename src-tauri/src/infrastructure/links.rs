//! What stands behind a path: a real link to somewhere else, or an ordinary (or cloud) file or folder.
//!
//! Windows marks both with the same attribute, "reparse point". Only the tag tells them apart: a symbolic
//! link, a junction or a mount point names another place, while a OneDrive file is itself, with its contents
//! perhaps still to be downloaded.
use std::{fs::File, io, path::Path};

const REPARSE_POINT: u32 = 0x400;
/// The bit Windows sets in every tag that stands for another path ("name surrogate"): symbolic links,
/// junctions, mount points, WSL links.
const NAME_SURROGATE: u32 = 0x2000_0000;
/// Offline, recall on open, recall on data access: the contents are fetched when they are read.
const ONLINE_ONLY: u32 = 0x1000 | 0x4_0000 | 0x40_0000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Ordinary,
    /// Leads somewhere else.
    Link,
    /// Kept by a cloud provider (OneDrive); `online_only` when its contents are not on this PC.
    Cloud {
        online_only: bool,
    },
}

/// From the attributes and the reparse tag Windows gives for a file or folder.
pub fn classify(attributes: u32, tag: u32) -> Kind {
    let online_only = attributes & ONLINE_ONLY != 0;
    if attributes & REPARSE_POINT != 0 {
        if tag & NAME_SURROGATE != 0 {
            return Kind::Link;
        }
        // IO_REPARSE_TAG_CLOUD and CLOUD_1 to CLOUD_F, and OneDrive's older tag.
        if tag & 0xFFFF_0FFF == 0x9000_001A || tag == 0x8000_0021 {
            return Kind::Cloud { online_only };
        }
    }
    if online_only {
        Kind::Cloud { online_only }
    } else {
        Kind::Ordinary
    }
}

/// What the path itself is; a link is not followed.
#[cfg(windows)]
pub fn kind(path: &Path) -> io::Result<Kind> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    // No access is asked for, only what kind of thing it is: this never downloads a cloud file.
    file_kind(
        &std::fs::OpenOptions::new()
            .access_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?,
    )
}
#[cfg(not(windows))]
pub fn kind(path: &Path) -> io::Result<Kind> {
    Ok(
        if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
            Kind::Link
        } else {
            Kind::Ordinary
        },
    )
}
#[cfg(windows)]
pub fn file_kind(file: &File) -> io::Result<Kind> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileAttributeTagInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_TAG_INFO,
    };
    let mut info = FILE_ATTRIBUTE_TAG_INFO {
        FileAttributes: 0,
        ReparseTag: 0,
    };
    // SAFETY: the handle is open and the buffer is the structure asked for, with its own size.
    let read = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as _,
            FileAttributeTagInfo,
            (&raw mut info).cast(),
            std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    };
    if read == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(classify(info.FileAttributes, info.ReparseTag))
}
#[cfg(not(windows))]
pub fn file_kind(_: &File) -> io::Result<Kind> {
    Ok(Kind::Ordinary)
}

/// Whether Windows says the cloud provider could not hand over a file (offline, not running, timed out).
pub fn cloud_failure(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(358..=405 | 426 | 434 | 475..=483)
    )
}

/// Whether there is nothing at the path (never was, or its drive is not connected).
pub fn is_missing(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::NotFound || matches!(error.raw_os_error(), Some(21 | 53 | 67))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_tags_that_name_another_place_are_links() {
        const FOLDER: u32 = 0x10;
        for (tag, name) in [
            (0xA000_000C, "symbolic link"),
            (0xA000_0003, "junction or mount point"),
            (0xA000_001D, "WSL link"),
            (0xA000_0019, "global reparse"),
        ] {
            assert_eq!(classify(FOLDER | REPARSE_POINT, tag), Kind::Link, "{name}");
            // Whatever else is set, a link stays a link.
            assert_eq!(
                classify(REPARSE_POINT | ONLINE_ONLY, tag),
                Kind::Link,
                "{name}"
            );
        }
        for tag in (0..=0xF)
            .map(|n| 0x9000_001A | (n << 12))
            .chain([0x8000_0021])
        {
            assert_eq!(
                classify(FOLDER | REPARSE_POINT, tag),
                Kind::Cloud { online_only: false },
                "{tag:#x}"
            );
            assert_eq!(
                classify(REPARSE_POINT | 0x40_0000, tag),
                Kind::Cloud { online_only: true },
                "{tag:#x}"
            );
        }
        // Compressed and deduplicated files are ordinary files.
        for tag in [0x8000_0017, 0x8000_0013] {
            assert_eq!(classify(REPARSE_POINT, tag), Kind::Ordinary, "{tag:#x}");
        }
        assert_eq!(classify(FOLDER, 0), Kind::Ordinary);
        // The tag means nothing without the attribute.
        assert_eq!(classify(FOLDER, 0xA000_000C), Kind::Ordinary);
        assert_eq!(classify(0x1000, 0), Kind::Cloud { online_only: true });
    }

    #[cfg(windows)]
    #[test]
    fn real_junctions_and_symbolic_links_are_links_and_folders_are_not() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join("a.sav"), b"a").unwrap();
        assert_eq!(kind(&real).unwrap(), Kind::Ordinary);
        assert_eq!(kind(&real.join("a.sav")).unwrap(), Kind::Ordinary);
        let junction = dir.path().join("junction");
        make_junction(&junction, &real);
        assert_eq!(kind(&junction).unwrap(), Kind::Link);
        // Making a symbolic link needs Developer Mode or an administrator; where it can't be made, the tag
        // is covered above.
        let link = dir.path().join("link");
        if std::os::windows::fs::symlink_dir(&real, &link).is_ok() {
            assert_eq!(kind(&link).unwrap(), Kind::Link);
        }
        assert!(is_missing(&kind(&dir.path().join("gone")).unwrap_err()));
    }

    #[cfg(windows)]
    pub(crate) fn make_junction(link: &Path, target: &Path) {
        assert!(std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap()
            .status
            .success());
    }
}
