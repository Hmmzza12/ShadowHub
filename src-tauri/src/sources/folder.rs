use super::local_support::{self, descriptor, failure, installed, safe_absolute, stream_local};
use crate::{
    domain::*,
    plugins::{
        ConfigurationFieldDescriptor, ConfigurationFieldKind, InstalledCopy, LibrarySource,
        Presence, ScanSink, SourceDescriptor,
    },
};
use async_trait::async_trait;
use sqlx::SqlitePool;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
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
/// A program a game folder could start, with what ranks it (D80).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Candidate {
    pub path: PathBuf,
    pub score: i64,
    pub size: u64,
    pub has_icon: bool,
}

/// How many programs of one folder are kept, best first.
const KEEP: usize = 24;
/// How many of the plain programs are asked whether they carry an icon (the biggest ones).
const ICON_CHECKS: usize = 8;

/// Names that start a program that is never the game: uninstallers, installers and redistributables,
/// crash handlers and reporters, anti-cheat, updaters and the helpers a launcher or engine runs.
const HELPER_PREFIXES: [&str; 44] = [
    "unins",
    "uninst",
    "setup",
    "install",
    "vcredist",
    "vc_redist",
    "vcruntime",
    "dxsetup",
    "dxwebsetup",
    "dotnet",
    "ndp3",
    "ndp4",
    "oalinst",
    "directx",
    "redist",
    "ue4prereq",
    "ueprereq",
    "unitycrashhandler",
    "crashreport",
    "crashhandler",
    "crashpad",
    "crashsender",
    "crash_report",
    "crash_handler",
    "bugreport",
    "bug_report",
    "errorreport",
    "steamerrorreporter",
    "easyanticheat",
    "battleye",
    "beservice",
    "beclient",
    "anticheat",
    "start_protected_game",
    "updater",
    "patcher",
    "webhelper",
    "cefsubprocess",
    "unrealcefsubprocess",
    "crashreporter",
    "gamingrepair",
    "launcherhelper",
    "benchmarktool",
    "7za",
];
/// Endings of such names: BattlEye's `Game_BE.exe`, `…Helper`, `…Subprocess`, `…CrashHandler`.
const HELPER_SUFFIXES: [&str; 12] = [
    "_be",
    "-be",
    "helper",
    "subprocess",
    "crashhandler",
    "crashreporter",
    "reporter",
    "prereqsetup",
    "installer",
    "uninstaller",
    "redist",
    "updater",
];
/// Names that hold one of these anywhere.
const HELPER_PARTS: [&str; 6] = [
    "anticheat",
    "crashreport",
    "redistributable",
    "prereq",
    "_launcher_installer",
    "crash_handler",
];
/// Whole names.
const HELPER_NAMES: [&str; 5] = ["be", "eac", "update", "patch", "dxsetup"];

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

/// A program that is never the game (D80).
fn helper(stem: &str) -> bool {
    let name = stem.to_lowercase();
    HELPER_PREFIXES
        .iter()
        .any(|prefix| name.starts_with(prefix))
        || HELPER_SUFFIXES.iter().any(|suffix| name.ends_with(suffix))
        || HELPER_PARTS.iter().any(|part| name.contains(part))
        || HELPER_NAMES.contains(&name.as_str())
}

/// Why a program is never offered as the game, in a few words ("crash handler", "uninstaller"); none for one
/// that could be the game (D96, for the properties window).
pub fn skip_reason(stem: &str) -> Option<&'static str> {
    if !helper(stem) {
        return None;
    }
    let name = stem.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
    Some(if has(&["unins", "uninst"]) {
        "uninstaller"
    } else if has(&[
        "cheat",
        "battleye",
        "beservice",
        "beclient",
        "protected",
        "eac",
    ]) || name.ends_with("_be")
        || name.ends_with("-be")
        || name == "be"
    {
        "anti-cheat"
    } else if has(&[
        "crash",
        "bugreport",
        "bug_report",
        "errorreport",
        "reporter",
    ]) {
        "crash handler"
    } else if has(&[
        "redist",
        "vcruntime",
        "dotnet",
        "ndp",
        "directx",
        "dxsetup",
        "dxwebsetup",
        "oalinst",
        "prereq",
        "7za",
    ]) {
        "redistributable"
    } else if has(&["setup", "install"]) {
        "installer"
    } else if has(&["update", "patch"]) {
        "updater"
    } else {
        "helper"
    })
}

