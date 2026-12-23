use std::sync::Arc;

use async_trait::async_trait;
use tokio::sync::mpsc;

use crate::{
    domain::{
        Availability, InstallationObservation, InstallationState, OwnershipState, ScanCompletion,
        ScanContext, ScanObservation, ScanSummary, SourceError, SourceGameRef, SourceInstanceId,
        SourceTypeId,
    },
    plugins::{
        ConfigurationFieldDescriptor, ConfigurationFieldKind, InstalledCopy, LibrarySource,
        Presence, ScanSink, SourceCapabilities, SourceDescriptor,
    },
};

use super::{
    catalog::SteamCatalog, local::LocalPlay, LocalInstallState, LocalSteamGame, LocalSteamScanner,
    SteamOwnedGamesClient, SteamOwnershipProvider,
};

const SOURCE_TYPE_ID: &str = "steam";
const SOURCE_INSTANCE_ID: &str = "steam-default";
const LOCAL_CHANNEL_CAPACITY: usize = 100;

pub struct SteamSourceCredentials {
    steam_id: String,
    api_key: String,
}

impl SteamSourceCredentials {
    pub fn new(steam_id: impl Into<String>, api_key: impl Into<String>) -> Self {
        Self {
            steam_id: steam_id.into(),
            api_key: api_key.into(),
        }
    }

    pub fn steam_id(&self) -> &str {
        &self.steam_id
    }

    pub fn api_key(&self) -> &str {
        &self.api_key
    }
}

pub trait SteamCredentialProvider: Send + Sync {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError>;
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SteamCredentialProviderError;

pub struct SteamSource {
    instance_id: SourceInstanceId,
    descriptor: SourceDescriptor,
    local: LocalSteamScanner,
    credentials: Arc<dyn SteamCredentialProvider>,
    ownership: Arc<dyn SteamOwnershipProvider>,
    /// What Steam's store already said about the apps a person played; None lists installed games only.
    catalog: Option<Arc<dyn SteamCatalog>>,
}

impl SteamSource {
    pub fn new(credentials: Arc<dyn SteamCredentialProvider>) -> Self {
        Self::with_dependencies(
            LocalSteamScanner::default(),
            credentials,
            Arc::new(SteamOwnedGamesClient::default()),
        )
    }

    pub fn with_dependencies(
        local: LocalSteamScanner,
        credentials: Arc<dyn SteamCredentialProvider>,
        ownership: Arc<dyn SteamOwnershipProvider>,
    ) -> Self {
        Self {
            instance_id: SourceInstanceId::new(SOURCE_INSTANCE_ID),
            descriptor: SourceDescriptor {
                source_type_id: SourceTypeId::new(SOURCE_TYPE_ID),
                display_name: "Steam".to_owned(),
                capabilities: SourceCapabilities {
                    library_scan: true,
                    launch_target: true,
                },
                required_configuration: vec![
                    ConfigurationFieldDescriptor {
                        key: "steam_id".to_owned(),
                        label: "SteamID".to_owned(),
                        kind: ConfigurationFieldKind::Text,
                        required: false,
                    },
                    ConfigurationFieldDescriptor {
                        key: "api_key".to_owned(),
                        label: "Steam Web API key".to_owned(),
                        kind: ConfigurationFieldKind::Secret,
                        required: false,
                    },
                ],
            },
            local,
            credentials,
            ownership,
            catalog: None,
        }
    }

