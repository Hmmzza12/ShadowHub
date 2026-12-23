//! Games added by the user, and what can be done with games no store manages: add one by hand
//! (name, program, optional cover), remove it from the library (and put it back), and find or run
//! the uninstaller it registered with Windows. Store games are never handled here; their stores
//! install and uninstall them.
use crate::{
    application::ScanCoordinator,
    domain::SourceInstanceId,
    infrastructure::{
        artwork::{convert, ArtworkCache},
        launch::reparse,
    },
    sources::{
        local_support::RegistryReader,
        manual::{identity, valid_program, INSTANCE},
    },
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

const UNINSTALL_KEYS: [&str; 2] = [
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
];
const UNINSTALL_FIELDS: [&str; 4] = [
    "DisplayName",
    "InstallLocation",
    "UninstallString",
    "DisplayIcon",
];
/// The largest image file accepted as a cover. It is converted (and made smaller) before it is
/// stored, so this is about the picked file, not what is kept.
const MAX_COVER: usize = 20 * 1024 * 1024;
/// More entries than one game can have; `restore` refuses longer lists.
const MAX_ENTRIES: usize = 16;
/// Source types whose games no store manages ("unlinked").
const UNLINKED: [&str; 2] = ["manual", "folder"];

/// A Windows-registered uninstaller for a game, as shown before asking.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uninstaller {
    pub display_name: String,
}

/// What SHADOW HUB itself knows about a game no store manages, for its Information card.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedFacts {
    /// Unix ms when the game came into the library.
    pub added_at: i64,
    /// The program's folder, if the game has one on this PC.
    pub folder: Option<String>,
}

/// One "added by you" entry: the program and the name it was given. `remove` returns the ones it
/// forgot, and `restore` takes them to undo that.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualEntry {
    pub program: String,
    pub title: String,
}

/// What can run: a program and its arguments, started in `folder`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UninstallCommand {
    pub program: PathBuf,
    pub arguments: Vec<String>,
    /// The uninstaller's working folder; never SHADOW HUB's own (see `working_folder`).
    pub folder: Option<PathBuf>,
}

/// A folder as it is spelled on disk (letter case), when it still exists; else as given.
fn spelled(folder: &str) -> String {
    match std::fs::canonicalize(folder) {
        Ok(real) if real.is_dir() => {
            let real = real.to_string_lossy();
            // Windows hands back an extended-length path (\\?\C:\...).
            match real.strip_prefix(r"\\?\") {
                Some(plain) if !plain.starts_with("UNC\\") => plain.to_owned(),
                _ => real.into_owned(),
            }
        }
        _ => folder.to_owned(),
    }
}

/// Where an uninstaller starts: the game's registered install folder when it exists, else the
/// uninstaller's own folder. Some uninstallers look for their files relative to it.
pub fn working_folder(install_location: &str, program: &Path) -> Option<PathBuf> {
    let location = install_location.trim().trim_matches('"');
    if !location.is_empty() {
        let location = PathBuf::from(location);
        if location.is_absolute() && location.is_dir() {
            return Some(location);
        }
    }
    program.parent().map(Path::to_path_buf)
}

