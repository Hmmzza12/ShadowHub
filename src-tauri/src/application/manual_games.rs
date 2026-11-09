//! Games added by the user, and what can be done with games no store manages: add one by hand
//! (name, program, optional cover), forget it, and find or run the uninstaller it registered with
//! Windows. Store games are never handled here; their stores install and uninstall them.
use crate::{
    application::ScanCoordinator,
    domain::SourceInstanceId,
    infrastructure::{artwork::ArtworkCache, launch::reparse},
    sources::{
        local_support::RegistryReader,
        manual::{identity, valid_program, INSTANCE},
    },
};
use serde::Serialize;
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
const MAX_COVER: u64 = 16 * 1024 * 1024;
/// Source types whose games no store manages ("unlinked").
const UNLINKED: [&str; 2] = ["manual", "folder"];

/// A Windows-registered uninstaller for a game, as shown before asking.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uninstaller {
    pub display_name: String,
}

/// What can run: a program and its arguments.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UninstallCommand {
    pub program: PathBuf,
    pub arguments: Vec<String>,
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

/// Reads an UninstallString. Only two shapes are ever run: an existing .exe at an absolute path
/// (with its arguments), or Windows Installer removing one product by its {GUID}.
pub fn parse_uninstall(command: &str, system_root: &Path) -> Option<UninstallCommand> {
    let command = command.trim();
    let (program, rest) = if let Some(stripped) = command.strip_prefix('"') {
        let end = stripped.find('"')?;
        (stripped[..end].to_owned(), stripped[end + 1..].to_owned())
    } else {
        let lower = command.to_lowercase();
        let end = lower.find(".exe")? + 4;
        (command[..end].to_owned(), command[end..].to_owned())
    };
    let name = Path::new(&program)
        .file_name()?
        .to_string_lossy()
        .to_lowercase();
    if name == "msiexec.exe" {
        let start = rest.find('{')?;
        let end = start + rest[start..].find('}')?;
        let guid = &rest[start..=end];
        let valid = guid.len() == 38
            && guid[1..37]
                .chars()
                .all(|c| c.is_ascii_hexdigit() || c == '-');
        if !valid {
            return None;
        }
        return Some(UninstallCommand {
            program: system_root.join("System32").join("msiexec.exe"),
            arguments: vec!["/x".into(), guid.to_owned()],
        });
    }
    let path = PathBuf::from(&program);
    let exe = path.is_absolute()
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        && std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file())
        && !path.ancestors().any(reparse);
    exe.then(|| UninstallCommand {
        program: path,
        arguments: split_arguments(&rest),
    })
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
        if let Some(cover) = cover {
            // Checked before anything is saved, so a bad image adds nothing.
            self.read_cover(Path::new(cover))?;
        }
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
        self.scan().await?;
        let game_id: String = sqlx::query_scalar(
            "SELECT game_id FROM game_sources WHERE source_instance_id=? AND external_id=?",
        )
        .bind(INSTANCE)
        .bind(&key)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The game could not be found after adding it.".to_owned())?
        .ok_or("The game could not be found after adding it.")?;
        if let Some(cover) = cover {
            self.set_cover(&game_id, Path::new(cover)).await?;
        }
        Ok(game_id)
    }

    async fn scan(&self) -> Result<(), String> {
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

    fn read_cover(&self, path: &Path) -> Result<Vec<u8>, String> {
        let bad = || "Choose a PNG, JPEG or WebP image up to 16 MB.".to_owned();
        let meta = std::fs::symlink_metadata(path).map_err(|_| bad())?;
        if !path.is_absolute()
            || !meta.is_file()
            || meta.len() == 0
            || meta.len() > MAX_COVER
            || path.ancestors().any(reparse)
        {
            return Err(bad());
        }
        let bytes = std::fs::read(path).map_err(|_| bad())?;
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
            .ok_or_else(bad)?;
        Ok(bytes)
    }

    /// Copies the picked image into the artwork store and makes it this game's cover, as the
    /// user's own choice (never replaced by automatic art).
    pub async fn set_cover(&self, game_id: &str, path: &Path) -> Result<(), String> {
        let bytes = self.read_cover(path)?;
        let relative = self.cache.store_bytes(&bytes)?;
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

    /// Forgets the games-added-by-you entries behind a game (so a refresh doesn't bring it back).
    pub async fn forget(&self, game_id: &str) -> Result<(), String> {
        sqlx::query(
            "DELETE FROM manual_games WHERE program IN \
             (SELECT external_id FROM game_sources WHERE game_id=? AND source_instance_id=?)",
        )
        .bind(game_id)
        .bind(INSTANCE)
        .execute(&self.pool)
        .await
        .map(|_| ())
        .map_err(|_| "The game could not be removed.".to_owned())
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
                    let Some(command) =
                        parse_uninstall(&value("UninstallString"), &self.system_root)
                    else {
                        continue;
                    };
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

    /// Starts the game's registered uninstaller (found again here; nothing from the page runs).
    pub async fn run_uninstaller(&self, game_id: &str) -> Result<(), String> {
        let (_, command) = self
            .find(game_id)
            .await?
            .ok_or("This game has no uninstaller registered with Windows.")?;
        std::process::Command::new(&command.program)
            .args(&command.arguments)
            .spawn()
            .map(|_| ())
            .map_err(|_| "The uninstaller could not be started.".to_owned())
    }
}
