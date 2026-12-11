//! The programs a folder game could start, as the folder scan ranked them, and the one the person picked
//! (D80). The scan stores them (`sources::folder`); Play starts the picked program when there is one,
//! else the best-ranked. The picker that uses this comes with the next round of the game page.

use serde::Serialize;
use sqlx::SqlitePool;
use std::path::{Path, PathBuf};

/// One program of a game's folder, for the picker.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutableChoice {
    /// The game's folder association this program belongs to.
    pub association_id: String,
    pub path: String,
    /// 1 is the best guess.
    pub rank: i64,
    pub size_bytes: i64,
    pub has_icon: bool,
    /// The program the person picked.
    pub chosen: bool,
    /// What Play starts when nothing is picked: the best-ranked.
    pub recommended: bool,
}

/// A program of a game's folder that is never offered as the game, and why.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedProgram {
    pub path: String,
    pub reason: String,
}

#[derive(Clone)]
pub struct ExecutableService {
    pool: SqlitePool,
}

impl ExecutableService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Every stored program of the game's folder, best first. Empty for a game with no folder scan.
    pub async fn list(&self, game_id: &str) -> Result<Vec<ExecutableChoice>, String> {
        let rows: Vec<(String, String, i64, i64, i64, i64)> = sqlx::query_as(
            "SELECT gs.id, fe.path, fe.rank, fe.size_bytes, fe.has_icon, fe.chosen \
             FROM game_sources gs \
             JOIN folder_executables fe \
               ON fe.source_instance_id=gs.source_instance_id AND fe.source_game_id=gs.external_id \
             WHERE gs.game_id=? ORDER BY gs.id, fe.rank",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The programs of this game could not be read.".to_owned())?;
        Ok(rows
            .into_iter()
            .map(
                |(association_id, path, rank, size_bytes, has_icon, chosen)| ExecutableChoice {
                    association_id,
                    path,
                    rank,
                    size_bytes,
                    has_icon: has_icon != 0,
                    chosen: chosen != 0,
                    recommended: rank == 1,
                },
            )
            .collect())
    }

    /// The programs of the game's folder that are left out (crash handlers, uninstallers, anti-cheat, …) and why.
    pub async fn skipped(&self, game_id: &str) -> Result<Vec<SkippedProgram>, String> {
        let roots: Vec<String> = sqlx::query_scalar(
            "SELECT gs.external_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id \
             WHERE gs.game_id=? AND si.source_type_id='folder'",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The programs of this game could not be read.".to_owned())?;
        tokio::task::spawn_blocking(move || {
            roots
                .iter()
                .flat_map(|root| crate::sources::folder::skipped(Path::new(root)))
                .map(|(path, reason)| SkippedProgram {
                    path: path.to_string_lossy().into_owned(),
                    reason: reason.to_owned(),
                })
                .collect()
        })
        .await
        .map_err(|_| "The programs of this game could not be read.".to_owned())
    }

    /// Remembers the person's pick for a game's folder, or (`None`) goes back to the best guess. Only
    /// one of the stored programs can be picked.
    pub async fn choose(&self, association_id: &str, path: Option<&str>) -> Result<(), String> {
        let db = |_| "The choice could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        let identity: Option<(String, String)> =
            sqlx::query_as("SELECT source_instance_id, external_id FROM game_sources WHERE id=?")
                .bind(association_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db)?;
        let Some((instance, game)) = identity else {
            return Err("That game is not in the library.".into());
        };
        sqlx::query(
            "UPDATE folder_executables SET chosen=0 WHERE source_instance_id=? AND source_game_id=?",
        )
        .bind(&instance)
        .bind(&game)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        if let Some(path) = path {
            let changed = sqlx::query(
                "UPDATE folder_executables SET chosen=1 \
                 WHERE source_instance_id=? AND source_game_id=? AND path=?",
            )
            .bind(&instance)
            .bind(&game)
            .bind(path)
            .execute(&mut *tx)
            .await
            .map_err(db)?
            .rows_affected();
            if changed == 0 {
                // Nothing is saved: the earlier pick stays.
                return Err("That program is not one of this game's.".into());
            }
        }
        tx.commit().await.map_err(db)
    }
}

/// `C:\Games\X` and `c:/games/x/` are the same place.
fn normal(path: &str) -> String {
    path.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// Whether `program` lies inside `root`.
fn inside(program: &str, root: &str) -> bool {
    let (program, root) = (normal(program), normal(root));
    !root.is_empty() && program.starts_with(&format!("{root}\\"))
}

/// The program the person picked for a game's folder, when it is still a program of that folder: a file,
/// inside one of the game's installed folders. Anything else falls back to the source's own choice.
pub async fn chosen_program(
    pool: &SqlitePool,
    instance: &str,
    identity: &str,
    roots: &[PathBuf],
) -> Option<PathBuf> {
    let picked: Option<String> = sqlx::query_scalar(
        "SELECT path FROM folder_executables WHERE source_instance_id=? AND source_game_id=? AND chosen=1",
    )
    .bind(instance)
    .bind(identity)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let picked = picked?;
    let program = Path::new(&picked);
    let within = roots
        .iter()
        .any(|root| inside(&picked, &root.to_string_lossy()));
    (program.is_absolute() && program.is_file() && within).then(|| program.to_path_buf())
}
