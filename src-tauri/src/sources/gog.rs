//! Galaxy's local installed-product view, with offline-installer registry fallback.
//! Format evidence and intentionally unsupported layouts: docs/source-formats.md.
use super::local_support::{
    descriptor, failure, installed, listed_presences, stream_local, ListedInstall, RegistryReader,
};
use crate::{
    domain::*,
    plugins::{InstalledCopy, LibrarySource, Presence, ScanSink, SourceDescriptor},
};
use async_trait::async_trait;
use sqlx::{sqlite::SqliteConnectOptions, Connection, Row, SqliteConnection};
use std::{collections::BTreeSet, path::PathBuf, sync::Arc, time::Duration};

const REGISTRY: &str = r"SOFTWARE\WOW6432Node\GOG.com\Games";
const SELECT: &str = "SELECT DISTINCT CAST(p.productId AS TEXT) AS id, p.title, i.installationPath AS path FROM [Product Details View] p JOIN InstalledBaseProducts i ON i.productId = p.productId ORDER BY id, path, p.title LIMIT 128 OFFSET ?";

pub struct GogSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    database: PathBuf,
    registry: Arc<dyn RegistryReader>,
}

impl GogSource {
    pub fn native() -> Self {
        Self::new(
            std::env::var_os("ProgramData")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
                .join("GOG.com/Galaxy/storage/galaxy-2.0.db"),
            Arc::new(super::local_support::NativeRegistry),
        )
    }
    pub fn new(database: PathBuf, registry: Arc<dyn RegistryReader>) -> Self {
        Self {
            id: "gog-local".into(),
            descriptor: {
                let mut value = descriptor("gog", "GOG Galaxy");
                value.capabilities.launch_target = true;
                value
            },
            database,
            registry,
        }
    }

    async fn connection(&self) -> Result<SqliteConnection, SourceError> {
        let options = SqliteConnectOptions::new()
            .filename(&self.database)
            .read_only(true)
            .create_if_missing(false)
            .busy_timeout(Duration::from_secs(2));
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .map_err(|_| {
                failure("GOG Galaxy database cannot be read; it may be busy or malformed.")
            })?;
        // SQLite resolves both tables and all required columns without returning rows.
        sqlx::query("SELECT p.productId, p.title, i.productId, i.installationPath FROM [Product Details View] p JOIN InstalledBaseProducts i ON i.productId=p.productId LIMIT 0")
            .execute(&mut connection).await.map_err(|_| failure("Unsupported GOG Galaxy schema: required installed-product tables or columns are missing."))?;
        Ok(connection)
    }

    /// What Galaxy lists as installed; none when its database is there and cannot be read.
    async fn galaxy(&self) -> Option<Vec<ListedInstall>> {
        if !self.database.try_exists().ok()? {
            return Some(Vec::new());
        }
        let mut connection = self.connection().await.ok()?;
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT CAST(productId AS TEXT), installationPath FROM InstalledBaseProducts \
             WHERE installationPath IS NOT NULL LIMIT 100000",
        )
        .fetch_all(&mut connection)
        .await
        .ok()?;
        Some(
            rows.into_iter()
                .map(|(id, folder)| ListedInstall {
                    id,
                    folder: folder.into(),
                    ready: true,
                })
                .collect(),
        )
    }
}

