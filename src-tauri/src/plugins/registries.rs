use std::{collections::BTreeMap, sync::Arc};

use thiserror::Error;

use crate::domain::{ProviderId, SourceInstanceId};

use super::{AchievementProvider, LibrarySource, MetadataProvider};

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum RegistryError {
    #[error("duplicate library source instance ID: {0}")]
    DuplicateLibrarySource(SourceInstanceId),
    #[error("duplicate metadata provider ID: {0}")]
    DuplicateMetadataProvider(ProviderId),
    #[error("duplicate achievement provider ID: {0}")]
    DuplicateAchievementProvider(ProviderId),
}

#[derive(Default)]
pub struct LibrarySourceRegistry {
    entries: BTreeMap<SourceInstanceId, Arc<dyn LibrarySource>>,
}

impl LibrarySourceRegistry {
    pub fn new(
        sources: impl IntoIterator<Item = Arc<dyn LibrarySource>>,
    ) -> Result<Self, RegistryError> {
        let mut entries = BTreeMap::new();
        for source in sources {
            let id = source.instance_id().clone();
            if entries.insert(id.clone(), source).is_some() {
                return Err(RegistryError::DuplicateLibrarySource(id));
            }
        }
        Ok(Self { entries })
    }

    pub fn get(&self, id: &SourceInstanceId) -> Option<&Arc<dyn LibrarySource>> {
        self.entries.get(id)
    }

    pub fn list(&self) -> impl ExactSizeIterator<Item = &Arc<dyn LibrarySource>> {
        self.entries.values()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

#[derive(Default)]
pub struct MetadataProviderRegistry {
    entries: BTreeMap<ProviderId, Arc<dyn MetadataProvider>>,
}

impl MetadataProviderRegistry {
    pub fn new(
        providers: impl IntoIterator<Item = Arc<dyn MetadataProvider>>,
    ) -> Result<Self, RegistryError> {
        let mut entries = BTreeMap::new();
        for provider in providers {
            let id = provider.id().clone();
            if entries.insert(id.clone(), provider).is_some() {
                return Err(RegistryError::DuplicateMetadataProvider(id));
            }
        }
        Ok(Self { entries })
    }

    pub fn get(&self, id: &ProviderId) -> Option<&Arc<dyn MetadataProvider>> {
        self.entries.get(id)
    }

    pub fn list(&self) -> impl ExactSizeIterator<Item = &Arc<dyn MetadataProvider>> {
        self.entries.values()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

#[derive(Default)]
pub struct AchievementProviderRegistry {
    entries: BTreeMap<ProviderId, Arc<dyn AchievementProvider>>,
}

impl AchievementProviderRegistry {
    pub fn new(
        providers: impl IntoIterator<Item = Arc<dyn AchievementProvider>>,
    ) -> Result<Self, RegistryError> {
        let mut entries = BTreeMap::new();
        for provider in providers {
            let id = provider.id().clone();
            if entries.insert(id.clone(), provider).is_some() {
                return Err(RegistryError::DuplicateAchievementProvider(id));
            }
        }
        Ok(Self { entries })
    }

    pub fn get(&self, id: &ProviderId) -> Option<&Arc<dyn AchievementProvider>> {
        self.entries.get(id)
    }

    pub fn list(&self) -> impl ExactSizeIterator<Item = &Arc<dyn AchievementProvider>> {
        self.entries.values()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}
