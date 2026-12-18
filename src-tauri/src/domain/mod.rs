pub mod achievement;
pub mod metadata;
use std::{
    ffi::OsString,
    fmt,
    num::NonZeroUsize,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use thiserror::Error;

macro_rules! string_id {
    ($name:ident) => {
        #[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
        pub struct $name(String);

        impl $name {
            pub fn new(value: impl Into<String>) -> Self {
                Self(value.into())
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(formatter)
            }
        }

        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                Self::new(value)
            }
        }
    };
}

string_id!(SourceTypeId);
string_id!(SourceInstanceId);
string_id!(ProviderId);
string_id!(CanonicalGameId);
string_id!(ScanRunId);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ScanRunState {
    Queued,
    Running,
    Completed,
    Partial,
    Cancelled,
    Failed,
    Interrupted,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ScopeCompleteness {
    Complete,
    Partial,
    Unavailable,
    Cancelled,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SafeScanError {
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScanProgress {
    pub run_id: ScanRunId,
    pub source_instance_id: SourceInstanceId,
    pub state: ScanRunState,
    pub scope: String,
    pub completeness: ScopeCompleteness,
    pub committed_observations: u64,
    pub committed_batches: u64,
    pub cancellation_requested: bool,
    pub error: Option<SafeScanError>,
    /// Unix ms when this store's last completed (or partial) scan finished, so a failed store
    /// can say how old the games it keeps showing are.
    pub last_completed_at: Option<i64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceGameRef {
    pub source_instance_id: SourceInstanceId,
    pub source_game_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GameIdentity {
    pub canonical_id: CanonicalGameId,
    pub sources: Vec<SourceGameRef>,
    /// The one Steam app this game is, when it is known: from any Steam library source, else from the
    /// Store match the person linked to a game they added themselves.
    pub steam_app: Option<SteamApp>,
    /// What the game's sources report it to be (a PS3 title id, …), so a provider can recognise it
    /// without knowing which source found it.
    pub identifiers: Vec<ExternalIdentifier>,
}

impl GameIdentity {
    /// The game's identifier values in one namespace.
    pub fn identifier_values<'a>(
        &'a self,
        namespace: &'a str,
    ) -> impl Iterator<Item = &'a str> + 'a {
        self.identifiers
            .iter()
            .filter(move |identifier| identifier.namespace == namespace)
            .map(|identifier| identifier.value.as_str())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SteamApp {
    pub app_id: u32,
    /// True when the game is in a Steam library (owned there); false for a Store match only.
    pub in_library: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LaunchTarget {
    Uri(String),
    Executable {
        program: PathBuf,
        arguments: Vec<OsString>,
        working_directory: Option<PathBuf>,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Availability {
    Available,
    Degraded { reason: String },
    RequiresConfiguration { missing_fields: Vec<String> },
    Unavailable { reason: String },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InstallationState {
    Installed,
    NotInstalled,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OwnershipState {
    Owned,
    Accessible,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstallationObservation {
    pub location_key: String,
    pub state: InstallationState,
    pub install_path: Option<PathBuf>,
}

/// The namespace of the system an emulator game is for (`playstation-2`, `snes`…) on a [`GameIdentity`].
/// Only ever filled in for providers; never stored as a matching identifier.
pub const EMULATION_PLATFORM: &str = "emulation-platform";

#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ExternalIdentifier {
    pub namespace: String,
    pub value: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScanObservation {
    /// Latest platform-reported total; never merged into local session durations.
    pub reported_playtime_ms: Option<i64>,
    /// When the platform says the game was last played (ms since 1970); also never a session.
    pub reported_last_played_at: Option<i64>,
    pub identifiers: Vec<ExternalIdentifier>,
    pub game: SourceGameRef,
    pub title: Option<String>,
    pub ownership: OwnershipState,
    pub installations: Vec<InstallationObservation>,
}

#[derive(Clone, Debug)]
pub struct ScanContext {
    max_batch_size: NonZeroUsize,
    cancellation: Arc<AtomicBool>,
}

impl ScanContext {
    pub fn new(max_batch_size: NonZeroUsize) -> Self {
        Self {
            max_batch_size,
            cancellation: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn cancellable(max_batch_size: NonZeroUsize, cancellation: Arc<AtomicBool>) -> Self {
        Self {
            max_batch_size,
            cancellation,
        }
    }

    pub fn max_batch_size(&self) -> NonZeroUsize {
        self.max_batch_size
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancellation.load(Ordering::Acquire)
    }

    pub fn batch(&self, observations: Vec<ScanObservation>) -> Result<ScanBatch, ScanBatchError> {
        ScanBatch::new(observations, self.max_batch_size)
    }
}

impl Default for ScanContext {
    fn default() -> Self {
        Self::new(NonZeroUsize::new(128).expect("128 is non-zero"))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScanBatch {
    observations: Vec<ScanObservation>,
}

impl ScanBatch {
    fn new(
        observations: Vec<ScanObservation>,
        max_batch_size: NonZeroUsize,
    ) -> Result<Self, ScanBatchError> {
        if observations.is_empty() {
            return Err(ScanBatchError::Empty);
        }
        if observations.len() > max_batch_size.get() {
            return Err(ScanBatchError::TooLarge {
                size: observations.len(),
                maximum: max_batch_size.get(),
            });
        }
        Ok(Self { observations })
    }

    pub fn len(&self) -> usize {
        self.observations.len()
    }

    pub fn is_empty(&self) -> bool {
        self.observations.is_empty()
    }

    pub fn into_observations(self) -> Vec<ScanObservation> {
        self.observations
    }
}

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum ScanBatchError {
    #[error("scan batches must contain at least one observation")]
    Empty,
    #[error("scan batch contains {size} observations; the configured maximum is {maximum}")]
    TooLarge { size: usize, maximum: usize },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ScanCompletion {
    Complete,
    Partial {
        reason: String,
    },
    /// Everything readable was read, but this source cannot prove its list is complete (EA's
    /// Origin-style evidence). Unseen games are kept, as for Partial; nothing failed to read.
    CoverageUnproven,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScanSummary {
    pub observations: u64,
    pub batches: u64,
    pub completion: ScanCompletion,
}

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum ScanSinkError {
    #[error("the scan sink is no longer accepting observations")]
    Closed,
    #[error("the scan sink rejected a batch: {reason}")]
    Rejected { reason: String },
}

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum SourceError {
    #[error("operation {operation} is not supported")]
    UnsupportedOperation { operation: &'static str },
    #[error("source is unavailable: {reason}")]
    Unavailable { reason: String },
    #[error("source scan failed: {reason}")]
    ScanFailed { reason: String },
    #[error(transparent)]
    Sink(#[from] ScanSinkError),
    #[error(transparent)]
    InvalidBatch(#[from] ScanBatchError),
}

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum ProviderError {
    #[error("Metadata provider error: {code}")]
    Safe { code: &'static str },
    #[error("provider is unavailable: {reason}")]
    Unavailable { reason: String },
    #[error("provider request failed: {reason}")]
    RequestFailed { reason: String },
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub enum FieldUpdate<T> {
    #[default]
    NoChange,
    Set(T),
    Clear,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataMatch {
    pub provider_match_id: String,
    pub display_name: String,
    pub release_date: Option<i64>,
    pub platforms: Vec<String>,
    pub cover_url: Option<String>,
    pub identifiers: Vec<ExternalIdentifier>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct MetadataPatch {
    pub title: FieldUpdate<String>,
    pub fields: std::collections::BTreeMap<String, FieldUpdate<String>>,
    pub artwork: Vec<ArtworkCandidate>,
    pub identifiers: Vec<ExternalIdentifier>,
}

#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkCandidate {
    pub kind: String,
    pub url: String,
    pub attribution: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Achievement {
    pub provider_achievement_id: String,
    pub name: String,
    pub unlocked: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AchievementFetchResult {
    Complete(Vec<Achievement>),
    Incomplete {
        achievements: Vec<Achievement>,
        reason: String,
    },
    Unavailable {
        reason: String,
    },
    Unsupported,
}

pub use achievement::{
    AchievementDefinition, AchievementObservation, AchievementProviderKind,
    AchievementRefreshContext, AchievementRefreshResult, AchievementSnapshot,
    AchievementUnlockState,
};
