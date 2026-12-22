pub mod achievement_files;
pub mod http;
pub mod igdb;
pub mod local_achievements;
pub mod retroachievements;
pub mod settings;
pub mod steam_achievements;
pub mod steam_local_achievements;
pub mod steam_public_list;
pub mod steamgriddb;

pub fn failure(code: &'static str) -> crate::domain::ProviderError {
    crate::domain::ProviderError::Safe { code }
}
pub fn numeric_id(id: &str) -> Result<u64, crate::domain::ProviderError> {
    if id.is_empty() || id.len() > 20 || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(failure("invalid_identifier"));
    }
    id.parse::<u64>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or(failure("invalid_identifier"))
}