/// The programs of a game's folder that were left out, and why, shallowest first (at most 12): what the
/// properties window lists under the game file, so it is clear nothing was lost.
pub fn skipped(root: &Path) -> Vec<(PathBuf, &'static str)> {
    let mut pending = vec![(root.to_path_buf(), 0usize)];
    let mut found: Vec<(usize, PathBuf, &'static str)> = Vec::new();
    let mut visited = 0;
    'walk: while let Some((directory, depth)) = pending.pop() {
        if depth > 8 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > 20_000 {
                break 'walk;
            }
            let Ok(meta) = entry.metadata() else { continue };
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
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
            {
                if let Some(reason) = path
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .and_then(skip_reason)
                {
                    found.push((depth, path, reason));
                }
            }
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    found
        .into_iter()
        .take(12)
        .map(|(_, path, reason)| (path, reason))
        .collect()
}

/// Letters and digits only, lower case: names compare by what they say, not how they are spelled.
fn squash(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// A program's name without the words that only say which build it is (`Game-Win64-Shipping`, `Game_x64`).
fn program_name(stem: &str) -> String {
    let mut name = squash(stem);
    loop {
        let before = name.len();
        for noise in ["shipping", "win64", "win32", "x64", "x86"] {
            if let Some(shorter) = name.strip_suffix(noise) {
                name = shorter.to_owned();
            }
        }
        if name.len() == before {
            return name;
        }
    }
}

/// Whether the program is named like the game's folder: the same name, or one holds the other.
fn matches_folder(stem: &str, folder: &str) -> bool {
    let (program, folder) = (program_name(stem), squash(folder));
    if program.is_empty() || folder.is_empty() {
        return false;
    }
    program == folder
        || (program.chars().count() >= 5 && folder.contains(&program))
        || (folder.chars().count() >= 5 && program.contains(&folder))
}

/// Unreal's real program: `…\Binaries\Win64\Game-Win64-Shipping.exe`.
fn unreal_shipping(path: &Path, stem: &str) -> bool {
    let has = |name: &str| {
        path.components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(name))
    };
    stem.to_lowercase().ends_with("shipping") && has("binaries") && has("win64")
}

/// What puts a program first (D80): none for a helper; then, in bands that never mix, a name like the
/// game's folder, Unreal's `Binaries\Win64\*-Shipping.exe`, and the rest by icon and then size. Near the
/// top of a band the shallower, the bigger and the less launcher-like come first.
pub fn candidate_score(path: &Path, root: &Path, bytes: u64, has_icon: bool) -> Option<i64> {
    let stem = path.file_stem()?.to_str()?;
    if helper(stem) {
        return None;
    }
    let depth = path.strip_prefix(root).ok()?.components().count() as i64;
    let folder = root.file_name()?.to_string_lossy();
    let megabytes = (bytes / (1024 * 1024)) as i64;
    let mut score = if matches_folder(stem, &folder) {
        100_000 + megabytes.min(20)
    } else if unreal_shipping(path, stem) {
        50_000 + megabytes.min(20)
    } else {
        // "The biggest with an icon": any program with an icon before any without, each by size.
        (if has_icon { 10_000 } else { 0 }) + megabytes.min(4_000)
    };
    score -= depth * 8;
    let name = stem.to_lowercase();
    if name.contains("launcher") || name.contains("bootstrap") {
        score -= 80;
    }
    Some(score)
}

/// Every program in the game's folder that could be the game, best first (at most `KEEP`).
pub fn candidates(root: &Path, issues: &mut usize) -> Vec<Candidate> {
    let mut pending = vec![(root.to_path_buf(), 0usize)];
    let mut found: Vec<Candidate> = Vec::new();
    let mut visited = 0;
    'walk: while let Some((directory, depth)) = pending.pop() {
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
                break 'walk;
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
                if let Some(score) = candidate_score(&path, root, meta.len(), false) {
                    found.push(Candidate {
                        path,
                        score,
                        size: meta.len(),
                        has_icon: false,
                    });
                }
            }
        }
    }
    let order =
        |a: &Candidate, b: &Candidate| b.score.cmp(&a.score).then_with(|| a.path.cmp(&b.path));
    found.sort_by(order);
    // Icons only decide among the plain programs, and only the biggest few are asked.
    for candidate in found
        .iter_mut()
        .filter(|c| c.score < 10_000)
        .take(ICON_CHECKS)
    {
        if local_support::has_icon(&candidate.path) {
            candidate.has_icon = true;
            if let Some(score) = candidate_score(&candidate.path, root, candidate.size, true) {
                candidate.score = score;
            }
        }
    }
    found.sort_by(order);
    found.truncate(KEEP);
    found
}

