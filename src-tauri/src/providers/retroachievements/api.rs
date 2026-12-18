//! RetroAchievements' web API (https://api-docs.retroachievements.org/), used gently: one request at a
//! time, a second apart, and a long pause after "too many requests". The person's web API key travels in
//! the query string (`y`), so a request's URL or reqwest's own error text is never logged or shown:
//! every failure is one of a few fixed codes.
use std::{collections::BTreeMap, time::Duration};

use reqwest::Client;
use serde::Deserialize;
use tokio::{
    sync::Mutex,
    time::{sleep_until, Instant},
};

use crate::{domain::ProviderError, providers::failure};

const BASE: &str = "https://retroachievements.org/API/";
/// The game list of a big system is large ("aggressively cache"); answers past this are refused.
pub const MAX_LIST_BYTES: usize = 32 * 1024 * 1024;
const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;
const SPACING: Duration = Duration::from_millis(1_000);
/// After "too many requests": nothing more for a while.
const BACK_OFF: Duration = Duration::from_secs(15 * 60);

pub struct RaApi {
    client: Client,
    base: String,
    next: Mutex<Instant>,
    busy_until: std::sync::Mutex<Option<Instant>>,
}

/// One game in a system's list (API_GetGameList with `f=1&h=1`).
#[derive(Clone, Debug, Deserialize, serde::Serialize, PartialEq)]
pub struct RaListGame {
    #[serde(rename = "ID")]
    pub id: i64,
    #[serde(rename = "Title")]
    pub title: String,
    #[serde(rename = "ConsoleID", default)]
    pub console_id: i64,
    #[serde(rename = "NumAchievements", default)]
    pub num_achievements: i64,
    #[serde(rename = "Hashes", default)]
    pub hashes: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct RaAchievement {
    #[serde(rename = "ID")]
    pub id: i64,
    #[serde(rename = "Title", default)]
    pub title: String,
    #[serde(rename = "Description", default)]
    pub description: Option<String>,
    #[serde(rename = "Points", default)]
    pub points: Option<i64>,
    #[serde(rename = "BadgeName", default)]
    pub badge_name: Option<String>,
    #[serde(rename = "NumAwarded", default)]
    pub num_awarded: Option<i64>,
    #[serde(rename = "DateEarned", default)]
    pub date_earned: Option<String>,
    #[serde(rename = "DateEarnedHardcore", default)]
    pub date_earned_hardcore: Option<String>,
}

/// API_GetGameInfoAndUserProgress: the game's achievements and the person's unlocks.
#[derive(Debug, Deserialize)]
pub struct RaProgress {
    #[serde(rename = "ID", default)]
    pub id: i64,
    #[serde(rename = "Title", default)]
    pub title: String,
    #[serde(rename = "NumDistinctPlayers", default)]
    pub num_distinct_players: Option<i64>,
    #[serde(rename = "NumDistinctPlayersCasual", default)]
    pub num_distinct_players_casual: Option<i64>,
    #[serde(rename = "Achievements", default)]
    pub achievements: BTreeMap<String, RaAchievement>,
    /// The game's pictures on RetroAchievements' media host ("/Images/012345.png").
    #[serde(rename = "ImageBoxArt", default)]
    pub image_box_art: Option<String>,
    #[serde(rename = "ImageIcon", default)]
    pub image_icon: Option<String>,
    #[serde(rename = "ImageTitle", default)]
    pub image_title: Option<String>,
    #[serde(rename = "ImageIngame", default)]
    pub image_ingame: Option<String>,
    /// The game's facts as RetroAchievements lists them (any may be missing or empty).
    #[serde(rename = "Genre", default)]
    pub genre: Option<String>,
    #[serde(rename = "Developer", default)]
    pub developer: Option<String>,
    #[serde(rename = "Publisher", default)]
    pub publisher: Option<String>,
    /// "1992-06-02" or "1992-06-02 00:00:00"; with a month or year granularity the day is not known.
    #[serde(rename = "Released", default)]
    pub released: Option<String>,
    #[serde(rename = "ReleasedAtGranularity", default)]
    pub released_granularity: Option<String>,
}

#[derive(Deserialize)]
struct RaProfile {
    #[serde(rename = "User", default)]
    user: Option<String>,
}

impl RaApi {
    pub fn new() -> Result<Self, ProviderError> {
        Self::with_base(BASE)
    }

    /// For tests against a local fixture server.
    pub fn with_base(base: &str) -> Result<Self, ProviderError> {
        Ok(Self {
            client: Client::builder()
                .timeout(Duration::from_secs(60))
                .connect_timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .user_agent(concat!("SHADOW-HUB/", env!("CARGO_PKG_VERSION")))
                .build()
                .map_err(|_| failure("http_setup"))?,
            base: base.into(),
            next: Mutex::new(Instant::now()),
            busy_until: std::sync::Mutex::new(None),
        })
    }

    /// Whether RetroAchievements asked to be left alone and that pause still holds.
    pub fn is_busy(&self) -> bool {
        self.busy_until
            .lock()
            .is_ok_and(|until| until.is_some_and(|until| Instant::now() < until))
    }

