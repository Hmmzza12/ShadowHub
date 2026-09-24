use std::{
    fmt,
    fs::{self, File, OpenOptions, TryLockError},
    io,
    path::{Path, PathBuf},
};

use directories::BaseDirs;
use thiserror::Error;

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

    pub fn mode(&self) -> StorageMode {
        self.mode
    }

    fn initialize(
        executable: &Path,
        local_data: Option<&Path>,
        profile: BuildProfile,
    ) -> Result<Self, StorageError> {
        let (paths, mode) = resolve_paths(executable, local_data, profile)?;

        for directory in paths.owned_directories() {
            fs::create_dir_all(directory).map_err(|source| StorageError::CreateDirectory {
                path: directory.to_path_buf(),
                source,
            })?;
        }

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