    /// Lists the games played on this account but not installed, as "Not installed": the ones the
    /// catalog already knows to be games, with the name the store gave them. The scan only reads what
    /// the catalog holds; it never waits for the network.
    pub fn with_catalog(mut self, catalog: Arc<dyn SteamCatalog>) -> Self {
        self.catalog = Some(catalog);
        self
    }
}

#[async_trait]
impl LibrarySource for SteamSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.instance_id
    }

    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }

    fn launch_target(
        &self,
        game: &crate::domain::SourceGameRef,
    ) -> Result<crate::domain::LaunchTarget, SourceError> {
        let id = crate::sources::local_support::launch_id(game, self.instance_id(), true)?;
        if id.parse::<u32>().is_err() {
            return Err(SourceError::Unavailable {
                reason: "Invalid Steam app ID.".into(),
            });
        }
        Ok(crate::domain::LaunchTarget::Uri(format!(
            "steam://rungameid/{id}"
        )))
    }

    fn store_handoff(
        &self,
        game: &crate::domain::SourceGameRef,
        action: crate::plugins::StoreHandoff,
    ) -> Result<crate::domain::LaunchTarget, SourceError> {
        let id = crate::sources::local_support::launch_id(game, self.instance_id(), true)?;
        let verb = match action {
            crate::plugins::StoreHandoff::Install => "install",
            crate::plugins::StoreHandoff::Uninstall => "uninstall",
        };
        Ok(crate::domain::LaunchTarget::Uri(format!(
            "steam://{verb}/{id}"
        )))
    }
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let count = copies.len();
        let scanner = self.local.clone();
        tokio::task::spawn_blocking(move || scanner.presence(&copies))
            .await
            .unwrap_or_else(|_| vec![Presence::Unknown; count])
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        let local_available = self
            .local
            .resolve_root()
            .is_ok_and(|root| root.join("steamapps").is_dir());
        match (local_available, self.credentials.load()) {
            (true, Ok(Some(_))) => Ok(Availability::Available),
            (true, Ok(None)) => Ok(Availability::Degraded {
                reason:
                    "Local Steam libraries are available; ownership credentials are not configured."
                        .to_owned(),
            }),
            (true, Err(_)) => Ok(Availability::Degraded {
                reason:
                    "Local Steam libraries are available; Credential Manager could not be read."
                        .to_owned(),
            }),
            (false, Ok(Some(_))) => Ok(Availability::Degraded {
                reason: "Steam ownership is available; local Steam libraries are unavailable."
                    .to_owned(),
            }),
            (false, Ok(None)) => Ok(Availability::RequiresConfiguration {
                missing_fields: vec!["steam_id".to_owned(), "api_key".to_owned()],
            }),
            (false, Err(_)) => Ok(Availability::Unavailable {
                reason: "Neither local Steam libraries nor Credential Manager are available."
                    .to_owned(),
            }),
        }
    }

    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let mut observations = 0_u64;
        let mut batches = 0_u64;
        let mut incomplete = false;
        let mut pending = Vec::with_capacity(context.max_batch_size().get());

        // Steam's own record of play (minutes and last play), kept as the store's figure, never as sessions.
        let plays = {
            let scanner = self.local.clone();
            tokio::task::spawn_blocking(move || scanner.local_play())
                .await
                .unwrap_or_default()
        };
        let scanner = self.local.clone();
        let (sender, mut receiver) = mpsc::channel(LOCAL_CHANNEL_CAPACITY);
        let local_worker = tokio::task::spawn_blocking(move || {
            scanner.scan(&mut |game| sender.blocking_send(game).is_ok())
        });
        let mut installed = std::collections::HashSet::new();
        while let Some(game) = receiver.recv().await {
            let play = plays.get(&game.app_id).copied();
            installed.insert(game.app_id);
            pending.push(local_observation(self.instance_id(), game, play));
            if pending.len() == context.max_batch_size().get() {
                send_pending(context, sink, &mut pending, &mut observations, &mut batches).await?;
            }
        }
        match local_worker.await {
            Ok(Ok(scan)) => incomplete |= !scan.complete,
            Ok(Err(_)) | Err(_) => incomplete = true,
        }
        send_pending(context, sink, &mut pending, &mut observations, &mut batches).await?;

        // Games played on this account and not installed: Steam's own files hold their play, the store's
        // answer (already kept) says which are games and what they are called. Never removed by a scan.
        if let Some(catalog) = &self.catalog {
            let mut candidates: Vec<u32> = plays
                .iter()
                .filter(|(app, play)| play.minutes > 0 && !installed.contains(*app))
                .map(|(app, _)| *app)
                .collect();
            candidates.sort_unstable();
            if !candidates.is_empty() {
                let games = catalog.games(&candidates).await;
                for app in candidates {
                    let Some(name) = games.get(&app) else {
                        continue;
                    };
                    pending.push(played_observation(
                        self.instance_id(),
                        app,
                        name.clone(),
                        plays.get(&app).copied(),
                    ));
                    if pending.len() == context.max_batch_size().get() {
                        send_pending(context, sink, &mut pending, &mut observations, &mut batches)
                            .await?;
                    }
                }
                send_pending(context, sink, &mut pending, &mut observations, &mut batches).await?;
            }
        }

        match self.credentials.load() {
            Ok(Some(credentials)) => match self
                .ownership
                .fetch(
                    self.instance_id(),
                    credentials.steam_id(),
                    credentials.api_key(),
                )
                .await
            {
                Ok(remote) => {
                    for observation in remote {
                        pending.push(observation);
                        if pending.len() == context.max_batch_size().get() {
                            send_pending(
                                context,
                                sink,
                                &mut pending,
                                &mut observations,
                                &mut batches,
                            )
                            .await?;
                        }
                    }
                }
                Err(_) => incomplete = true,
            },
            Ok(None) => {}
            Err(_) => incomplete = true,
        }
        send_pending(context, sink, &mut pending, &mut observations, &mut batches).await?;

        Ok(ScanSummary {
            observations,
            batches,
            completion: if incomplete {
                ScanCompletion::Partial {
                    reason: "One or more Steam discovery scopes were unavailable.".to_owned(),
                }
            } else {
                ScanCompletion::Complete
            },
        })
    }
}