fn choose(root: &Path, issues: &mut usize) -> Option<PathBuf> {
    candidates(root, issues)
        .into_iter()
        .next()
        .map(|candidate| candidate.path)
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
/// Now, in unix milliseconds.
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

/// Keeps one game's programs, best first. The program the person picked stays picked as long as it is
/// still there; one that has gone loses the choice, and the best of the rest starts the game.
pub async fn store_candidates(
    pool: &SqlitePool,
    instance: &str,
    identity: &str,
    list: &[Candidate],
    now: i64,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let picked: Option<String> = sqlx::query_scalar(
        "SELECT path FROM folder_executables WHERE source_instance_id=? AND source_game_id=? AND chosen=1",
    )
    .bind(instance)
    .bind(identity)
    .fetch_optional(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM folder_executables WHERE source_instance_id=? AND source_game_id=?")
        .bind(instance)
        .bind(identity)
        .execute(&mut *tx)
        .await?;
    for (index, candidate) in list.iter().enumerate() {
        let path = candidate.path.to_string_lossy().into_owned();
        let chosen = picked.as_deref() == Some(path.as_str());
        sqlx::query(
            "INSERT INTO folder_executables(source_instance_id,source_game_id,path,rank,score,size_bytes,has_icon,chosen,seen_at) \
             VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .bind(instance)
        .bind(identity)
        .bind(path)
        .bind(index as i64 + 1)
        .bind(candidate.score)
        .bind(candidate.size as i64)
        .bind(i64::from(candidate.has_icon))
        .bind(i64::from(chosen))
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

impl FolderSource {
    /// Stores what a scan found. Games the scan no longer lists are forgotten only after a complete
    /// scan: a partial one may simply not have reached them.
    async fn remember(&self, found: &[(String, Vec<Candidate>)], complete: bool) {
        let Roots::Stored(pool) = &self.roots else {
            return;
        };
        let now = now_ms();
        for (identity, list) in found {
            if let Err(error) = store_candidates(pool, self.id.as_str(), identity, list, now).await
            {
                tracing::warn!(event = "folder_executables_not_saved", message = %error, "A folder game's programs were not saved");
            }
        }
        if !complete {
            return;
        }
        let kept: BTreeSet<&str> = found
            .iter()
            .map(|(identity, _)| identity.as_str())
            .collect();
        let known: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT source_game_id FROM folder_executables WHERE source_instance_id=?",
        )
        .bind(self.id.as_str())
        .fetch_all(pool)
        .await
        .unwrap_or_default();
        for identity in known.iter().filter(|id| !kept.contains(id.as_str())) {
            let _ = sqlx::query(
                "DELETE FROM folder_executables WHERE source_instance_id=? AND source_game_id=?",
            )
            .bind(self.id.as_str())
            .bind(identity)
            .execute(pool)
            .await;
        }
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
    /// The folder with a program in it: an uninstaller can leave settings or saves behind. The programs the
    /// last scan listed are looked at first, and the folder is searched only when none of them is left.
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let mut listed: std::collections::BTreeMap<String, Vec<PathBuf>> = Default::default();
        if let Roots::Stored(pool) = &self.roots {
            let rows: Vec<(String, String)> = sqlx::query_as(
                "SELECT source_game_id, path FROM folder_executables WHERE source_instance_id=? ORDER BY rank",
            )
            .bind(self.id.as_str())
            .fetch_all(pool)
            .await
            .unwrap_or_default();
            for (game, path) in rows {
                listed.entry(game).or_default().push(path.into());
            }
        }
        let count = copies.len();
        tokio::task::spawn_blocking(move || {
            copies
                .iter()
                .map(|copy| {
                    let root = Path::new(&copy.source_game_id);
                    match local_support::folder_state(root) {
                        Presence::Present => {}
                        other => return other,
                    }
                    if listed
                        .get(&copy.source_game_id)
                        .is_some_and(|programs| programs.iter().any(|path| path.is_file()))
                    {
                        return Presence::Present;
                    }
                    let mut issues = 0;
                    match choose(root, &mut issues) {
                        Some(_) => Presence::Present,
                        None if issues > 0 => Presence::Unknown,
                        None => Presence::Gone,
                    }
                })
                .collect()
        })
        .await
        .unwrap_or_else(|_| vec![Presence::Unknown; count])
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
        // Every game's programs, best first, for the database (D80).
        let found: Arc<Mutex<Vec<(String, Vec<Candidate>)>>> = Arc::default();
        let kept = found.clone();
        let summary = stream_local(context,sink,move |emit| {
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
                    if entry.path().extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) && candidate_score(&entry.path(),&root,0,false).is_some() { direct_exe = true; }
                }
                // A root may be one game or a collection of immediate game directories.
                if direct_exe { games = vec![root]; }
                games.sort();
                for game_root in games {
                    let ranked = candidates(&game_root,&mut issues);
                    let Some(candidate) = ranked.first().map(|best| best.path.clone()) else { continue; };
                    let identity = game_root.to_string_lossy().replace('/',"\\").to_lowercase();
                    if identity.len() > 512 { issues += 1;continue; }
                    if !seen.insert(identity.clone()) { continue; }
                    let title = game_root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    tracing::debug!(event="folder_candidate", directory=%game_root.display(), candidate=%candidate.display(), others=ranked.len().saturating_sub(1), "Ranked by name, path, icon and size; not executed");
                    if let Ok(mut all) = kept.lock() { all.push((identity.clone(), ranked)); }
                    match installed(&instance,identity,title,game_root) {
                        Ok(game) => if !emit(game) { return Ok(issues); },
                        Err(_) => issues += 1,
                    }
                }
            }
            Ok(issues)
        }).await?;
        let complete = matches!(summary.completion, ScanCompletion::Complete);
        let found = found.lock().map(|all| all.clone()).unwrap_or_default();
        self.remember(&found, complete).await;
        Ok(summary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn score_prefers_game_over_large_bootstrapper() {
        let root = Path::new(r"C:\Games\Example");
        assert!(
            candidate_score(&root.join("Example.exe"), root, 10, false).unwrap()
                > candidate_score(&root.join("Launcher.exe"), root, 500_000_000, false).unwrap()
        );
        for name in [
            "unins000.exe",
            "setup.exe",
            "CrashReport.exe",
            "vcredist_x64.exe",
            "game_launcher_installer.exe",
        ] {
            assert!(candidate_score(&root.join(name), root, 1, false).is_none());
        }
    }
}
