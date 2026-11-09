//! Installed-only Origin-compatible evidence. No guessed EA account/cache formats.
use super::local_support::{
    descriptor, failure, installed, read_text, stream_local, RegistryReader,
};
use crate::{
    domain::*,
    plugins::{LibrarySource, ScanSink, SourceDescriptor},
};
use async_trait::async_trait;
use std::{collections::BTreeSet, path::PathBuf, sync::Arc};

const UNINSTALL: &str = r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall";
pub struct EaSource {
    id: SourceInstanceId,
    descriptor: SourceDescriptor,
    content: PathBuf,
    registry: Arc<dyn RegistryReader>,
}
impl EaSource {
    pub fn native() -> Self {
        Self::new(
            std::env::var_os("ProgramData")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
                .join("Origin/LocalContent"),
            Arc::new(super::local_support::NativeRegistry),
        )
    }
    pub fn new(content: PathBuf, registry: Arc<dyn RegistryReader>) -> Self {
        Self {
            id: "ea-local".into(),
            descriptor: {
                let mut value = descriptor("ea", "EA App / Origin");
                value.capabilities.launch_target = true;
                value
            },
            content,
            registry,
        }
    }
}
#[async_trait]
impl LibrarySource for EaSource {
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
        let id = super::local_support::launch_id(game, self.instance_id(), false)?;
        let encoded: String = form_urlencoded::byte_serialize(id.as_bytes()).collect();
        Ok(crate::domain::LaunchTarget::Uri(format!(
            "origin2://game/launch?offerIds={encoded}"
        )))
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        match std::fs::metadata(&self.content) {
            Ok(meta) if meta.is_dir() => Ok(Availability::Degraded { reason:"Installed games with Origin-compatible .mfst evidence only; other EA layouts are unsupported.".into() }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Availability::Unavailable { reason:"EA/Origin LocalContent evidence directory is absent.".into() }),
            _ => Err(failure("EA/Origin evidence directory cannot be read.")),
        }
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let content = self.content.clone();
        let registry = self.registry.clone();
        let instance = self.id.clone();
        let mut summary = stream_local(context, sink, move |emit| {
            // Only configured discovery locations; never manifest contents, values, or credentials.
            tracing::info!(event="ea_discovery", directory=%content.display(), registry=UNINSTALL, "Inspecting EA installed-game evidence locations");
            let labels = registry.children(UNINSTALL, &["DisplayName", "InstallLocation"]);
            let mut issues = usize::from(labels.is_err());
            let labels = labels.unwrap_or_default();
            let directories = std::fs::read_dir(&content).map_err(|_| failure("EA/Origin evidence directory cannot be read."))?;
            let mut files = Vec::new();
            for entry in directories.take(10_001) {
                let Ok(entry) = entry else { issues += 1; continue; };
                let Ok(meta) = entry.file_type() else { issues += 1; continue; };
                if !meta.is_dir() || meta.is_symlink() { continue; }
                let Ok(children) = std::fs::read_dir(entry.path()) else { issues += 1; continue; };
                for child in children.take(10_001) {
                    let Ok(child) = child else { issues += 1; continue; };
                    if child.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("mfst")) { files.push(child.path()); }
                    if files.len() > 100_000 { return Err(failure("EA manifest count exceeds discovery bound.")); }
                }
            }
            files.sort();
            let mut seen = BTreeSet::new();
            for file in files {
                if std::fs::symlink_metadata(&file).map_or(true, |m| !m.is_file() || m.file_type().is_symlink()) { issues += 1; continue; }
                let Ok(text) = read_text(&file) else { issues += 1; continue; };
                let fields: std::collections::BTreeMap<_,_> = form_urlencoded::parse(text.trim().trim_start_matches('?').as_bytes()).into_owned().collect();
                let (Some(id), Some(path)) = (fields.get("id"), fields.get("dipinstallpath")) else { issues += 1; continue; };
                if id.trim().is_empty() || id.contains('\u{fffd}') || path.contains('\u{fffd}') { issues += 1; continue; }
                let path = PathBuf::from(path);
                let label = labels.iter().find(|entry| entry.values.get("InstallLocation").is_some_and(|value| value.replace('/', "\\").trim_end_matches('\\').eq_ignore_ascii_case(path.to_string_lossy().replace('/', "\\").trim_end_matches('\\'))))
                    .and_then(|entry| entry.values.get("DisplayName")).cloned()
                    .or_else(|| path.file_name().and_then(|p| p.to_str()).map(str::to_owned));
                let Some(title) = label else { issues += 1; continue; };
                let Ok(mut game) = installed(&instance, id.clone(), title, path) else { issues += 1; continue; };
                if fields.get("currentstate").map(String::as_str) != Some("kReadyToStart") { game.installations[0].state = InstallationState::Unknown; issues += 1; }
                if !seen.insert((id.clone(), game.installations[0].location_key.clone())) { continue; }
                if !emit(game) { break; }
            }
            Ok(issues)
        }).await?;
        // This format cannot establish a complete EA library scope (new layouts/DLC ambiguity):
        // unseen games are kept, but a clean read is not reported as games that couldn't be read.
        if summary.completion == ScanCompletion::Complete {
            summary.completion = ScanCompletion::CoverageUnproven;
        }
        Ok(summary)
    }
}