fn normal(path: &str) -> String {
    path.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn inside(path: &str, folder: &str) -> bool {
    path == folder || path.starts_with(&format!("{folder}\\"))
}

/// A folder deep enough to belong to one game (never "C:\" or "C:\Program Files").
fn specific(folder: &str) -> bool {
    folder.split('\\').filter(|part| !part.is_empty()).count() >= 3
}

fn split_arguments(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for c in text.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    out.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// Shells and script hosts: never started as an "uninstaller", wherever they are.
const SHELLS: [&str; 12] = [
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "wscript.exe",
    "cscript.exe",
    "mshta.exe",
    "rundll32.exe",
    "regsvr32.exe",
    "bash.exe",
    "sh.exe",
    "wsl.exe",
    "conhost.exe",
];

/// A product code exactly as Windows Installer writes it: {8-4-4-4-12 hex digits}.
fn product_code(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 38
        && bytes[0] == b'{'
        && bytes[37] == b'}'
        && bytes[1..37].iter().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                *b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

/// Reads an UninstallString. Only two shapes are ever run, and never through a shell:
/// - an existing .exe at an absolute path (with its arguments), which is not a shell or script
///   host and not a part of Windows;
/// - Windows Installer removing one product: the line must be just "/X{GUID}" or "/I{GUID}" (how
///   many products register themselves), and what runs is always System32\msiexec.exe /x {GUID}.
///   Other switches (/package, a file path, quiet flags) are refused.
pub fn parse_uninstall(command: &str, system_root: &Path) -> Option<UninstallCommand> {
    let command = command.trim();
    let (program, rest) = if let Some(stripped) = command.strip_prefix('"') {
        let end = stripped.find('"')?;
        (stripped[..end].to_owned(), stripped[end + 1..].to_owned())
    } else {
        // ASCII-only, so the position is the same in the original text.
        let lower = command.to_ascii_lowercase();
        let end = lower.find(".exe")? + 4;
        (command[..end].to_owned(), command[end..].to_owned())
    };
    let name = Path::new(&program)
        .file_name()?
        .to_string_lossy()
        .to_lowercase();
    if name == "msiexec.exe" {
        let rest = rest.trim();
        let switch = rest.get(..2)?.to_ascii_lowercase();
        let guid = rest.get(2..)?.trim_start();
        if !matches!(switch.as_str(), "/x" | "/i") || !product_code(guid) {
            return None;
        }
        let program = system_root.join("System32").join("msiexec.exe");
        return Some(UninstallCommand {
            folder: program.parent().map(Path::to_path_buf),
            program,
            arguments: vec!["/x".into(), guid.to_owned()],
        });
    }
    let path = PathBuf::from(&program);
    // Where the path really leads, so ".." or a short name cannot reach into Windows unseen.
    let real = |path: &Path| {
        let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
        normal(&resolved.to_string_lossy())
    };
    let exe = path.is_absolute()
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        && !SHELLS.contains(&name.as_str())
        && std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file())
        && !path.ancestors().any(reparse)
        && !inside(&real(&path), &real(system_root));
    exe.then(|| UninstallCommand {
        folder: path.parent().map(Path::to_path_buf),
        program: path,
        arguments: split_arguments(&rest),
    })
}

/// One argument as it must appear on a Windows command line (the rules CommandLineToArgvW reads).
fn quoted(argument: &str) -> String {
    if !argument.is_empty() && !argument.contains([' ', '\t', '"']) {
        return argument.to_owned();
    }
    let mut out = String::from('"');
    let mut backslashes = 0;
    for c in argument.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes + 1));
                backslashes = 0;
            }
            _ => backslashes = 0,
        }
        out.push(c);
    }
    out.extend(std::iter::repeat_n('\\', backslashes));
    out.push('"');
    out
}