async fn send_pending(
    context: &ScanContext,
    sink: &mut dyn ScanSink,
    pending: &mut Vec<ScanObservation>,
    observations: &mut u64,
    batches: &mut u64,
) -> Result<(), SourceError> {
    if pending.is_empty() {
        return Ok(());
    }
    let count = pending.len() as u64;
    let batch = context.batch(std::mem::take(pending))?;
    sink.send(batch).await?;
    *observations += count;
    *batches += 1;
    Ok(())
}

fn local_observation(
    source_instance_id: &SourceInstanceId,
    game: LocalSteamGame,
    play: Option<LocalPlay>,
) -> ScanObservation {
    ScanObservation {
        reported_playtime_ms: play
            .and_then(|p| i64::try_from(p.minutes).ok())
            .and_then(|minutes| minutes.checked_mul(60_000)),
        reported_last_played_at: play
            .and_then(|p| p.last_played)
            .and_then(|secs| i64::try_from(secs).ok())
            .and_then(|secs| secs.checked_mul(1000)),
        identifiers: vec![crate::domain::ExternalIdentifier {
            namespace: "steam:appid".into(),
            value: game.app_id.to_string(),
        }],
        game: SourceGameRef {
            source_instance_id: source_instance_id.clone(),
            source_game_id: game.app_id.to_string(),
        },
        title: Some(game.title),
        ownership: OwnershipState::Unknown,
        installations: vec![InstallationObservation {
            location_key: game.library_root.to_string_lossy().into_owned(),
            state: match game.state {
                LocalInstallState::Installed => InstallationState::Installed,
                LocalInstallState::Partial | LocalInstallState::Unknown => {
                    InstallationState::Unknown
                }
            },
            install_path: Some(game.install_path),
        }],
    }
}

/// A game played on this account but not installed: no installation, and ownership is not claimed (a
/// free weekend or a shared library also leaves play in Steam's files). It is the same game as the
/// installed one will be, so installing it later joins it instead of adding another.
fn played_observation(
    source_instance_id: &SourceInstanceId,
    app_id: u32,
    title: String,
    play: Option<LocalPlay>,
) -> ScanObservation {
    ScanObservation {
        reported_playtime_ms: play
            .and_then(|p| i64::try_from(p.minutes).ok())
            .and_then(|minutes| minutes.checked_mul(60_000)),
        reported_last_played_at: play
            .and_then(|p| p.last_played)
            .and_then(|secs| i64::try_from(secs).ok())
            .and_then(|secs| secs.checked_mul(1000)),
        identifiers: vec![crate::domain::ExternalIdentifier {
            namespace: "steam:appid".into(),
            value: app_id.to_string(),
        }],
        game: SourceGameRef {
            source_instance_id: source_instance_id.clone(),
            source_game_id: app_id.to_string(),
        },
        title: Some(title),
        ownership: OwnershipState::Unknown,
        installations: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use crate::domain::SourceGameRef;

    use super::*;

    struct MissingCredentials;

    impl SteamCredentialProvider for MissingCredentials {
        fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
            Ok(None)
        }
    }

    #[test]
    fn descriptor_and_launch_behavior_follow_the_plugin_contract() {
        let source = SteamSource::new(Arc::new(MissingCredentials));
        assert_eq!(source.instance_id().as_str(), SOURCE_INSTANCE_ID);
        assert_eq!(source.source_type_id().as_str(), SOURCE_TYPE_ID);
        assert!(source.descriptor().capabilities.library_scan);
        assert!(source.descriptor().capabilities.launch_target);
        assert!(matches!(
            source.launch_target(&SourceGameRef {
                source_instance_id: source.instance_id().clone(),
                source_game_id: "440".into(),
            }),
            Ok(crate::domain::LaunchTarget::Uri(_))
        ));
    }

    #[test]
    fn install_and_uninstall_hand_off_to_the_steam_client() {
        use crate::{domain::LaunchTarget, plugins::StoreHandoff};
        let source = SteamSource::new(Arc::new(MissingCredentials));
        let game = SourceGameRef {
            source_instance_id: source.instance_id().clone(),
            source_game_id: "440".into(),
        };
        assert_eq!(
            source.store_handoff(&game, StoreHandoff::Install).unwrap(),
            LaunchTarget::Uri("steam://install/440".into())
        );
        assert_eq!(
            source
                .store_handoff(&game, StoreHandoff::Uninstall)
                .unwrap(),
            LaunchTarget::Uri("steam://uninstall/440".into())
        );
        // Only plain app ids reach the URI.
        let unsafe_id = SourceGameRef {
            source_game_id: "440/../x".into(),
            ..game
        };
        assert!(source
            .store_handoff(&unsafe_id, StoreHandoff::Install)
            .is_err());
    }
}
