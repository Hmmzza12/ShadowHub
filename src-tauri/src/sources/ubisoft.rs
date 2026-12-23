use super::local_support::{
    descriptor, failure, installed, listed_presences, stream_local, ListedInstall, RegistryReader,
};
use crate::{
    domain::*,
    plugins::{InstalledCopy, LibrarySource, Presence, ScanSink, SourceDescriptor},
};
use async_trait::async_trait;
use std::{path::PathBuf, sync::Arc};

const INSTALLS: &str = r"SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs";
const UNINSTALL: &str = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall";
pub struct UbisoftSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    registry: Arc<dyn RegistryReader>,
}
impl UbisoftSource {
    pub fn new(registry: Arc<dyn RegistryReader>) -> Self {
        Self {
            id: "ubisoft-local".into(),
            descriptor: {
                let mut value = descriptor("ubisoft", "Ubisoft Connect");
                value.capabilities.launch_target = true;
                value
            },
            registry,
        }
    }
}
#[async_trait]
impl LibrarySource for UbisoftSource {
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
        let id = super::local_support::launch_id(game, self.instance_id(), true)?;
        Ok(crate::domain::LaunchTarget::Uri(format!(
            "uplay://launch/{id}/0"
        )))
    }
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let registry = self.registry.clone();
        listed_presences(copies, move || {
            match registry.children(INSTALLS, &["InstallDir"]) {
                Ok(entries) => (
                    entries
                        .into_iter()
                        .filter_map(|mut entry| {
                            Some(ListedInstall {
                                folder: entry.values.remove("InstallDir")?.into(),
                                id: entry.key,
                                ready: true,
                            })
                        })
                        .collect(),
                    true,
                ),
                Err(_) => (Vec::new(), false),
            }
        })
        .await
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        let registry = self.registry.clone();
        let entries =
            tokio::task::spawn_blocking(move || registry.children(INSTALLS, &["InstallDir"]))
                .await
                .map_err(|_| failure("Ubisoft registry worker failed."))??;
        Ok(if entries.is_empty() {
            Availability::Unavailable {
                reason: "No Ubisoft installation registry entries found.".into(),
            }
        } else {
            Availability::Available
        })
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let registry = self.registry.clone();
        let instance = self.id.clone();
        stream_local(context, sink, move |emit| {
            let mut entries = registry.children(INSTALLS, &["InstallDir"])?;
            entries.sort_by(|a, b| a.key.cmp(&b.key));
            let titles = registry.children(UNINSTALL, &["DisplayName"]);
            let mut issues = usize::from(titles.is_err());
            let titles = titles.unwrap_or_default();
            for entry in entries {
                if entry.key.is_empty() || !entry.key.bytes().all(|b| b.is_ascii_digit()) {
                    issues += 1;
                    continue;
                }
                let Some(path) = entry.values.get("InstallDir") else {
                    issues += 1;
                    continue;
                };
                let path = PathBuf::from(path);
                let uninstall_key = format!("Uplay Install {}", entry.key);
                let title = titles
                    .iter()
                    .find(|e| e.key.eq_ignore_ascii_case(&uninstall_key))
                    .and_then(|e| e.values.get("DisplayName"))
                    .filter(|s| !s.trim().is_empty())
                    .cloned()
                    .or_else(|| path.file_name().and_then(|p| p.to_str()).map(str::to_owned))
                    .unwrap_or_else(|| format!("Ubisoft {}", entry.key));
                match installed(&instance, entry.key, title, path) {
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
        .await
    }
}
