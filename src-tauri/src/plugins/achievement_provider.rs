use async_trait::async_trait;

use crate::domain::{
    AchievementDefinition, AchievementFetchResult, AchievementObservation, AchievementProviderKind,
    AchievementRefreshContext, AchievementRefreshResult, AchievementSnapshot,
    AchievementUnlockState, Availability, GameIdentity, ProviderError, ProviderId,
};

#[async_trait]
pub trait AchievementProvider: Send + Sync {
    fn id(&self) -> &ProviderId;
    fn display_name(&self) -> &str;
    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Official
    }
    async fn availability(&self) -> Result<Availability, ProviderError>;
    fn supports(&self, game: &GameIdentity) -> bool;
    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError>;

    async fn refresh(
        &self,
        game: &GameIdentity,
        context: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        if context.is_cancelled() {
            return Err(ProviderError::Safe { code: "cancelled" });
        }
        let convert = |achievements: Vec<crate::domain::Achievement>| AchievementSnapshot {
            definitions: achievements
                .iter()
                .map(|achievement| AchievementDefinition {
                    id: achievement.provider_achievement_id.clone(),
                    display_name: achievement.name.clone(),
                    description: None,
                    hidden: false,
                    icon_url: None,
                    icon_locked_url: None,
                    global_percent: None,
                })
                .collect(),
            observations: achievements
                .into_iter()
                .map(|achievement| AchievementObservation {
                    id: achievement.provider_achievement_id,
                    state: if achievement.unlocked {
                        AchievementUnlockState::Unlocked
                    } else {
                        AchievementUnlockState::Locked
                    },
                    unlocked_at: None,
                    progress: None,
                })
                .collect(),
            observed_at: 0,
        };
        Ok(match self.fetch(game).await? {
            AchievementFetchResult::Complete(achievements) => {
                AchievementRefreshResult::Complete(convert(achievements))
            }
            AchievementFetchResult::Incomplete {
                achievements,
                reason,
            } => AchievementRefreshResult::Incomplete {
                snapshot: convert(achievements),
                reason,
            },
            AchievementFetchResult::Unavailable { reason } => {
                AchievementRefreshResult::Unavailable { reason }
            }
            AchievementFetchResult::Unsupported => AchievementRefreshResult::Unsupported,
        })
    }
}
