use super::local_support::{descriptor, failure, installed, safe_absolute, stream_local};
use crate::{
    domain::*,
    plugins::{
        ConfigurationFieldDescriptor, ConfigurationFieldKind, LibrarySource, ScanSink,
        SourceDescriptor,
    },
};
use async_trait::async_trait;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

enum Roots {
    Fixed(Vec<PathBuf>),
    Stored(sqlx::SqlitePool),
}
pub struct FolderSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    roots: Roots,
}
impl FolderSource {
    pub fn new(roots: Vec<PathBuf>) -> Self {
        let mut descriptor = descriptor("folder", "Game folders");
        descriptor.capabilities.launch_target = true;
        descriptor
            .required_configuration
            .push(ConfigurationFieldDescriptor {
                key: "scanPaths".into(),
                label: "Absolute game folders (one per line)".into(),
                kind: ConfigurationFieldKind::Text,
                required: true,
            });
        Self {
            id: "folder-local".into(),
            descriptor,
            roots: Roots::Fixed(roots),
        }
    }
    pub fn with_database(pool: sqlx::SqlitePool) -> Self {
        let mut source = Self::new(vec![]);
        source.roots = Roots::Stored(pool);
        source
    }
    async fn roots(&self) -> Result<Vec<PathBuf>, SourceError> {
        match &self.roots {
            Roots::Fixed(roots) => Ok(roots.clone()),
            Roots::Stored(pool) => sqlx::query_scalar::<_, String>(
                "SELECT path FROM source_scan_paths WHERE source_instance_id = ? ORDER BY path",
            )
            .bind(self.id.as_str())
            .fetch_all(pool)
            .await
            .map(|paths| paths.into_iter().map(PathBuf::from).collect())
            .map_err(|_| failure("Folder scan configuration could not be loaded.")),
        }
    }
}
fn junk_directory(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "redist"
            | "_commonredist"
            | "thirdparty"
            | "directx"
            | "$recycle.bin"
            | "system volume information"
    )
}
fn candidate_score(path: &Path, root: &Path, bytes: u64) -> Option<i64> {
    let name = path.file_stem()?.to_str()?.to_lowercase();
    if ["unins", "setup", "crash", "vcredist", "dxsetup"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        || name.contains("_launcher_installer")
    {
        return None;
    }
    let depth = path.strip_prefix(root).ok()?.components().count() as i64;
    let root_name = root
        .file_name()?
        .to_string_lossy()
        .to_lowercase()
        .replace([' ', '-', '_'], "");
    let compact = name.replace([' ', '-', '_'], "");
    let mut score = 100 - depth * 8;
    if compact == root_name || compact.strip_suffix("win64shipping") == Some(root_name.as_str()) {
        score += 70;
    }
    if name.contains("launcher") || name.contains("bootstrap") {
        score -= 80;
    }
    if name.contains("shipping") {
        score += 30;
    }
    // A capped secondary signal: a huge helper cannot beat strong path/name evidence.
    score += (bytes / (1024 * 1024)).min(20) as i64;
    Some(score)
}
fn choose(root: &Path, issues: &mut usize) -> Option<PathBuf> {
    let mut pending = vec![(root.to_path_buf(), 0usize)];
    let mut best: Option<(i64, PathBuf)> = None;
    let mut visited = 0;
    while let Some((directory, depth)) = pending.pop() {
        if depth > 32 {
            *issues += 1;
            continue;
        }
        let entries = match std::fs::read_dir(directory) {
            Ok(entries) => entries,
            Err(_) => {
                *issues += 1;
                continue;
            }
        };
        for entry in entries {
            visited += 1;
            if visited > 100_000 {
                *issues += 1;
                return best.map(|(_, path)| path);
            }
            let Ok(entry) = entry else {
                *issues += 1;
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                *issues += 1;
                continue;
            };
            let path = entry.path();
            if reparse(&path) {
                continue;
            }
            if meta.is_dir() {
                if !junk_directory(&entry.file_name().to_string_lossy()) {
                    pending.push((path, depth + 1));
                }
            } else if meta.is_file()
                && path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
            {
                if let Some(score) = candidate_score(&path, root, meta.len()) {
                    if best.as_ref().is_none_or(|(old, old_path)| {
                        score > *old || (score == *old && path < *old_path)
                    }) {
                        best = Some((score, path));
                    }
                }
            }
        }
    }
    best.map(|(_, path)| path)
}
fn reparse(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return true;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT: no junction/symlink traversal.
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
#[async_trait]
impl LibrarySource for FolderSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.id
    }
    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }
    fn launch_target(
        &self,
        game: &crate::domain::SourceGameRef,
    ) -> Result<crate::domain::LaunchTarget, SourceError> {
        if &game.source_instance_id != self.instance_id() {
            return Err(failure("Wrong folder source instance."));
        }
        let root = PathBuf::from(&game.source_game_id);
        if !safe_absolute(&root) || root.ancestors().any(reparse) {
            return Err(failure("Unsafe folder launch root."));
        }
        let mut issues = 0;
        let program = choose(&root, &mut issues)
            .ok_or_else(|| failure("No candidate executable for this folder."))?;
        if issues > 0 {
            return Err(failure("Folder executable selection was incomplete."));
        }
        Ok(crate::domain::LaunchTarget::Executable {
            program,
            arguments: vec![],
            working_directory: None,
        })
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        if self.roots().await?.is_empty() {
            Ok(Availability::RequiresConfiguration {
                missing_fields: vec!["scanPaths".into()],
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
        let roots = self.roots().await?;
        let instance = self.id.clone();
        stream_local(context,sink,move |emit| {
            if roots.len() > 32 { return Err(failure("At most 32 scan roots are supported.")); }
            let mut issues = 0;
            let mut seen = BTreeSet::new();
            for root in roots {
                if !safe_absolute(&root) || reparse(&root) { issues += 1;continue; }
                let Ok(entries) = std::fs::read_dir(&root) else { issues += 1;continue; };
                let mut games = Vec::new();
                let mut direct_exe = false;
                for entry in entries {
                    let Ok(entry) = entry else { issues += 1;continue; };
                    if reparse(&entry.path()) { continue; }
                    if entry.path().is_dir() && !junk_directory(&entry.file_name().to_string_lossy()) { games.push(entry.path()); }
                    if entry.path().extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) && candidate_score(&entry.path(),&root,0).is_some() { direct_exe = true; }
                }
                // A root may be one game or a collection of immediate game directories.
                if direct_exe { games = vec![root]; }
                games.sort();
                for game_root in games {
                    let Some(candidate) = choose(&game_root,&mut issues) else { continue; };
                    let identity = game_root.to_string_lossy().replace('/',"\\").to_lowercase();
                    if identity.len() > 512 { issues += 1;continue; }
                    if !seen.insert(identity.clone()) { continue; }
                    let title = game_root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    tracing::debug!(event="folder_candidate", directory=%game_root.display(), candidate=%candidate.display(), "Selected by filename/path score with capped size signal; not executed");
                    match installed(&instance,identity,title,game_root) {
                        Ok(game) => if !emit(game) { return Ok(issues); },
                        Err(_) => issues += 1,
                    }
                }
            }
            Ok(issues)
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn score_prefers_game_over_large_bootstrapper() {
        let root = Path::new(r"C:\Games\Example");
        assert!(
            candidate_score(&root.join("Example.exe"), root, 10).unwrap()
                > candidate_score(&root.join("Launcher.exe"), root, 500_000_000).unwrap()
        );
        for name in [
            "unins000.exe",
            "setup.exe",
            "CrashReport.exe",
            "vcredist_x64.exe",
            "game_launcher_installer.exe",
        ] {
            assert!(candidate_score(&root.join(name), root, 1).is_none());
        }
    }
}
