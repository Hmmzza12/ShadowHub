use super::template::expand_arguments;
use crate::{
    domain::{
        Availability, LaunchTarget, ScanContext, ScanSummary, SourceError, SourceGameRef,
        SourceInstanceId,
    },
    plugins::{
        InstalledCopy, LibrarySource, Presence, ScanSink, SourceCapabilities, SourceDescriptor,
    },
    sources::local_support::{file_state, safe_absolute},
};
use async_trait::async_trait;
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::BTreeMap,
    path::{Component, Path, PathBuf},
    sync::{Arc, RwLock},
};

#[derive(Clone, Debug)]
struct LaunchRecord {
    title: String,
    root: PathBuf,
    rom_relative: PathBuf,
    executable: PathBuf,
    argument_template: String,
    working_directory: Option<PathBuf>,
    extensions: Vec<String>,
}

#[derive(Clone, Debug, Default)]
struct Cache {
    configured_sources: usize,
    targets: BTreeMap<String, LaunchRecord>,
}

#[derive(FromRow)]
struct LaunchRow {
    group_id: String,
    title: String,
    directory_path: String,
    relative_path: String,
    executable_path: String,
    argument_template: String,
    working_directory: Option<String>,
    supported_extensions_json: String,
}

pub struct EmulationSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    pool: SqlitePool,
    cache: Arc<RwLock<Cache>>,
}

impl EmulationSource {
    pub async fn load(pool: SqlitePool) -> Result<Self, String> {
        let source = Self {
            id: SourceInstanceId::new(super::SOURCE_INSTANCE_ID),
            descriptor: SourceDescriptor {
                source_type_id: super::SOURCE_TYPE_ID.into(),
                display_name: "Emulated games".into(),
                capabilities: SourceCapabilities {
                    library_scan: true,
                    launch_target: true,
                },
                required_configuration: vec![],
            },
            pool,
            cache: Arc::new(RwLock::new(Cache::default())),
        };
        source.refresh_cache().await?;
        Ok(source)
    }

    pub async fn refresh_cache(&self) -> Result<(), String> {
        let configured_sources: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM rom_sources WHERE enabled=1")
                .fetch_one(&self.pool)
                .await
                .map_err(|_| "ROM source configuration could not be read.")?;
        let rows = sqlx::query_as::<_, LaunchRow>(
            "SELECT g.id AS group_id,COALESCE(g.user_title_override,g.imported_title) AS title,rs.directory_path,f.relative_path,p.executable_path,p.argument_template,p.working_directory,p.supported_extensions_json FROM rom_groups g JOIN rom_sources rs ON rs.id=g.rom_source_id AND rs.enabled=1 LEFT JOIN rom_launch_preferences pref ON pref.rom_group_id=g.id JOIN emulator_profiles p ON p.id=COALESCE(pref.emulator_profile_id,rs.emulator_profile_id) JOIN rom_files f ON f.id=COALESCE(pref.rom_file_id,(SELECT candidate.id FROM rom_files candidate WHERE candidate.rom_group_id=g.id AND candidate.available=1 ORDER BY candidate.is_playlist DESC,candidate.disc_number,candidate.normalized_relative_path LIMIT 1)) WHERE f.available=1 ORDER BY g.id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Emulated launch targets could not be read.")?;
        let mut targets = BTreeMap::new();
        for row in rows {
            let extensions: Vec<String> = serde_json::from_str(&row.supported_extensions_json)
                .map_err(|_| "Stored emulator extensions are invalid.")?;
            targets.insert(
                row.group_id,
                LaunchRecord {
                    title: row.title,
                    root: row.directory_path.into(),
                    rom_relative: row.relative_path.into(),
                    executable: row.executable_path.into(),
                    argument_template: row.argument_template,
                    working_directory: row.working_directory.map(Into::into),
                    extensions,
                },
            );
        }
        let mut cache = self
            .cache
            .write()
            .map_err(|_| "The emulation target cache is unavailable.")?;
        *cache = Cache {
            configured_sources: usize::try_from(configured_sources).unwrap_or(usize::MAX),
            targets,
        };
        Ok(())
    }

