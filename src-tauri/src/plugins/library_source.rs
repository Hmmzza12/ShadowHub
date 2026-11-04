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
