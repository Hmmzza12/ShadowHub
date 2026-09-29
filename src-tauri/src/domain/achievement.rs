use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AchievementProviderKind {
    Official,
    Local,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AchievementUnlockState {
    Unknown,
    Locked,
    Unlocked,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AchievementDefinition {
    pub id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub hidden: bool,
    pub icon_url: Option<String>,
    pub icon_locked_url: Option<String>,
    pub global_percent: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AchievementObservation {
    pub id: String,
    pub state: AchievementUnlockState,
    pub unlocked_at: Option<i64>,
    pub progress: Option<(f64, f64)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AchievementSnapshot {
    pub definitions: Vec<AchievementDefinition>,
    pub observations: Vec<AchievementObservation>,
    pub observed_at: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum AchievementRefreshResult {
    Complete(AchievementSnapshot),
    Incomplete {
        snapshot: AchievementSnapshot,
        reason: String,
    },
    Unavailable {
        reason: String,
    },
    Unsupported,
}

#[derive(Clone, Debug)]
pub struct AchievementRefreshContext {
    cancellation: Arc<AtomicBool>,
}

impl AchievementRefreshContext {
    pub fn new(cancellation: Arc<AtomicBool>) -> Self {
        Self { cancellation }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancellation.load(Ordering::Acquire)
    }
}
