use async_trait::async_trait;

use crate::domain::{
    AchievementFetchResult, Availability, GameIdentity, ProviderError, ProviderId,
};

#[async_trait]
pub trait AchievementProvider: Send + Sync {
    fn id(&self) -> &ProviderId;
    fn display_name(&self) -> &str;
    async fn availability(&self) -> Result<Availability, ProviderError>;
    fn supports(&self, game: &GameIdentity) -> bool;
    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError>;
}