    fn resolve(&self, game: &SourceGameRef) -> Result<LaunchTarget, SourceError> {
        if game.source_instance_id != self.id {
            return Err(unavailable("The game belongs to another source."));
        }
        let cache = self
            .cache
            .read()
            .map_err(|_| unavailable("The emulation target cache is unavailable."))?;
        let record = cache
            .targets
            .get(&game.source_game_id)
            .ok_or_else(|| unavailable("No available ROM and emulator selection exists."))?;
        if !safe_absolute(&record.root)
            || record.rom_relative.is_absolute()
            || record.rom_relative.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(unavailable("The configured ROM path is unsafe."));
        }
        let root = record
            .root
            .canonicalize()
            .map_err(|_| unavailable("The configured ROM directory is unavailable."))?;
        let rom = root
            .join(&record.rom_relative)
            .canonicalize()
            .map_err(|_| unavailable("The selected ROM file is unavailable."))?;
        if !rom.starts_with(&root) || !rom.is_file() || rom.ancestors().any(reparse) {
            return Err(unavailable(
                "The selected ROM file is unsafe or unavailable.",
            ));
        }
        let extension = rom
            .extension()
            .map(|value| value.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if extension != "m3u" && !record.extensions.contains(&extension) {
            return Err(unavailable(
                "The selected emulator profile does not support this ROM format.",
            ));
        }
        let executable = record
            .executable
            .canonicalize()
            .map_err(|_| unavailable("The configured emulator executable is unavailable."))?;
        if !executable.is_file()
            || executable.ancestors().any(reparse)
            || !executable
                .extension()
                .is_some_and(|value| value.eq_ignore_ascii_case("exe"))
        {
            return Err(unavailable(
                "The configured emulator executable is unsafe or invalid.",
            ));
        }
        if record
            .working_directory
            .as_deref()
            .is_some_and(|path| !path.is_dir() || path.ancestors().any(reparse))
        {
            return Err(unavailable(
                "The configured emulator working directory is unavailable.",
            ));
        }
        let arguments = expand_arguments(&record.argument_template, &rom, &record.title)
            .map_err(|reason| unavailable(&reason))?;
        Ok(LaunchTarget::Executable {
            program: executable,
            arguments,
            working_directory: record.working_directory.clone(),
        })
    }
}

#[async_trait]
impl LibrarySource for EmulationSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.id
    }

    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }

    fn launch_notice(&self) -> &str {
        "The configured emulator is started directly; Running requires verification of that new process."
    }

    /// Each copy is one ROM file (its id is the location).
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let rows: Vec<(String, String, String, bool)> = sqlx::query_as(
            "SELECT f.id, rs.directory_path, f.relative_path, f.available FROM rom_files f \
             JOIN rom_sources rs ON rs.id=f.rom_source_id",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default();
        let files: BTreeMap<String, (PathBuf, bool)> = rows
            .into_iter()
            .map(|(id, directory, relative, available)| {
                (id, (Path::new(&directory).join(relative), available))
            })
            .collect();
        let count = copies.len();
        tokio::task::spawn_blocking(move || {
            copies
                .iter()
                .map(|copy| match files.get(&copy.location_key) {
                    // Back again after a scan had missed it: only a scan makes it startable.
                    Some((file, false)) if file_state(file) == Presence::Present => {
                        Presence::FoundElsewhere
                    }
                    Some((file, _)) => file_state(file),
                    None => Presence::Unknown,
                })
                .collect()
        })
        .await
        .unwrap_or_else(|_| vec![Presence::Unknown; count])
    }

    async fn availability(&self) -> Result<Availability, SourceError> {
        let cache = self
            .cache
            .read()
            .map_err(|_| unavailable("The emulation target cache is unavailable."))?;
        if cache.configured_sources == 0 {
            Ok(Availability::RequiresConfiguration {
                missing_fields: vec!["emulatorProfiles".into(), "romSources".into()],
            })
        } else if cache.targets.is_empty() {
            Ok(Availability::Degraded {
                reason: "ROM sources are configured, but no currently launchable ROM target is cached. Refresh after checking paths.".into(),
            })
        } else {
            Ok(Availability::Available)
        }
    }

    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let result = super::scanner::scan(&self.pool, context, sink).await;
        if self.refresh_cache().await.is_err() {
            return Err(unavailable(
                "ROM scanning finished, but launch targets could not be refreshed.",
            ));
        }
        result
    }

    fn launch_target(&self, game: &SourceGameRef) -> Result<LaunchTarget, SourceError> {
        self.resolve(game)
    }
}

fn reparse(path: &Path) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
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

fn unavailable(reason: &str) -> SourceError {
    SourceError::Unavailable {
        reason: reason.into(),
    }
}