    async fn get(
        &self,
        endpoint: &str,
        query: &[(&str, &str)],
        key: &str,
        limit: usize,
    ) -> Result<Vec<u8>, ProviderError> {
        if self.is_busy() {
            return Err(failure("rate_limited"));
        }
        // One at a time, a second apart: the lock is held for the whole request.
        let mut next = self.next.lock().await;
        sleep_until(*next).await;
        let mut url = reqwest::Url::parse(&format!("{}{endpoint}", self.base))
            .map_err(|_| failure("request_invalid"))?;
        url.query_pairs_mut()
            .extend_pairs(query.iter().copied())
            .append_pair("y", key);
        let request = self.client.get(url).header("Accept", "application/json");
        let result = request.send().await;
        *next = Instant::now() + SPACING;
        let mut response = result.map_err(|_| failure("network_unavailable"))?;
        let status = response.status().as_u16();
        if matches!(status, 401 | 403) {
            return Err(failure("credentials_rejected"));
        }
        if status == 429 {
            if let Ok(mut until) = self.busy_until.lock() {
                *until = Some(Instant::now() + BACK_OFF);
            }
            return Err(failure("rate_limited"));
        }
        if status == 404 {
            return Err(failure("not_found"));
        }
        if !response.status().is_success() {
            return Err(failure("provider_unavailable"));
        }
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err(failure("response_too_large"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| failure("network_unavailable"))?
        {
            if bytes.len() + chunk.len() > limit {
                return Err(failure("response_too_large"));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    /// Whether the username and key work: the user's own profile answers with their name.
    pub async fn check(&self, user: &str, key: &str) -> Result<(), ProviderError> {
        let bytes = self
            .get(
                "API_GetUserProfile.php",
                &[("u", user)],
                key,
                MAX_ANSWER_BYTES,
            )
            .await?;
        // A wrong key or unknown user answers without a profile.
        match serde_json::from_slice::<RaProfile>(&bytes) {
            Ok(RaProfile { user: Some(name) }) if !name.trim().is_empty() => Ok(()),
            _ => Err(failure("credentials_rejected")),
        }
    }

    /// The games of one system that have achievements, with the ROM hashes each accepts. Kept raw (the
    /// caller caches it).
    pub async fn game_list(&self, console_id: i64, key: &str) -> Result<Vec<u8>, ProviderError> {
        let console = console_id.to_string();
        let bytes = self
            .get(
                "API_GetGameList.php",
                &[("i", console.as_str()), ("f", "1"), ("h", "1")],
                key,
                MAX_LIST_BYTES,
            )
            .await?;
        parse_list(&bytes).map(|_| bytes)
    }

    pub async fn progress(
        &self,
        game_id: i64,
        user: &str,
        key: &str,
    ) -> Result<RaProgress, ProviderError> {
        let game = game_id.to_string();
        let bytes = self
            .get(
                "API_GetGameInfoAndUserProgress.php",
                &[("g", game.as_str()), ("u", user), ("a", "1")],
                key,
                MAX_ANSWER_BYTES,
            )
            .await?;
        serde_json::from_slice(&bytes).map_err(|_| failure("invalid_response"))
    }
}

pub fn parse_list(bytes: &[u8]) -> Result<Vec<RaListGame>, ProviderError> {
    serde_json::from_slice(bytes).map_err(|_| failure("invalid_response"))
}

/// RetroAchievements' dates ("2016-03-12 17:47:29", UTC) as Unix milliseconds.
pub fn parse_date(text: &str) -> Option<i64> {
    let text = text.trim();
    let (date, time) = text.split_once(' ').or_else(|| text.split_once('T'))?;
    let mut date = date.split('-').map(|part| part.parse::<i64>().ok());
    let (year, month, day) = (date.next()??, date.next()??, date.next()??);
    let mut time = time
        .trim_end_matches('Z')
        .split(['+'])
        .next()?
        .split(':')
        .map(|part| part.parse::<i64>().ok());
    let (hour, minute, second) = (
        time.next()??,
        time.next()??,
        time.next().flatten().unwrap_or(0),
    );
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    // Days from 1970-01-01 (proleptic Gregorian).
    let (y, m) = if month <= 2 {
        (year - 1, month + 9)
    } else {
        (year, month - 3)
    };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * m + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_dates_as_utc() {
        assert_eq!(parse_date("1970-01-01 00:00:00"), Some(0));
        assert_eq!(parse_date("2016-03-12 17:47:29"), Some(1_457_804_849_000));
        assert_eq!(
            parse_date("2024-04-23T21:28:49+00:00"),
            Some(1_713_907_729_000)
        );
        assert_eq!(parse_date("nonsense"), None);
    }

    #[test]
    fn reads_a_game_list_with_hashes() {
        let list = parse_list(
            br#"[{"Title":"Test","ID":5,"ConsoleID":3,"NumAchievements":12,"Hashes":["0123456789abcdef0123456789abcdef"]}]"#,
        )
        .unwrap();
        assert_eq!(list[0].id, 5);
        assert_eq!(list[0].hashes.len(), 1);
    }
}
