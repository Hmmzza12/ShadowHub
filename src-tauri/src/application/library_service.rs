use thiserror::Error;

use crate::{
    domain::ScanBatch,
    persistence::{
        Database, IngestResult, LibraryCounts, LibraryPage, LibraryPageRequest,
        LibraryPersistenceError, LibraryStore,
    },
    plugins::LibrarySource,
};

#[derive(Clone)]
pub struct LibraryService {
    store: LibraryStore,
}

impl LibraryService {
    pub fn new(database: &Database) -> Self {
        Self {
            store: LibraryStore::new(database.pool().clone()),
        }
    }

    pub async fn register_source(
        &self,
        source: &dyn LibrarySource,
    ) -> Result<bool, LibraryServiceError> {
        self.store
            .register_source(
                source.instance_id(),
                source.source_type_id(),
                source.display_name(),
            )
            .await
            .map_err(Into::into)
    }

    pub async fn ingest_batch(
        &self,
        batch: ScanBatch,
    ) -> Result<IngestResult, LibraryServiceError> {
        self.store.ingest_batch(batch).await.map_err(Into::into)
    }

    pub async fn library_page(
        &self,
        request: LibraryPageRequest,
    ) -> Result<LibraryPage, LibraryServiceError> {
        self.store.page(request).await.map_err(Into::into)
    }

    pub async fn revision(&self) -> Result<u64, LibraryServiceError> {
        self.store.revision().await.map_err(Into::into)
    }

    /// Counts for the sidebar (library lists, statuses, stores); hidden games are left out.
    pub async fn counts(&self) -> Result<LibraryCounts, LibraryServiceError> {
        self.store.counts().await.map_err(Into::into)
    }
}

#[derive(Debug, Error)]
pub enum LibraryServiceError {
    #[error("the library operation could not be completed")]
    Persistence(#[from] LibraryPersistenceError),
}
