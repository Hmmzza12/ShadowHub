//! Steam's public achievement lists without a key of the person's own: SHADOW HUB's Cloud asks Steam with
//! its key and answers with names, descriptions, icons, the hidden mark and the share of players. No
//! account, and only the Steam app number and a language are sent. It can never say what someone unlocked.
//!
//! Only builds that name the Cloud have it (`endpoint`); every other build works as before.
use std::{
    sync::{atomic::AtomicBool, Arc},
    time::SystemTime,
};

use async_trait::async_trait;
use serde::Deserialize;

use super::{
    failure,
    http::ProviderHttp,
    steam_achievements::{clip, steam_app_id, steam_icon},
};
use crate::{
    domain::{
        Achievement, AchievementDefinition, AchievementFetchResult, AchievementProviderKind,
        AchievementRefreshContext, AchievementRefreshResult, AchievementSnapshot, Availability,
        GameIdentity, ProviderError, ProviderId,
    },
    plugins::AchievementProvider,
};

pub const PROVIDER_ID: &str = "steam-public-list";
/// For a game in the person's Steam library the list alone says nothing about their unlocks.
const LIST_ONLY: &str =
    "This is Steam's public list. Start the game once, or add your Steam key in Settings, to read your own unlocks.";
/// The server is at a limit (its own, or its host's for the day) or resting. Lists already on this PC stay.
const BUSY: &str =
    "This achievement list isn't available right now. Nothing is wrong with your game. Try again later.";
const UNREACHED: &str =
    "The achievement list could not be loaded. Check your connection and try again.";

/// The Cloud this build asks: set when it is built (`VITE_CLOUD_ENDPOINT`, the same setting the sign-in
/// form starts from). While developing, the environment can name another one.
pub fn endpoint() -> Option<String> {
    let built = option_env!("VITE_CLOUD_ENDPOINT").map(str::to_owned);
    let named = if cfg!(debug_assertions) {
        std::env::var("VITE_CLOUD_ENDPOINT").ok().or(built)
    } else {
        built
    };
    named.filter(|value| !value.trim().is_empty())
}

pub struct SteamPublicListProvider {
    id: ProviderId,
    http: ProviderHttp,
    base: reqwest::Url,
    language: String,
}

impl SteamPublicListProvider {
    /// Refuses any address the Cloud connection itself would refuse (https, or this PC while developing).
    pub fn new(endpoint: &str, language: &str) -> Result<Self, ProviderError> {
        crate::cloud::transport::Remote::new(endpoint, Arc::new(AtomicBool::new(false)))
            .map_err(|_| failure("http_setup"))?;
        Ok(Self {
            id: PROVIDER_ID.into(),
            http: ProviderHttp::new()?,
            base: reqwest::Url::parse(endpoint).map_err(|_| failure("http_setup"))?,
            language: language.to_owned(),
        })
    }

    fn url(&self, app_id: u32) -> Result<reqwest::Url, ProviderError> {
        let mut url = self
            .base
            .join(&format!("/v1/achievements/schema/{app_id}"))
            .map_err(|_| failure("http_setup"))?;
        url.query_pairs_mut().append_pair("l", &self.language);
        Ok(url)
    }

