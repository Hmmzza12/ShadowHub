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
    /// The name the person's hand ticks on this list are kept under. Lists that share achievement ids
    /// share one (Steam's three lists all use "", the ticks the app has always kept).
    fn tick_scope(&self) -> &str {
        self.id().as_str()
    }
    /// Whether this list is the game's own source (its emulator's trophies, its RetroAchievements set).
    /// A game's own list is shown before a list it was only matched to.
    fn own_source(&self, _game: &GameIdentity) -> bool {
        false
    }
    /// Whether this list adds its unlocks to the list a game shows instead of being shown in its place (local
    /// achievement files beside a Steam list). It shares that list's achievement ids (its `tick_scope`), the
    /// rows it unlocks carry its badge, and it is shown on its own only when no other list has anything.
    fn overlays_list(&self) -> bool {
        false
    }
    /// The short tag each row of this list shows (STEAM, RA, RPCS3); empty for none.
    fn badge(&self) -> &str {
        ""
    }
    /// What a game's page says when this provider read the game and has no achievements for it; None for
    /// the general wording.
    fn empty_message(&self) -> Option<&str> {
        None
    }
    /// A picture on this PC for one achievement of a game this provider read, copied once into the
    /// app's own cache (never shown from where it is).
    fn local_icon(&self, _game_id: &str, _achievement_id: &str) -> Option<std::path::PathBuf> {
        None
    }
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
