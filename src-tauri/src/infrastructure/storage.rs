use std::{
    fmt,
    fs::{self, File, OpenOptions, TryLockError},
    io,
    path::{Path, PathBuf},
};

use directories::BaseDirs;
use thiserror::Error;

use super::links;

const PORTABLE_MARKER: &str = "portable.txt";
const RELEASE_NAMESPACE: &str = "SHADOW HUB";
const DEVELOPMENT_NAMESPACE: &str = "SHADOW HUB Development";
const DEVELOPMENT_PORTABLE_DIRECTORY: &str = "development";
const LOCK_FILE: &str = ".dataset.lock";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BuildProfile {
    Development,
    Release,
}

impl BuildProfile {
    fn current() -> Self {
        if cfg!(debug_assertions) {
            Self::Development
        } else {
            Self::Release
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StorageMode {
    Local,
    Portable,
}

impl fmt::Display for StorageMode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Local => formatter.write_str("local"),
            Self::Portable => formatter.write_str("portable"),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoragePaths {
    pub root: PathBuf,
    pub database: PathBuf,
    pub logs: PathBuf,
    pub backups: PathBuf,
    pub temp: PathBuf,
    pub webview: PathBuf,
}

impl StoragePaths {
    fn from_root(root: PathBuf) -> Self {
        Self {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root,
        }
    }

    fn owned_directories(&self) -> [&Path; 5] {
        [
            &self.root,
            &self.logs,
            &self.backups,
            &self.temp,
            &self.webview,
        ]
    }
}

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("could not determine the executable location: {0}")]
    CurrentExecutable(#[source] io::Error),
    #[error("the executable path has no parent directory: {0}")]
    ExecutableDirectory(PathBuf),
    #[error("could not inspect the portable marker at {path}: {source}")]
    PortableMarker {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("the operating system did not provide a local application-data directory")]
    LocalDataUnavailable,
    #[error("The folder with your library can't be reached: {path}\n\nIt is a link to another place, and that place isn't available ({source}). Connect its drive or bring the folder back, then start SHADOW HUB again. Nothing was changed.")]
    DataFolderUnavailable {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("could not create the selected application-data directory {path}: {source}")]
    CreateDirectory {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("could not open the dataset lock at {path}: {source}")]
    OpenLock {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("another SHADOW HUB instance is already using {data_root}")]
    AlreadyLocked { data_root: PathBuf },
    #[error("could not lock the dataset at {path}: {source}")]
    Lock {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
}

pub struct StorageRuntime {
    paths: StoragePaths,
    real_root: PathBuf,
    mode: StorageMode,
    _lock: File,
}

impl StorageRuntime {
    pub fn initialize_current() -> Result<Self, StorageError> {
        let executable = std::env::current_exe().map_err(StorageError::CurrentExecutable)?;
        let local_data =
            BaseDirs::new().map(|directories| directories.data_local_dir().to_path_buf());
        Self::initialize(&executable, local_data.as_deref(), BuildProfile::current())
    }

    pub fn paths(&self) -> &StoragePaths {
        &self.paths
    }

    /// The data folder itself when `paths().root` leads to it through a link (someone moved it to another
    /// drive); the same path otherwise. For the parts that refuse links: the link to SHADOW HUB's own data was
    /// put there by whoever set the PC up, so it is followed once, here, and nothing below it may be one.
    pub fn real_root(&self) -> &Path {
        &self.real_root
    }

    pub fn mode(&self) -> StorageMode {
        self.mode
    }

    fn initialize(
        executable: &Path,
        local_data: Option<&Path>,
        profile: BuildProfile,
    ) -> Result<Self, StorageError> {
        let (paths, mode) = resolve_paths(executable, local_data, profile)?;

        // Before anything is made: a link that leads nowhere must not become a new, empty library.
        let linked = check_links(&paths.root)?;
        for directory in paths.owned_directories() {
            fs::create_dir_all(directory).map_err(|source| StorageError::CreateDirectory {
                path: directory.to_path_buf(),
                source,
            })?;
        }

        let real_root = if linked {
            real_path(&paths.root)?
        } else {
            paths.root.clone()
        };

        let lock_path = paths.root.join(LOCK_FILE);
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|source| StorageError::OpenLock {
                path: lock_path.clone(),
                source,
            })?;

        match lock.try_lock() {
            Ok(()) => Ok(Self {
                paths,
                real_root,
                mode,
                _lock: lock,
            }),
            Err(TryLockError::WouldBlock) => Err(StorageError::AlreadyLocked {
                data_root: paths.root,
            }),
            Err(TryLockError::Error(source)) => Err(StorageError::Lock {
                path: lock_path,
                source,
            }),
        }
    }
}

/// Whether the way to `root` goes through a link. An error when one of them leads nowhere.
fn check_links(root: &Path) -> Result<bool, StorageError> {
    let unavailable = |source| StorageError::DataFolderUnavailable {
        path: root.to_path_buf(),
        source,
    };
    let mut linked = false;
    for part in root.ancestors().collect::<Vec<_>>().into_iter().rev() {
        if part.as_os_str().is_empty() {
            continue;
        }
        match links::kind(part) {
            Ok(links::Kind::Link) => {
                linked = true;
                if !fs::metadata(part).map_err(unavailable)?.is_dir() {
                    return Err(unavailable(io::ErrorKind::NotADirectory.into()));
                }
            }
            Ok(_) => {}
            // Not made yet: the first start.
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            // What can't be looked at is reported, where it matters, when it is opened.
            Err(_) => {}
        }
    }
    Ok(linked)
}

fn real_path(root: &Path) -> Result<PathBuf, StorageError> {
    let real = fs::canonicalize(root).map_err(|source| StorageError::DataFolderUnavailable {
        path: root.to_path_buf(),
        source,
    })?;
    // Without the long form's prefix where the short form says the same.
    Ok(
        match real.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
            Some(text) if text.as_bytes().get(1) == Some(&b':') && text.len() < 200 => text.into(),
            _ => real,
        },
    )
}

fn resolve_paths(
    executable: &Path,
    local_data: Option<&Path>,
    profile: BuildProfile,
) -> Result<(StoragePaths, StorageMode), StorageError> {
    let executable_directory = executable
        .parent()
        .ok_or_else(|| StorageError::ExecutableDirectory(executable.to_path_buf()))?;
    let marker = executable_directory.join(PORTABLE_MARKER);
    let portable = marker
        .try_exists()
        .map_err(|source| StorageError::PortableMarker {
            path: marker,
            source,
        })?;

    let (root, mode) = if portable {
        let portable_root = executable_directory.join("data");
        let root = match profile {
            BuildProfile::Development => portable_root.join(DEVELOPMENT_PORTABLE_DIRECTORY),
            BuildProfile::Release => portable_root,
        };
        (root, StorageMode::Portable)
    } else {
        let local_data = local_data.ok_or(StorageError::LocalDataUnavailable)?;
        let namespace = match profile {
            BuildProfile::Development => DEVELOPMENT_NAMESPACE,
            BuildProfile::Release => RELEASE_NAMESPACE,
        };
        (local_data.join(namespace), StorageMode::Local)
    };

    Ok((StoragePaths::from_root(root), mode))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::TempDir;

    use super::*;

    fn executable_under(root: &Path) -> PathBuf {
        root.join("SHADOW HUB Ω 应用").join("shadow-hub.exe")
    }

    #[test]
    fn portable_release_uses_data_beside_the_executable_and_prepares_structure() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        let executable_directory = executable.parent().unwrap();
        fs::create_dir_all(executable_directory).unwrap();
        fs::write(executable_directory.join(PORTABLE_MARKER), "").unwrap();

        let runtime = StorageRuntime::initialize(
            &executable,
            Some(&temporary.path().join("ignored-local-data")),
            BuildProfile::Release,
        )
        .unwrap();

        assert_eq!(runtime.mode(), StorageMode::Portable);
        assert_eq!(runtime.paths().root, executable_directory.join("data"));
        for directory in runtime.paths().owned_directories() {
            assert!(
                directory.is_dir(),
                "{} was not created",
                directory.display()
            );
        }
        assert!(!runtime.paths().database.exists());
    }

