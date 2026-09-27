use async_trait::async_trait;

use crate::domain::{Availability, MetadataMatch, MetadataPatch, ProviderError, ProviderId};

#[async_trait]
pub trait MetadataProvider: Send + Sync {
    fn id(&self) -> &ProviderId;
    fn display_name(&self) -> &str;
    async fn availability(&self) -> Result<Availability, ProviderError>;
    async fn search(&self, query: &str) -> Result<Vec<MetadataMatch>, ProviderError>;
    async fn search_identity(
        &self,
        query: &str,
        _identifiers: &[crate::domain::ExternalIdentifier],
    ) -> Result<Vec<MetadataMatch>, ProviderError> {
        self.search(query).await
    }
    async fn fetch(&self, match_id: &str) -> Result<MetadataPatch, ProviderError>;
}