#[async_trait]
impl LibrarySource for GogSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.id
    }
    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }
    fn launch_notice(&self) -> &str {
        "Opens this game's Galaxy view. Press Play there within 120 seconds; tracking starts only after the game process is verified."
    }
    fn launch_target(
        &self,
        game: &crate::domain::SourceGameRef,
    ) -> Result<crate::domain::LaunchTarget, SourceError> {
        let id = super::local_support::launch_id(game, self.instance_id(), true)?;
        Ok(crate::domain::LaunchTarget::Uri(format!(
            "goggalaxy://openGameView/{id}"
        )))
    }

    /// GOG Galaxy installs and uninstalls from the game's own page.
    fn store_handoff(
        &self,
        game: &crate::domain::SourceGameRef,
        _action: crate::plugins::StoreHandoff,
    ) -> Result<crate::domain::LaunchTarget, SourceError> {
        let id = super::local_support::launch_id(game, self.instance_id(), true)?;
        Ok(crate::domain::LaunchTarget::Uri(format!(
            "goggalaxy://openGameView/{id}"
        )))
    }
    /// Galaxy's list and Windows' own entries for GOG's offline installers together: a game is gone when
    /// neither has it.
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let galaxy = self.galaxy().await;
        let registry = self.registry.clone();
        listed_presences(copies, move || {
            let entries = registry.children(REGISTRY, &["path"]);
            let complete = galaxy.is_some() && entries.is_ok();
            let mut known = galaxy.unwrap_or_default();
            known.extend(
                entries
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|mut entry| {
                        Some(ListedInstall {
                            folder: entry.values.remove("path")?.into(),
                            id: entry.key,
                            ready: true,
                        })
                    }),
            );
            (known, complete)
        })
        .await
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        if self
            .database
            .try_exists()
            .map_err(|_| failure("GOG database location cannot be inspected."))?
        {
            self.connection().await?;
            return Ok(Availability::Available);
        }
        let registry = self.registry.clone();
        let entries =
            tokio::task::spawn_blocking(move || registry.children(REGISTRY, &["gameName", "path"]))
                .await
                .map_err(|_| failure("GOG registry worker failed."))??;
        Ok(if entries.is_empty() {
            Availability::Unavailable {
                reason: "No Galaxy database or installed GOG registry entries found.".into(),
            }
        } else {
            Availability::Degraded {
                reason: "Galaxy database absent; installed-game registry discovery only.".into(),
            }
        })
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        if !self
            .database
            .try_exists()
            .map_err(|_| failure("GOG database location cannot be inspected."))?
        {
            let registry = self.registry.clone();
            let id = self.id.clone();
            return stream_local(context, sink, move |emit| {
                let entries = registry.children(REGISTRY, &["gameName", "path"])?;
                let mut issues = 0;
                for entry in entries {
                    let (Some(title), Some(path)) =
                        (entry.values.get("gameName"), entry.values.get("path"))
                    else {
                        issues += 1;
                        continue;
                    };
                    if !entry.key.bytes().all(|c| c.is_ascii_digit()) {
                        issues += 1;
                        continue;
                    }
                    match installed(&id, entry.key, title.clone(), path.into()) {
                        Ok(game) => {
                            if !emit(game) {
                                break;
                            }
                        }
                        Err(_) => issues += 1,
                    }
                }
                Ok(issues)
            })
            .await;
        }
        let mut connection = self.connection().await?;
        // One read transaction keeps pagination consistent while Galaxy is running.
        let mut tx = connection
            .begin()
            .await
            .map_err(|_| failure("GOG read transaction failed."))?;
        let mut offset = 0i64;
        let mut pending = Vec::new();
        let mut observations = 0;
        let mut batches = 0;
        let mut issues = 0;
        let mut seen = BTreeSet::new();
        loop {
            let rows = sqlx::query(SELECT)
                .bind(offset)
                .fetch_all(&mut *tx)
                .await
                .map_err(|_| failure("GOG installed-product query failed."))?;
            if rows.is_empty() {
                break;
            }
            offset += rows.len() as i64;
            for row in rows {
                let fields = (
                    row.try_get::<String, _>("id"),
                    row.try_get::<String, _>("title"),
                    row.try_get::<String, _>("path"),
                );
                let (Ok(id), Ok(title), Ok(path)) = fields else {
                    issues += 1;
                    continue;
                };
                if id.is_empty() || !id.bytes().all(|c| c.is_ascii_digit()) {
                    issues += 1;
                    continue;
                }
                let game = match installed(&self.id, id.clone(), title, path.into()) {
                    Ok(game) => game,
                    Err(_) => {
                        issues += 1;
                        continue;
                    }
                };
                if !seen.insert((id, game.installations[0].location_key.clone())) {
                    continue;
                }
                pending.push(game);
                if pending.len() == context.max_batch_size().get() {
                    observations += pending.len() as u64;
                    sink.send(context.batch(std::mem::take(&mut pending))?)
                        .await?;
                    batches += 1;
                }
            }
        }
        if !pending.is_empty() {
            observations += pending.len() as u64;
            sink.send(context.batch(pending)?).await?;
            batches += 1;
        }
        tx.rollback()
            .await
            .map_err(|_| failure("GOG read transaction could not close."))?;
        Ok(ScanSummary {
            observations,
            batches,
            completion: if issues == 0 {
                ScanCompletion::Complete
            } else {
                ScanCompletion::Partial {
                    reason: format!("{issues} GOG entries could not be verified."),
                }
            },
        })
    }
}
