//! Host API v2: declarative approved-file packs, not additional Wasm v1 imports.
//! Both built-in adapters and community packs enter the same consent/evaluation
//! service. An adapter only supplies a validated manifest; it never opens files.
pub use crate::local_achievements::rules::{
    Comparison, Condition, Field, Format, Observation, Pack, Progress, Rule,
};

pub trait LocalAchievementAdapter: Send + Sync {
    fn manifest(&self) -> Pack;
}

pub async fn install_adapter(
    engine: &crate::local_achievements::service::LocalEngine,
    adapter: &dyn LocalAchievementAdapter,
    update: bool,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(&adapter.manifest()).map_err(|_| "invalid_adapter")?;
    engine.install(&bytes, update).await
}
