mod achievement_identity;
pub mod achievement_snapshot;
pub mod achievements;
mod backup;
mod database;
pub mod emulation_snapshot;
pub mod identity;
mod library;
pub mod metadata;
mod metadata_identity;
pub mod metadata_snapshot;
mod migrations;
pub mod playtime;
mod scan_runs;
mod snapshot;

pub use database::{Database, DatabaseError};
pub use library::{
    IngestResult, LibraryInstallation, LibraryItem, LibraryPage, LibraryPageRequest,
    LibraryPersistenceError, LibrarySourceState, LibraryStore, PageRequestError,
};
pub use scan_runs::{ScanRunPersistenceError, ScanRunStore};
pub use snapshot::{
    DatasetSnapshot, FieldProvenanceSnapshot, GameSnapshot, GameSourceSnapshot,
    InstallationSnapshot, LibrarySnapshot, PlaySessionSnapshot, SnapshotPersistenceError,
    SnapshotStore, SourceInstanceSnapshot,
};
