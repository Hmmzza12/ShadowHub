mod achievement_identity;
pub mod achievement_snapshot;
pub mod achievement_tracking;
pub mod achievements;
mod backup;
pub mod collections;
mod database;
pub mod emulation_snapshot;
pub mod identity;
mod library;
pub mod metadata;
mod metadata_identity;
pub mod metadata_snapshot;
mod migrations;
pub mod playtime;
mod profile;
mod scan_runs;
mod snapshot;

pub use database::{Database, DatabaseError};
pub use library::{
    IngestResult, LibraryCounts, LibraryInstallation, LibraryItem, LibraryPage, LibraryPageRequest,
    LibraryPersistenceError, LibrarySort, LibrarySourceState, LibraryStore, PageRequestError,
    SaveStatus, SourceCount,
};
pub use migrations::latest_version as latest_schema_version;
pub use scan_runs::{ScanRunPersistenceError, ScanRunStore};
pub use snapshot::{
    DatasetSnapshot, FieldProvenanceSnapshot, GameSnapshot, GameSourceSnapshot,
    InstallationSnapshot, LibrarySnapshot, PlaySessionSnapshot, SnapshotPersistenceError,
    SnapshotStore, SourceInstanceSnapshot,
};
