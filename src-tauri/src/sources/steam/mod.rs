mod api;
pub mod appinfo;
pub mod catalog;
mod local;
pub mod save_locations;
mod source;
pub mod stats;
mod vdf;

pub use api::{SteamApiError, SteamOwnedGamesClient, SteamOwnershipProvider};
pub use local::{
    login_accounts, manifest_size_on_disk, AchievementFiles, LocalInstallState, LocalPlay,
    LocalSteamGame, LocalSteamIssue, LocalSteamIssueKind, LocalSteamScan, LocalSteamScanner,
    SteamLoginAccount, SteamRootError, STEAM_ID64_BASE,
};
pub use source::{
    SteamCredentialProvider, SteamCredentialProviderError, SteamSource, SteamSourceCredentials,
};

const FIRST_INDIVIDUAL_STEAM_ID: u64 = 76_561_197_960_265_728;
const LAST_INDIVIDUAL_STEAM_ID: u64 = FIRST_INDIVIDUAL_STEAM_ID + u32::MAX as u64;

pub fn is_valid_steam_id(value: &str) -> bool {
    value.len() == 17
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.parse::<u64>().is_ok_and(|parsed| {
            (FIRST_INDIVIDUAL_STEAM_ID..=LAST_INDIVIDUAL_STEAM_ID).contains(&parsed)
        })
}
