use std::path::PathBuf;

use async_trait::async_trait;

use crate::domain::{
    Availability, LaunchTarget, ScanBatch, ScanContext, ScanSinkError, ScanSummary, SourceError,
    SourceGameRef, SourceInstanceId, SourceTypeId,
};

/// What a store hand-off asks the store to do. SHADOW HUB never installs or removes games itself.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StoreHandoff {
    Install,
    Uninstall,
}

impl StoreHandoff {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "install" => Some(Self::Install),
            "uninstall" => Some(Self::Uninstall),
            _ => None,
        }
    }
}

/// One place a game was installed, as the library last saw it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstalledCopy {
    /// The game's id in its source.
    pub source_game_id: String,
    /// The source's own name for the place (`InstallationObservation::location_key`); empty for a game
    /// this source listed without ever finding it on this PC.
    pub location_key: String,
    pub install_path: Option<PathBuf>,
}

/// Whether an installed copy is still on this PC. A drive that is not connected is never reported here:
/// the caller looks at the drive first and asks only about copies whose drive answers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Presence {
    /// Installed and complete.
    Present,
    /// Uninstalled, deleted or moved away.
    Gone,
    /// Not here, but the source has it installed somewhere the library does not know yet.
    FoundElsewhere,
    /// Nothing certain can be said (an install that is still running, a file that cannot be read).
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SourceCapabilities {
    pub library_scan: bool,
    pub launch_target: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConfigurationFieldKind {
    Text,
    Secret,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigurationFieldDescriptor {
    pub key: String,
    pub label: String,
    pub kind: ConfigurationFieldKind,
    pub required: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceDescriptor {
    pub source_type_id: SourceTypeId,
    pub display_name: String,
    pub capabilities: SourceCapabilities,
    pub required_configuration: Vec<ConfigurationFieldDescriptor>,
}

#[async_trait]
pub trait ScanSink: Send {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError>;
}

#[async_trait]
pub trait LibrarySource: Send + Sync {
    fn instance_id(&self) -> &SourceInstanceId;
    fn descriptor(&self) -> &SourceDescriptor;

    fn source_type_id(&self) -> &SourceTypeId {
        &self.descriptor().source_type_id
    }

    fn display_name(&self) -> &str {
        &self.descriptor().display_name
    }

    /// Adapter-owned explanation of dispatch semantics, not proof of process start.
    fn launch_notice(&self) -> &str {
        "Dispatch is available; Running requires a verified process match."
    }

    async fn availability(&self) -> Result<Availability, SourceError>;
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError>;

    fn launch_target(&self, _game: &SourceGameRef) -> Result<LaunchTarget, SourceError> {
        Err(SourceError::UnsupportedOperation {
            operation: "launch_target",
        })
    }

    /// Whether each copy is still installed, in the order given. Reads only: nothing is started and no
    /// store is asked. The default looks for the game's folder.
    async fn presence(&self, copies: Vec<InstalledCopy>) -> Vec<Presence> {
        let count = copies.len();
        tokio::task::spawn_blocking(move || {
            copies
                .iter()
                .map(crate::sources::local_support::folder_presence)
                .collect()
        })
        .await
        .unwrap_or_else(|_| vec![Presence::Unknown; count])
    }

    /// Where the store's own client installs or uninstalls this game. Sources that cannot hand
    /// off keep the default, and the app says so instead of offering the action.
    fn store_handoff(
        &self,
        _game: &SourceGameRef,
        _action: StoreHandoff,
    ) -> Result<LaunchTarget, SourceError> {
        Err(SourceError::UnsupportedOperation {
            operation: "store_handoff",
        })
    }
}
