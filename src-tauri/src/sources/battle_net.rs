use super::local_support::{
    descriptor, failure, installed, read_text, stream_local, RegistryReader,
};
use crate::{
    domain::*,
    plugins::{LibrarySource, ScanSink, SourceDescriptor},
};
use async_trait::async_trait;
use serde::Deserialize;
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

const UNINSTALL: &str = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall";
#[derive(Deserialize)]
struct Config {
    #[serde(rename = "Games")]
    games: BTreeMap<String, Game>,
}
#[derive(Deserialize)]
struct Game {
    #[serde(rename = "ServerUid")]
    server_uid: String,
}

pub struct BattleNetSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    config: PathBuf,
    product_db: PathBuf,
    registry: Arc<dyn RegistryReader>,
}
impl BattleNetSource {
    pub fn native() -> Self {
        let data = std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
        // An absent roaming directory is an unavailable config, never the working directory.
        let roaming = directories::BaseDirs::new()
            .map(|d| d.config_dir().to_path_buf())
            .unwrap_or_else(|| data.join("ShadowHub-unavailable-roaming"));
        Self::new(
            roaming.join("Battle.net/Battle.net.config"),
            data.join("Battle.net/Agent/product.db"),
            Arc::new(super::local_support::NativeRegistry),
        )
    }
    pub fn new(config: PathBuf, product_db: PathBuf, registry: Arc<dyn RegistryReader>) -> Self {
        Self {
            id: "battle-net-local".into(),
            descriptor: descriptor("battle-net", "Battle.net"),
            config,
            product_db,
            registry,
        }
    }
}
fn uid(command: &str) -> Option<&str> {
    // Read identity only. This string must never be executed.
    if !command.to_ascii_lowercase().contains("battle.net") {
        return None;
    }
    command
        .split_whitespace()
        .find_map(|part| part.strip_prefix("--uid="))
        .map(|v| v.trim_matches('"'))
}
#[async_trait]
impl LibrarySource for BattleNetSource {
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
        let _ = super::local_support::launch_id(game, self.instance_id(), false)?;
        Err(SourceError::UnsupportedOperation{operation:"Battle.net bare URI launch is unverified; no game-code mapping or executable arguments are guessed"})
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        if self
            .config
            .try_exists()
            .map_err(|_| failure("Battle.net config location cannot be inspected."))?
        {
            return Ok(Availability::Degraded { reason:"JSON configuration plus registry-confirmed installations only; product.db binary parsing is unsupported.".into() });
        }
        let binary = self
            .product_db
            .try_exists()
            .map_err(|_| failure("Battle.net product database location cannot be inspected."))?;
        Ok(Availability::Unavailable {
            reason: if binary {
                "Only Battle.net product.db was found; this binary format is not supported."
            } else {
                "Battle.net configuration not found."
            }
            .into(),
        })
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let config = self.config.clone();
        let registry = self.registry.clone();
        let instance = self.id.clone();
        stream_local(context, sink, move |emit| {
            let text = read_text(&config)
                .map_err(|_| failure("Battle.net JSON configuration cannot be read."))?;
            let config: Config = serde_json::from_str(&text).map_err(|_| {
                failure("Battle.net JSON configuration is malformed or has an unsupported layout.")
            })?;
            let entries = registry.children(
                UNINSTALL,
                &["UninstallString", "InstallLocation", "DisplayName"],
            )?;
            let mut issues = 0;
            for (code, game) in config.games {
                if code.is_empty()
                    || !code
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    || game.server_uid.is_empty()
                {
                    issues += 1;
                    continue;
                }
                let matching: Vec<_> = entries
                    .iter()
                    .filter(|entry| {
                        entry
                            .values
                            .get("UninstallString")
                            .and_then(|v| uid(v))
                            .is_some_and(|id| id.eq_ignore_ascii_case(&game.server_uid))
                    })
                    .collect();
                if matching.len() != 1 {
                    issues += 1;
                    continue;
                }
                let entry = matching[0];
                let Some(path) = entry.values.get("InstallLocation") else {
                    issues += 1;
                    continue;
                };
                let title = entry
                    .values
                    .get("DisplayName")
                    .filter(|s| !s.trim().is_empty())
                    .cloned()
                    .unwrap_or_else(|| code.clone());
                match installed(&instance, code, title, path.into()) {
                    Ok(game) => {
                        if !emit(game) {
                            break;
                        }
                    }
                    Err(_) => issues += 1,
                }
            }
            // The supported path is intentionally a subset of Battle.net's local evidence.
            Ok(issues.max(1))
        })
        .await
    }
}
