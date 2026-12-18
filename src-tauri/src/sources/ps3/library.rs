//! RPCS3's own game list as a library source: the disc copies in `config\games.yml` and the games
//! installed in `dev_hdd0\game`, read-only. Each reports its PS3 title id, so the same game found in a
//! PS3 ROM folder becomes one library entry.
use std::{
    path::PathBuf,
    sync::{Arc, RwLock},
};

use async_trait::async_trait;
use sqlx::SqlitePool;

use crate::{
    domain::{
        Availability, ExternalIdentifier, LaunchTarget, ScanContext, ScanSummary, SourceError,
        SourceGameRef, SourceInstanceId,
    },
    plugins::{LibrarySource, ScanSink, SourceDescriptor},
    sources::local_support::{descriptor, failure, installed, stream_local},
};

pub const SOURCE_INSTANCE_ID: &str = "rpcs3-local";
pub const SOURCE_TYPE_ID: &str = "rpcs3";

pub struct Rpcs3Source {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    pool: SqlitePool,
    /// RPCS3's folder as last read: launches use it without waiting for the database.
    folder: Arc<RwLock<Option<PathBuf>>>,
}

impl Rpcs3Source {
    /// Reads the saved folder only (no search at start-up; the first scan looks for RPCS3).
    pub async fn load(pool: SqlitePool) -> Self {
        let saved = super::settings::load(&pool)
            .await
            .ok()
            .filter(|settings| settings.found)
            .and_then(|settings| settings.folder)
            .map(PathBuf::from);
        Self {
            id: SourceInstanceId::new(SOURCE_INSTANCE_ID),
            descriptor: {
                let mut value = descriptor(SOURCE_TYPE_ID, "RPCS3");
                value.capabilities.launch_target = true;
                value
            },
            pool,
            folder: Arc::new(RwLock::new(saved)),
        }
    }

    fn current_folder(&self) -> Option<PathBuf> {
        self.folder.read().ok().and_then(|folder| folder.clone())
    }
}

#[async_trait]
impl LibrarySource for Rpcs3Source {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.id
    }

    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }

    fn launch_notice(&self) -> &str {
        "RPCS3 is started directly with the game; Running requires verification of that new process."
    }

    fn launch_target(&self, game: &SourceGameRef) -> Result<LaunchTarget, SourceError> {
        if game.source_instance_id != self.id {
            return Err(failure("Wrong source instance."));
        }
        if !super::valid_title_id(&game.source_game_id) {
            return Err(failure("That is not a PS3 game."));
        }
        let folder = self.current_folder().ok_or_else(|| {
            failure("RPCS3 wasn't found. Choose its folder in Settings › Connected accounts.")
        })?;
        let program = folder.join("rpcs3.exe");
        if !program.is_file() {
            return Err(failure("RPCS3 isn't in its folder any more."));
        }
        let game = super::rpcs3::games(&folder)
            .into_iter()
            .find(|found| found.title_id == game.source_game_id)
            .ok_or_else(|| failure("RPCS3 no longer lists this game."))?;
        Ok(LaunchTarget::Executable {
            program,
            arguments: vec!["--no-gui".into(), game.eboot.into_os_string()],
            working_directory: Some(folder),
        })
    }

    async fn availability(&self) -> Result<Availability, SourceError> {
        // Scans skip a source that needs setting up, so RPCS3 is looked for here (and remembered).
        let found = super::settings::folder(&self.pool, crate::extensions::service::now()).await;
        if let Ok(mut current) = self.folder.write() {
            current.clone_from(&found);
        }
        Ok(if found.is_some() {
            Availability::Available
        } else {
            Availability::RequiresConfiguration {
                missing_fields: vec!["rpcs3Folder".into()],
            }
        })
    }

    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let now = crate::extensions::service::now();
        let folder = super::settings::folder(&self.pool, now).await;
        if let Ok(mut current) = self.folder.write() {
            current.clone_from(&folder);
        }
        let instance = self.id.clone();
        stream_local(context, sink, move |emit| {
            let Some(folder) = folder else {
                return Ok(0);
            };
            for game in super::rpcs3::games(&folder) {
                let Ok(mut observation) =
                    installed(&instance, game.title_id.clone(), game.title, game.folder)
                else {
                    continue;
                };
                observation.identifiers = vec![ExternalIdentifier {
                    namespace: super::TITLE_ID_NAMESPACE.into(),
                    value: game.title_id,
                }];
                if !emit(observation) {
                    break;
                }
            }
            Ok(0)
        })
        .await
    }
}
