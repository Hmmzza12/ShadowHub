use super::local_support::{
    descriptor, failure, installed, listed_presences, read_text, stream_local, ListedInstall,
};
use crate::{
    domain::*,
    plugins::{InstalledCopy, LibrarySource, Presence, ScanSink, SourceDescriptor, StoreHandoff},
};
use async_trait::async_trait;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Manifest {
    app_name: String,
    #[serde(default)]
    catalog_namespace: String,
    #[serde(default)]
    catalog_item_id: String,
    display_name: String,
    install_location: PathBuf,
    #[serde(rename = "bIsIncompleteInstall", default)]
    incomplete: bool,
}

pub struct EpicSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    directory: PathBuf,
}
impl EpicSource {
    pub fn native() -> Self {
        Self::new(
            std::env::var_os("ProgramData")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
                .join("Epic/EpicGamesLauncher/Data/Manifests"),
        )
    }
    pub fn new(directory: PathBuf) -> Self {
        Self {
            id: "epic-local".into(),
            descriptor: {
                let mut value = descriptor("epic", "Epic Games Store");
                value.capabilities.launch_target = true;
                value
            },
            directory,
        }
    }
}
/// JSON tuple is collision-free even when IDs contain punctuation.
fn identity(manifest: &Manifest) -> Option<String> {
    serde_json::to_string(&[
        &manifest.catalog_namespace,
        &manifest.catalog_item_id,
        &manifest.app_name,
    ])
    .ok()
}

/// Every game the launcher's manifests list, and whether all of them could be read.
fn listed(directory: &Path) -> (Vec<ListedInstall>, bool) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return (Vec::new(), false);
    };
    let mut found = Vec::new();
    let mut complete = true;
    for entry in entries.take(100_001) {
        let Ok(entry) = entry else {
            complete = false;
            continue;
        };
        let path = entry.path();
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("item"))
        {
            continue;
        }
        let manifest = read_text(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Manifest>(&text).ok());
        match manifest.and_then(|manifest| Some((identity(&manifest)?, manifest))) {
            Some((id, manifest)) => found.push(ListedInstall {
                id,
                folder: manifest.install_location,
                ready: !manifest.incomplete,
            }),
            None => complete = false,
        }
    }
    (found, complete)
}

/// The launcher's address for one game: its namespace, catalog and artifact ids, all of a safe alphabet.
fn app_address(
    game: &SourceGameRef,
    instance: &SourceInstanceId,
    action: &str,
) -> Result<LaunchTarget, SourceError> {
    if &game.source_instance_id != instance {
        return Err(failure("Wrong source instance."));
    }
    let parts: [String; 3] = serde_json::from_str(&game.source_game_id)
        .map_err(|_| failure("Invalid Epic identity."))?;
    if parts.iter().any(|p| {
        p.is_empty()
            || p.len() > 128
            || !p
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
    }) {
        return Err(failure(
            "Epic launch requires valid namespace, catalog and artifact IDs.",
        ));
    }
    Ok(LaunchTarget::Uri(format!(
        "com.epicgames.launcher://apps/{}%3A{}%3A{}?action={action}",
        parts[0], parts[1], parts[2]
    )))
}

#[async_trait]
impl LibrarySource for EpicSource {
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
        app_address(game, self.instance_id(), "launch")
    }
    /// The launcher opens its own install window. It has no address of its own for uninstalling, so that is
    /// left to the launcher's library page.
    fn store_handoff(
        &self,
        game: &SourceGameRef,
        action: StoreHandoff,
    ) -> Result<LaunchTarget, SourceError> {
        match action {
            StoreHandoff::Install => app_address(game, self.instance_id(), "install"),
            StoreHandoff::Uninstall => Err(SourceError::UnsupportedOperation {
                operation: "store_handoff",
            }),
        }
    }
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let directory = self.directory.clone();
        listed_presences(copies, move || listed(&directory)).await
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        match std::fs::metadata(&self.directory) {
            Ok(meta) if meta.is_dir() => Ok(Availability::Available),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(Availability::Unavailable {
                    reason: "Epic manifest directory not found.".into(),
                })
            }
            _ => Err(failure("Epic manifest directory cannot be read.")),
        }
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let directory = self.directory.clone();
        let instance = self.id.clone();
        stream_local(context, sink, move |emit| {
            let entries = std::fs::read_dir(directory)
                .map_err(|_| failure("Epic manifest directory cannot be read."))?;
            let mut paths = Vec::new();
            let mut issues = 0;
            for entry in entries.take(100_001) {
                let Ok(entry) = entry else {
                    issues += 1;
                    continue;
                };
                if entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("item"))
                {
                    paths.push(entry.path());
                }
                if paths.len() > 100_000 {
                    return Err(failure("Epic manifest count exceeds discovery bound."));
                }
            }
            paths.sort();
            let mut seen = BTreeMap::new();
            for path in paths {
                if std::fs::symlink_metadata(&path)
                    .map_or(true, |m| m.file_type().is_symlink() || !m.is_file())
                {
                    issues += 1;
                    continue;
                }
                let manifest = read_text(&path)
                    .ok()
                    .and_then(|text| serde_json::from_str::<Manifest>(&text).ok());
                let Some(manifest) = manifest else {
                    issues += 1;
                    continue;
                };
                if manifest.app_name.trim().is_empty() {
                    issues += 1;
                    continue;
                }
                let id =
                    identity(&manifest).ok_or_else(|| failure("Epic identity encoding failed."))?;
                let Ok(mut game) = installed(
                    &instance,
                    id.clone(),
                    manifest.display_name,
                    manifest.install_location,
                ) else {
                    issues += 1;
                    continue;
                };
                if manifest.incomplete {
                    game.installations[0].state = InstallationState::Unknown;
                    issues += 1;
                }
                if let Some(previous) = seen.get(&id) {
                    if previous != &game {
                        issues += 1;
                    }
                    continue;
                }
                seen.insert(id, game.clone());
                if !emit(game) {
                    break;
                }
            }
            Ok(issues)
        })
        .await
    }
}