    /// One app's public list (names, descriptions, icons, the share of players), for a list on this PC that
    /// only knows what is unlocked. None while the Cloud is busy or can't be reached.
    pub(crate) async fn definitions_for(
        &self,
        app_id: u32,
    ) -> Result<Option<Vec<AchievementDefinition>>, ProviderError> {
        if self.http.is_busy() {
            return Ok(None);
        }
        match self
            .http
            .json::<PublicList>(self.http.client.get(self.url(app_id)?))
            .await
        {
            Ok(list) => definitions(list, app_id).map(Some),
            Err(ProviderError::Safe { .. }) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[derive(Deserialize)]
struct PublicList {
    app_id: u32,
    achievements: Vec<PublicAchievement>,
}
#[derive(Deserialize)]
struct PublicAchievement {
    id: String,
    name: String,
    description: Option<String>,
    #[serde(default)]
    hidden: bool,
    icon: Option<String>,
    icon_locked: Option<String>,
    percent: Option<f64>,
}

fn definitions(list: PublicList, app_id: u32) -> Result<Vec<AchievementDefinition>, ProviderError> {
    let mut seen = std::collections::BTreeSet::new();
    let sound = list.app_id == app_id
        && list.achievements.len() <= 10_000
        && list.achievements.iter().all(|row| {
            !row.id.trim().is_empty()
                && row.id.len() <= 512
                && !row.id.contains('\0')
                && !row.name.trim().is_empty()
                && row.name.len() <= 2048
                && row.description.as_ref().is_none_or(|d| d.len() <= 16_384)
                && row.percent.is_none_or(|p| (0.0..=100.0).contains(&p))
                && seen.insert(row.id.clone())
        });
    if !sound {
        return Err(failure("invalid_response"));
    }
    Ok(list
        .achievements
        .into_iter()
        .map(|row| AchievementDefinition {
            id: row.id,
            display_name: clip(row.name, 512),
            description: row.description.map(|text| clip(text, 4096)),
            hidden: row.hidden,
            icon_url: steam_icon(row.icon),
            icon_locked_url: steam_icon(row.icon_locked),
            global_percent: row.percent,
        })
        .collect())
}

#[async_trait]
impl AchievementProvider for SteamPublicListProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "Steam (public list)"
    }

    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Official
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Availability::Available)
    }

    fn tick_scope(&self) -> &str {
        ""
    }
    fn badge(&self) -> &str {
        "STEAM"
    }
    fn supports(&self, game: &GameIdentity) -> bool {
        steam_app_id(game).is_some()
    }

    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        let context = AchievementRefreshContext::new(Default::default());
        Ok(match self.refresh(game, &context).await? {
            AchievementRefreshResult::Complete(snapshot)
            | AchievementRefreshResult::Incomplete { snapshot, .. } => {
                AchievementFetchResult::Incomplete {
                    achievements: snapshot
                        .definitions
                        .into_iter()
                        .map(|definition| Achievement {
                            unlocked: false,
                            provider_achievement_id: definition.id,
                            name: definition.display_name,
                        })
                        .collect(),
                    reason: LIST_ONLY.into(),
                }
            }
            AchievementRefreshResult::Unavailable { reason } => {
                AchievementFetchResult::Unavailable { reason }
            }
            AchievementRefreshResult::Unsupported => AchievementFetchResult::Unsupported,
        })
    }

    async fn refresh(
        &self,
        game: &GameIdentity,
        context: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        let app_id = steam_app_id(game).ok_or(failure("unsupported_game"))?;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        // The Cloud said how long to wait: until then no game asks, not only the one that was refused.
        if self.http.is_busy() {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: BUSY.into(),
            });
        }
        let answer = self
            .http
            .json::<PublicList>(self.http.client.get(self.url(app_id)?))
            .await;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        let list = match answer {
            Ok(list) => definitions(list, app_id)?,
            Err(ProviderError::Safe { code }) => {
                tracing::info!(
                    event = "public_achievement_list_unavailable",
                    app_id,
                    code,
                    "The public achievement list could not be loaded"
                );
                return Ok(AchievementRefreshResult::Unavailable {
                    reason: if code == "network_unavailable" {
                        UNREACHED
                    } else {
                        BUSY
                    }
                    .into(),
                });
            }
            Err(error) => return Err(error),
        };
        let snapshot = AchievementSnapshot {
            definitions: list,
            observations: Vec::new(),
            observed_at: SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .ok()
                .and_then(|value| i64::try_from(value.as_millis()).ok())
                .ok_or(failure("clock_invalid"))?,
        };
        let owned = game.steam_app.is_none_or(|app| app.in_library);
        Ok(if owned && !snapshot.definitions.is_empty() {
            AchievementRefreshResult::Incomplete {
                snapshot,
                reason: LIST_ONLY.into(),
            }
        } else {
            AchievementRefreshResult::Complete(snapshot)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::SteamApp;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    /// Answers one request with this, and returns the head it was asked with.
    fn cloud(
        status: &'static str,
        body: &'static str,
    ) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/", listener.local_addr().unwrap());
        let asked = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0; 4096];
            let read = stream.read(&mut buffer).unwrap();
            write!(stream, "HTTP/1.1 {status}\r\nRetry-After: 900\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            String::from_utf8_lossy(&buffer[..read]).into_owned()
        });
        (base, asked)
    }
    fn game(in_library: bool) -> GameIdentity {
        GameIdentity {
            canonical_id: "my-private-game-id".into(),
            sources: vec![],
            steam_app: Some(SteamApp {
                app_id: 440,
                in_library,
            }),
            identifiers: vec![],
        }
    }
    const LIST: &str = r#"{"app_id":440,"language":"english","fetched_at":1,"achievements":[{"id":"A","name":"First","description":null,"hidden":true,"icon":"https://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/440/a.jpg","icon_locked":"https://elsewhere.example/b.jpg","percent":2.5}]}"#;

    #[tokio::test]
    async fn a_matched_game_gets_the_list_and_only_the_app_number_is_sent() {
        let (base, asked) = cloud("200 OK", LIST);
        let provider = SteamPublicListProvider::new(&base, "french").unwrap();
        let context = AchievementRefreshContext::new(Default::default());
        let AchievementRefreshResult::Complete(snapshot) =
            provider.refresh(&game(false), &context).await.unwrap()
        else {
            panic!("complete")
        };
        assert_eq!(snapshot.definitions[0].global_percent, Some(2.5));
        assert!(snapshot.definitions[0].hidden && snapshot.observations.is_empty());
        // Steam's own picture host is one the app does not fetch from: the same file on the host it does.
        // A picture from anywhere else is left out, the achievement is kept.
        assert_eq!(
            snapshot.definitions[0].icon_url.as_deref(),
            Some("https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/440/a.jpg")
        );
        assert_eq!(snapshot.definitions[0].icon_locked_url, None);
        let head = asked.join().unwrap().to_lowercase();
        assert!(head.starts_with("get /v1/achievements/schema/440?l=french http/1.1"));
        for private in [
            "authorization",
            "cookie",
            "x-webapi-key",
            "my-private-game-id",
        ] {
            assert!(!head.contains(private), "{private}");
        }
    }

    #[tokio::test]
    async fn a_library_game_is_told_the_list_is_not_its_unlocks() {
        let (base, _asked) = cloud("200 OK", LIST);
        let provider = SteamPublicListProvider::new(&base, "english").unwrap();
        let context = AchievementRefreshContext::new(Default::default());
        assert!(matches!(
            provider.refresh(&game(true), &context).await.unwrap(),
            AchievementRefreshResult::Incomplete { .. }
        ));
    }

    #[tokio::test]
    async fn a_busy_cloud_and_another_games_list_are_never_shown_as_this_game() {
        let context = AchievementRefreshContext::new(Default::default());
        let (base, _asked) = cloud("429 Too Many Requests", r#"{"error":"x"}"#);
        let provider = SteamPublicListProvider::new(&base, "english").unwrap();
        assert_eq!(
            provider.refresh(&game(false), &context).await.unwrap(),
            AchievementRefreshResult::Unavailable {
                reason: BUSY.into()
            }
        );
        // The server above answers once only: another game is told the same without asking anyone.
        let mut other = game(false);
        other.steam_app = Some(SteamApp {
            app_id: 570,
            in_library: false,
        });
        assert_eq!(
            provider.refresh(&other, &context).await.unwrap(),
            AchievementRefreshResult::Unavailable {
                reason: BUSY.into()
            }
        );
        // Whatever a host answers when its day is used up, the words stay calm.
        for status in ["503 Service Unavailable", "403 Forbidden", "404 Not Found"] {
            let (base, _asked) = cloud(status, "<html>error code: 1027</html>");
            let provider = SteamPublicListProvider::new(&base, "english").unwrap();
            assert_eq!(
                provider.refresh(&game(false), &context).await.unwrap(),
                AchievementRefreshResult::Unavailable {
                    reason: BUSY.into()
                },
                "{status}"
            );
        }
        let (base, _asked) = cloud("200 OK", r#"{"app_id":570,"achievements":[]}"#);
        let provider = SteamPublicListProvider::new(&base, "english").unwrap();
        assert!(provider.refresh(&game(false), &context).await.is_err());
    }

    #[test]
    fn only_https_or_this_pc() {
        assert!(SteamPublicListProvider::new("https://cloud.example/", "english").is_ok());
        for bad in [
            "http://cloud.example/",
            "https://user:pass@cloud.example/",
            "ftp://x/",
            "nonsense",
        ] {
            assert!(
                SteamPublicListProvider::new(bad, "english").is_err(),
                "{bad}"
            );
        }
    }
}