    #[test]
    fn absent_portable_marker_uses_os_local_namespace_not_working_directory() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        let local_data = temporary.path().join("Local App Data");

        let (paths, mode) =
            resolve_paths(&executable, Some(&local_data), BuildProfile::Release).unwrap();

        assert_eq!(mode, StorageMode::Local);
        assert_eq!(paths.root, local_data.join(RELEASE_NAMESPACE));
        assert!(!paths.root.starts_with(std::env::current_dir().unwrap()));
    }

    #[test]
    fn development_namespaces_are_isolated_in_both_modes() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        let executable_directory = executable.parent().unwrap();
        fs::create_dir_all(executable_directory).unwrap();
        let local_data = temporary.path().join("local");

        let (local_development, _) =
            resolve_paths(&executable, Some(&local_data), BuildProfile::Development).unwrap();
        let (local_release, _) =
            resolve_paths(&executable, Some(&local_data), BuildProfile::Release).unwrap();
        assert_ne!(local_development.root, local_release.root);
        assert_eq!(
            local_development.root,
            local_data.join(DEVELOPMENT_NAMESPACE)
        );

        fs::write(executable_directory.join(PORTABLE_MARKER), "").unwrap();
        let (portable_development, _) =
            resolve_paths(&executable, Some(&local_data), BuildProfile::Development).unwrap();
        let (portable_release, _) =
            resolve_paths(&executable, Some(&local_data), BuildProfile::Release).unwrap();
        assert_eq!(
            portable_development.root,
            executable_directory.join("data").join("development")
        );
        assert_eq!(portable_release.root, executable_directory.join("data"));
    }

    #[test]
    fn unavailable_selected_directory_is_an_error_without_fallback() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        let executable_directory = executable.parent().unwrap();
        fs::create_dir_all(executable_directory).unwrap();
        fs::write(executable_directory.join(PORTABLE_MARKER), "").unwrap();
        fs::write(
            executable_directory.join("data"),
            "blocks directory creation",
        )
        .unwrap();

        let error = StorageRuntime::initialize(
            &executable,
            Some(&temporary.path().join("fallback-must-not-be-used")),
            BuildProfile::Release,
        )
        .err()
        .unwrap();

        assert!(matches!(error, StorageError::CreateDirectory { .. }));
        assert!(!temporary.path().join("fallback-must-not-be-used").exists());
    }

    #[cfg(windows)]
    fn junction(link: &Path, target: &Path) {
        assert!(std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap()
            .status
            .success());
    }

    #[cfg(windows)]
    #[test]
    fn a_linked_data_folder_is_used_where_it_really_is_and_a_broken_link_stops_the_start() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        let executable_directory = executable.parent().unwrap();
        fs::create_dir_all(executable_directory).unwrap();
        fs::write(executable_directory.join(PORTABLE_MARKER), "").unwrap();
        let moved = temporary.path().join("moved library");
        fs::create_dir(&moved).unwrap();
        fs::write(moved.join("shadow-hub.db"), b"the library").unwrap();
        let link = executable_directory.join("data");
        junction(&link, &moved);

        let runtime = StorageRuntime::initialize(&executable, None, BuildProfile::Release).unwrap();
        assert_eq!(runtime.paths().root, link);
        assert_eq!(
            fs::canonicalize(runtime.real_root()).unwrap(),
            fs::canonicalize(&moved).unwrap()
        );
        assert!(runtime
            .real_root()
            .ancestors()
            .all(|part| links::kind(part).unwrap() != links::Kind::Link));
        drop(runtime);
        assert_eq!(
            fs::read(moved.join("shadow-hub.db")).unwrap(),
            b"the library"
        );

        // Its drive is gone: no new library is started, neither here nor behind the link.
        let elsewhere = temporary.path().join("unplugged");
        fs::rename(&moved, &elsewhere).unwrap();
        let error = StorageRuntime::initialize(&executable, None, BuildProfile::Release)
            .err()
            .unwrap();
        assert!(matches!(error, StorageError::DataFolderUnavailable { .. }));
        assert!(error.to_string().contains("Connect its drive"));
        assert!(!moved.exists());

        fs::rename(&elsewhere, &moved).unwrap();
        StorageRuntime::initialize(&executable, None, BuildProfile::Release).unwrap();
        assert_eq!(
            fs::read(moved.join("shadow-hub.db")).unwrap(),
            b"the library"
        );
    }

    #[test]
    fn a_plain_data_folder_keeps_its_own_path() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        fs::create_dir_all(executable.parent().unwrap()).unwrap();
        let runtime = StorageRuntime::initialize(
            &executable,
            Some(&temporary.path().join("local")),
            BuildProfile::Release,
        )
        .unwrap();
        assert_eq!(runtime.real_root(), runtime.paths().root);
    }

    #[test]
    fn a_second_runtime_cannot_lock_the_same_dataset() {
        let temporary = TempDir::new().unwrap();
        let executable = executable_under(temporary.path());
        let executable_directory = executable.parent().unwrap();
        fs::create_dir_all(executable_directory).unwrap();
        fs::write(executable_directory.join(PORTABLE_MARKER), "").unwrap();

        let first = StorageRuntime::initialize(&executable, None, BuildProfile::Release).unwrap();
        let second = StorageRuntime::initialize(&executable, None, BuildProfile::Release)
            .err()
            .unwrap();

        assert!(matches!(second, StorageError::AlreadyLocked { .. }));
        drop(first);
        StorageRuntime::initialize(&executable, None, BuildProfile::Release).unwrap();
    }
}