/// The arguments as one string, for starting the program elevated.
pub fn parameters(arguments: &[String]) -> String {
    arguments
        .iter()
        .map(|argument| quoted(argument))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Starts the uninstaller directly (CreateProcess: the program and its arguments, no shell).
/// When Windows says the program needs administrator rights, that same program is started
/// elevated, which shows Windows' own UAC prompt.
fn start(command: &UninstallCommand) -> Result<(), String> {
    /// ERROR_ELEVATION_REQUIRED
    const ELEVATION_REQUIRED: i32 = 740;
    let mut process = std::process::Command::new(&command.program);
    process.args(&command.arguments);
    if let Some(folder) = &command.folder {
        process.current_dir(folder);
    }
    match process.spawn() {
        Ok(_) => Ok(()),
        Err(error) if error.raw_os_error() == Some(ELEVATION_REQUIRED) => elevate(command),
        Err(_) => Err("The uninstaller could not be started.".into()),
    }
}

#[cfg(windows)]
fn elevate(command: &UninstallCommand) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::{
        Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW},
        WindowsAndMessaging::SW_SHOWNORMAL,
    };
    let wide = |text: &std::ffi::OsStr| -> Vec<u16> { text.encode_wide().chain(Some(0)).collect() };
    let verb = wide("runas".as_ref());
    // The file is the uninstaller itself (already checked); the arguments go separately, so
    // nothing here is read as a command line by a shell.
    let file = wide(command.program.as_os_str());
    let arguments = wide(parameters(&command.arguments).as_ref());
    let folder = command
        .folder
        .as_deref()
        .or_else(|| command.program.parent())
        .map(|dir| wide(dir.as_os_str()));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOASYNC;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = arguments.as_ptr();
    info.lpDirectory = folder.as_ref().map_or(std::ptr::null(), |dir| dir.as_ptr());
    info.nShow = SW_SHOWNORMAL;
    // False also when the user answers No to the UAC prompt: nothing was started.
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err("Windows did not start the uninstaller. Nothing was removed.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn elevate(_: &UninstallCommand) -> Result<(), String> {
    Err("The uninstaller could not be started.".into())
}

/// Reads a picked cover image and converts it for the artwork store. Everything is checked here,
/// so an image that is too big or cannot be used is refused before anything is saved.
pub fn read_cover(path: &Path) -> Result<Vec<u8>, String> {
    let unreadable =
        || "This image could not be opened. Choose a PNG, JPEG or WebP image.".to_owned();
    let too_big = || "This image is larger than 20 MB. Choose a smaller one.".to_owned();
    let meta = std::fs::symlink_metadata(path).map_err(|_| unreadable())?;
    if !path.is_absolute() || !meta.is_file() || meta.len() == 0 || path.ancestors().any(reparse) {
        return Err(unreadable());
    }
    if meta.len() > MAX_COVER as u64 {
        return Err(too_big());
    }
    let bytes = std::fs::read(path).map_err(|_| unreadable())?;
    read_cover_bytes(&bytes)
}

/// The same checks and conversion for an image that is already in memory (a picture pasted from the clipboard).
pub fn read_cover_bytes(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let too_big = || "This image is larger than 20 MB. Choose a smaller one.".to_owned();
    if bytes.is_empty() || bytes.len() > MAX_COVER {
        return Err(too_big());
    }
    image::ImageReader::new(std::io::Cursor::new(&bytes))
        .with_guessed_format()
        .ok()
        .and_then(|reader| reader.format())
        .filter(|format| {
            matches!(
                format,
                image::ImageFormat::Png | image::ImageFormat::Jpeg | image::ImageFormat::WebP
            )
        })
        .ok_or("Choose a PNG, JPEG or WebP image.")?;
    convert(bytes, MAX_COVER).map_err(|_| {
        "This image is damaged or has too many pixels to open. Choose another one.".to_owned()
    })
}

/// `read_cover` off the async threads (decoding a big image takes a moment).
async fn converted_cover(path: &Path) -> Result<Vec<u8>, String> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || read_cover(&path))
        .await
        .map_err(|_| "This image could not be opened.".to_owned())?
}

#[derive(Clone)]
pub struct ManualGames {
    pool: SqlitePool,
    cache: ArtworkCache,
    scans: ScanCoordinator,
    /// HKLM and HKCU uninstall lists (fakes in tests).
    registries: Arc<Vec<Arc<dyn RegistryReader>>>,
    system_root: PathBuf,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl ManualGames {
    pub fn new(
        pool: SqlitePool,
        cache: ArtworkCache,
        scans: ScanCoordinator,
        registries: Vec<Arc<dyn RegistryReader>>,
        system_root: PathBuf,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            cache,
            scans,
            registries: Arc::new(registries),
            system_root,
            clock,
        }
    }

