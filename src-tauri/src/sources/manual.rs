//! Games added by the user ("Added by you"): a name and the program to start. The program path
//! (lowercase, backslashes) is the game's identity in this source, so launching needs no lookup.
use super::local_support::{descriptor, failure, file_state, installed, safe_absolute};
use crate::{
    domain::*,
    infrastructure::launch::reparse,
    plugins::{InstalledCopy, LibrarySource, Presence, ScanSink, SourceDescriptor},
};
use async_trait::async_trait;
use std::path::{Path, PathBuf};

pub const INSTANCE: &str = "manual-local";

/// The identity of a program path: lowercase, backslashes.
pub fn identity(program: &Path) -> String {
    program.to_string_lossy().replace('/', "\\").to_lowercase()
}

/// A program the user may add: an existing .exe file at an absolute path, with no links on the way.
pub fn valid_program(program: &Path) -> bool {
    safe_absolute(program)
        && program
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        && std::fs::symlink_metadata(program).is_ok_and(|meta| meta.is_file())
        && !program.ancestors().any(reparse)
}

pub struct ManualSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    pool: sqlx::SqlitePool,
}

impl ManualSource {
    pub fn new(pool: sqlx::SqlitePool) -> Self {
        let mut value = descriptor("manual", "Added by you");
        value.capabilities.launch_target = true;
        Self {
            id: INSTANCE.into(),
            descriptor: value,
            pool,
        }
    }
}

#[async_trait]
impl LibrarySource for ManualSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.id
    }
    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }
    fn launch_target(&self, game: &SourceGameRef) -> Result<LaunchTarget, SourceError> {
        if &game.source_instance_id != self.instance_id() {
            return Err(failure("Wrong source for a game added by you."));
        }
        let program = PathBuf::from(&game.source_game_id);
        if !valid_program(&program) {
            return Err(failure(
                "The program for this game was not found. Check that it is still installed.",
            ));
        }
        Ok(LaunchTarget::Executable {
            working_directory: program.parent().map(Path::to_path_buf),
            program,
            arguments: vec![],
        })
    }
    /// The program itself, not only its folder.
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let count = copies.len();
        tokio::task::spawn_blocking(move || {
            copies
                .iter()
                .map(|copy| file_state(Path::new(&copy.source_game_id)))
                .collect()
        })
        .await
        .unwrap_or_else(|_| vec![Presence::Unknown; count])
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        Ok(Availability::Available)
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT program, title FROM manual_games ORDER BY program")
                .fetch_all(&self.pool)
                .await
                .map_err(|_| failure("Games added by you could not be read."))?;
        let mut games = Vec::new();
        for (program, title) in rows {
            let path = PathBuf::from(&program);
            let folder = path.parent().map(Path::to_path_buf).unwrap_or(path.clone());
            if let Ok(game) = installed(&self.id, program, title, folder) {
                games.push(game);
            }
        }
        let observations = games.len() as u64;
        let mut batches = 0;
        let mut games = games.into_iter().peekable();
        while games.peek().is_some() {
            // The scanner refuses a batch over its own size (100 by default), which failed the
            // whole refresh once more than that many games were added by hand.
            let chunk: Vec<_> = games
                .by_ref()
                .take(context.max_batch_size().get())
                .collect();
            sink.send(context.batch(chunk)?).await?;
            batches += 1;
        }
        Ok(ScanSummary {
            observations,
            batches,
            completion: ScanCompletion::Complete,
        })
    }
}