    /// Adds (or renames) a game by its program, scans it in, and sets the cover if one was
    /// picked. Returns the game's id.
    pub async fn add(
        &self,
        title: &str,
        program: &str,
        cover: Option<&str>,
    ) -> Result<String, String> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > 512 {
            return Err("Give the game a name (up to 512 characters).".into());
        }
        let program = PathBuf::from(program.trim());
        if !valid_program(&program) {
            return Err("Choose the game's program (.exe).".into());
        }
        let key = identity(&program);
        // Checked and converted before anything is saved, so a bad image adds nothing.
        let cover = match cover {
            Some(path) => Some(converted_cover(Path::new(path)).await?),
            None => None,
        };
        sqlx::query(
            "INSERT INTO manual_games(program,title,created_at) VALUES(?,?,?) \
             ON CONFLICT(program) DO UPDATE SET title=excluded.title",
        )
        .bind(&key)
        .bind(title)
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "The game could not be saved.".to_owned())?;
        self.refresh().await?;
        let game_id: String = sqlx::query_scalar(
            "SELECT game_id FROM game_sources WHERE source_instance_id=? AND external_id=?",
        )
        .bind(INSTANCE)
        .bind(&key)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The game could not be found after adding it.".to_owned())?
        .ok_or("The game could not be found after adding it.")?;
        // Adding a game that was removed from the library brings it back.
        let db = |_| "The game could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let shown = sqlx::query(
            "UPDATE collection_entries SET hidden=0,updated_at=? WHERE game_id=? AND hidden=1",
        )
        .bind((self.clock)())
        .bind(&game_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query("DELETE FROM removed_games WHERE game_id=?")
            .bind(&game_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        if shown.rows_affected() > 0 {
            self.bump(&mut tx).await.map_err(db)?;
        }
        tx.commit().await.map_err(db)?;
        if let Some(cover) = cover {
            self.save_cover(&game_id, cover).await?;
        }
        Ok(game_id)
    }

    async fn bump(&self, tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>) -> Result<(), sqlx::Error> {
        sqlx::query("UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1")
            .execute(&mut **tx)
            .await
            .map(|_| ())
    }

    /// Reads the games added by you into the library again, and waits for it.
    pub async fn refresh(&self) -> Result<(), String> {
        let run = self
            .scans
            .start_scan(&SourceInstanceId::new(INSTANCE))
            .await
            .map_err(|_| "Games added by you could not be refreshed.".to_owned())?;
        for _ in 0..300 {
            let progress = self
                .scans
                .status(&run.run_id)
                .await
                .map_err(|_| "Games added by you could not be refreshed.".to_owned())?;
            if !matches!(
                progress.state,
                crate::domain::ScanRunState::Queued | crate::domain::ScanRunState::Running
            ) {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Err("Adding the game took too long. It will appear after the next refresh.".into())
    }

    /// Puts the converted image into the artwork store and makes it this game's cover, as the
    /// user's own choice (never replaced by automatic art).
    async fn save_cover(&self, game_id: &str, cover: Vec<u8>) -> Result<(), String> {
        let relative = self.cache.store_converted(cover)?;
        let db = |_| "The cover could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind='cover'")
            .bind(game_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,'user','cover',?,?,'Chosen by you',1,1,?) \
             ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path,selected=1,manual=1,updated_at=excluded.updated_at",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(game_id)
        .bind(format!("user-file:{relative}"))
        .bind(&relative)
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
        )
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)
    }

    async fn entry_keys(&self, game_id: &str) -> Result<Vec<String>, String> {
        sqlx::query_scalar(
            "SELECT external_id FROM game_sources WHERE game_id=? AND source_instance_id=?",
        )
        .bind(game_id)
        .bind(INSTANCE)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The game could not be read.".to_owned())
    }

    /// "Remove from library", for a game no store manages: forgets its games-added-by-you entries
    /// and hides the game, in one step. Hidden games stay hidden through every refresh, so a
    /// rescan does not bring it back. Returns what was forgotten, for `restore`.
    pub async fn remove(&self, game_id: &str) -> Result<Vec<ManualEntry>, String> {
        if self.unlinked_folders(game_id).await?.is_none() {
            return Err("Only a game no store manages can be removed here.".into());
        }
        let db = |_| "The game could not be removed.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let entries: Vec<(String, String)> = sqlx::query_as(
            "SELECT program,title FROM manual_games WHERE program IN \
             (SELECT external_id FROM game_sources WHERE game_id=? AND source_instance_id=?) \
             ORDER BY program",
        )
        .bind(game_id)
        .bind(INSTANCE)
        .fetch_all(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "DELETE FROM manual_games WHERE program IN \
             (SELECT external_id FROM game_sources WHERE game_id=? AND source_instance_id=?)",
        )
        .bind(game_id)
        .bind(INSTANCE)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        self.hide(&mut tx, game_id, true).await.map_err(db)?;
        sqlx::query(
            "INSERT INTO removed_games(game_id,removed_at) VALUES(?,?) \
             ON CONFLICT(game_id) DO UPDATE SET removed_at=excluded.removed_at",
        )
        .bind(game_id)
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(entries
            .into_iter()
            .map(|(program, title)| ManualEntry { program, title })
            .collect())
    }

    /// "Locate…": the game was moved, and `program` is where it is now. The game keeps its id, so its play
    /// time, achievements, art, saves and settings stay with it. A game added by hand points to the new
    /// program from now on; a game from a game folder gets it as an entry of its own.
    pub async fn locate(&self, game_id: &str, program: &str) -> Result<(), String> {
        if self.unlinked_folders(game_id).await?.is_none() {
            return Err("This game belongs to a store. Install it there.".into());
        }
        let program = PathBuf::from(program.trim());
        if !valid_program(&program) {
            return Err("Choose the game's program (.exe).".into());
        }
        let key = identity(&program);
        let folder = program
            .parent()
            .map(|folder| folder.to_string_lossy().into_owned())
            .ok_or("Choose the game's program (.exe).")?;
        let db = |_| "The game could not be saved.".to_owned();
        let now = (self.clock)();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let used: Option<(String, String, String)> = sqlx::query_as(
            "SELECT gs.id, gs.game_id, g.title FROM game_sources gs JOIN games g ON g.id=gs.game_id \
             WHERE gs.source_instance_id=? AND gs.external_id=?",
        )
        .bind(INSTANCE)
        .bind(&key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?;
        if let Some((_, other, title)) = &used {
            if other != game_id {
                return Err(format!(
                    "That program is already in your library as “{title}”."
                ));
            }
        }
        // The entry that is looked for: one whose program is gone, else any the game has.
        let entries: Vec<(String, String, bool)> = sqlx::query_as(
            "SELECT gs.id, gs.external_id, EXISTS(SELECT 1 FROM installations i \
                 WHERE i.game_source_id=gs.id AND i.state='installed') \
             FROM game_sources gs WHERE gs.game_id=? AND gs.source_instance_id=? ORDER BY 3, gs.id",
        )
        .bind(game_id)
        .bind(INSTANCE)
        .fetch_all(&mut *tx)
        .await
        .map_err(db)?;
        let source = match (&used, entries.first()) {
            (Some((id, _, _)), _) => id.clone(),
            (None, Some((id, old, _))) => {
                sqlx::query("UPDATE game_sources SET external_id=?, last_seen_at=MAX(last_seen_at, ?) WHERE id=?")
                    .bind(&key)
                    .bind(now)
                    .bind(id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
                sqlx::query("UPDATE manual_games SET program=? WHERE program=?")
                    .bind(&key)
                    .bind(old)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
                id.clone()
            }
            (None, None) => {
                let id = uuid::Uuid::new_v4().to_string();
                sqlx::query(
                    "INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at,reported_title) \
                     SELECT ?, id, ?, ?, 'unknown', ?, ?, title FROM games WHERE id=?",
                )
                .bind(&id)
                .bind(INSTANCE)
                .bind(&key)
                .bind(now)
                .bind(now)
                .bind(game_id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
                id
            }
        };
        sqlx::query(
            "INSERT INTO manual_games(program,title,created_at) SELECT ?, title, ? FROM games WHERE id=? \
             ON CONFLICT(program) DO NOTHING",
        )
        .bind(&key)
        .bind(now)
        .bind(game_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        // Where the entry is now; the place it was is no longer looked at.
        let location = normal(&folder);
        sqlx::query("DELETE FROM installations WHERE game_source_id=? AND location_key!=?")
            .bind(&source)
            .bind(&location)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query(
            "INSERT INTO installations(id,game_source_id,location_key,state,install_path,discovered_at,updated_at) \
             VALUES(?,?,?,'installed',?,?,?) \
             ON CONFLICT(game_source_id,location_key) DO UPDATE SET state='installed', \
             install_path=excluded.install_path, updated_at=MAX(updated_at, excluded.updated_at)",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(&source)
        .bind(&location)
        .bind(&folder)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        self.bump(&mut tx).await.map_err(db)?;
        tx.commit().await.map_err(db)?;
        self.refresh().await
    }

    /// Undoes `remove`: puts the entries back and shows the game again. Only entries that
    /// belonged to this game are accepted, so this can never add a different program.
    pub async fn restore(&self, game_id: &str, entries: &[ManualEntry]) -> Result<(), String> {
        let gone = || "This game can no longer be put back. Add it again with + Add.".to_owned();
        if entries.len() > MAX_ENTRIES || self.unlinked_folders(game_id).await?.is_none() {
            return Err(gone());
        }
        let known = self.entry_keys(game_id).await?;
        let mut rows = Vec::new();
        for entry in entries {
            let title = entry.title.trim();
            let key = identity(Path::new(entry.program.trim()));
            if title.is_empty() || title.chars().count() > 512 || !known.contains(&key) {
                return Err(gone());
            }
            rows.push((key, title));
        }
        let db = |_| "The game could not be put back.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        for (key, title) in &rows {
            sqlx::query(
                "INSERT INTO manual_games(program,title,created_at) VALUES(?,?,?) \
                 ON CONFLICT(program) DO NOTHING",
            )
            .bind(key)
            .bind(title)
            .bind((self.clock)())
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        }
        self.hide(&mut tx, game_id, false).await.map_err(db)?;
        sqlx::query("DELETE FROM removed_games WHERE game_id=?")
            .bind(game_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        if rows.is_empty() {
            return Ok(());
        }
        self.refresh().await
    }

    /// Sets only the hidden flag; favorite and status stay as they are.
    async fn hide(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        game_id: &str,
        hidden: bool,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO collection_entries VALUES(?,0,NULL,?,?) \
             ON CONFLICT(game_id) DO UPDATE SET hidden=excluded.hidden,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(hidden)
        .bind((self.clock)())
        .execute(&mut **tx)
        .await?;
        self.bump(tx).await
    }

    /// The game's folders, if no store manages it (games added by you, game folders).
    async fn unlinked_folders(&self, game_id: &str) -> Result<Option<Vec<String>>, String> {
        let rows: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT si.source_type_id, i.install_path FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             LEFT JOIN installations i ON i.game_source_id=gs.id \
             WHERE gs.game_id=?",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The game could not be read.".to_owned())?;
        if rows.is_empty()
            || rows
                .iter()
                .any(|(kind, _)| !UNLINKED.contains(&kind.as_str()))
        {
            return Ok(None);
        }
        Ok(Some(
            rows.into_iter()
                .filter_map(|(_, path)| path)
                .map(|path| normal(&path))
                .filter(|folder| specific(folder))
                .collect(),
        ))
    }

    async fn find(&self, game_id: &str) -> Result<Option<(String, UninstallCommand)>, String> {
        let Some(folders) = self.unlinked_folders(game_id).await? else {
            return Ok(None);
        };
        if folders.is_empty() {
            return Ok(None);
        }
        let mut best: Option<(u8, String, UninstallCommand)> = None;
        for registry in self.registries.iter() {
            for key in UNINSTALL_KEYS {
                let Ok(entries) = registry.children(key, &UNINSTALL_FIELDS) else {
                    continue;
                };
                for entry in entries {
                    let value = |name: &str| entry.values.get(name).cloned().unwrap_or_default();
                    let Some(mut command) =
                        parse_uninstall(&value("UninstallString"), &self.system_root)
                    else {
                        continue;
                    };
                    command.folder = working_folder(&value("InstallLocation"), &command.program);
                    let location = normal(&value("InstallLocation"));
                    let program = normal(&command.program.to_string_lossy());
                    let icon = normal(value("DisplayIcon").split(',').next().unwrap_or(""));
                    // Strongest evidence first: the registered install folder is the game's.
                    let rank = folders.iter().find_map(|folder| {
                        if specific(&location)
                            && (inside(folder, &location) || inside(&location, folder))
                        {
                            Some(3)
                        } else if inside(&program, folder) {
                            Some(2)
                        } else if !icon.is_empty() && inside(&icon, folder) {
                            Some(1)
                        } else {
                            None
                        }
                    });
                    let Some(rank) = rank else { continue };
                    if best.as_ref().is_none_or(|(old, _, _)| rank > *old) {
                        let name = value("DisplayName");
                        best = Some((
                            rank,
                            if name.trim().is_empty() {
                                entry.key.clone()
                            } else {
                                name
                            },
                            command,
                        ));
                    }
                }
            }
        }
        Ok(best.map(|(_, name, command)| (name, command)))
    }

    /// The Windows-registered uninstaller for a game no store manages, if it has one.
    pub async fn uninstaller(&self, game_id: &str) -> Result<Option<Uninstaller>, String> {
        Ok(self
            .find(game_id)
            .await?
            .map(|(display_name, _)| Uninstaller { display_name }))
    }

    /// When a game no store manages was added, and its program folder. None for store games.
    pub async fn added_facts(&self, game_id: &str) -> Result<Option<AddedFacts>, String> {
        if self.unlinked_folders(game_id).await?.is_none() {
            return Ok(None);
        }
        let unreadable = |_| "The game could not be read.".to_owned();
        let added_at: Option<i64> = sqlx::query_scalar("SELECT created_at FROM games WHERE id=?")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(unreadable)?;
        // Paths are stored lower-cased for matching; show the folder as Windows spells it.
        let folder: Option<String> = sqlx::query_scalar(
            "SELECT i.install_path FROM game_sources gs \
             JOIN installations i ON i.game_source_id=gs.id \
             WHERE gs.game_id=? AND i.install_path IS NOT NULL \
             ORDER BY i.install_path LIMIT 1",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(unreadable)?;
        Ok(added_at.map(|added_at| AddedFacts {
            added_at,
            folder: folder.map(|folder| spelled(&folder)),
        }))
    }

    /// What "Uninstall…" would start for a game: program, arguments and working folder.
    pub async fn uninstall_command(
        &self,
        game_id: &str,
    ) -> Result<Option<UninstallCommand>, String> {
        Ok(self.find(game_id).await?.map(|(_, command)| command))
    }

    /// Starts the game's registered uninstaller (found again here; nothing from the page runs).
    pub async fn run_uninstaller(&self, game_id: &str) -> Result<(), String> {
        let command = self
            .uninstall_command(game_id)
            .await?
            .ok_or("This game has no uninstaller registered with Windows.")?;
        start(&command)
    }
}
