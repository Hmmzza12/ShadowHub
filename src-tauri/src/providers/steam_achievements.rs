use std::{collections::BTreeMap, sync::Arc, time::SystemTime};

use async_trait::async_trait;
use serde::Deserialize;

use crate::{
    application::{SteamCredentialStatus, SteamSettingsService},
    domain::{
        Achievement, AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult,
        AchievementSnapshot, AchievementUnlockState, Availability, GameIdentity, ProviderError,
        ProviderId,
    },
    plugins::AchievementProvider,
};

use super::{failure, http::ProviderHttp};

pub const PROVIDER_ID: &str = "steam-achievements";
const STEAM_SOURCE_ID: &str = "steam-default";
const SCHEMA_ENDPOINT: &str = "https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/";
const PLAYER_ENDPOINT: &str =
    "https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v1/";
const GLOBAL_ENDPOINT: &str =
    "https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/";
const MAX_ACHIEVEMENTS: usize = 10_000;
/// Steam answered for the game but would not share this account's unlocks (a private profile).
pub const PRIVATE_REASON: &str =
    "Your Steam profile's game details are private, so Steam didn't share your unlocks.";
/// Steam has no unlocks for this account and game: not owned there, or no stats yet.
pub const NOT_OWNED_REASON: &str =
    "Steam didn't list this game on your account, so your unlocks can't be read from Steam.";
const UNREACHED_REASON: &str = "Steam player achievements could not be refreshed.";

#[async_trait]
trait SteamAchievementApi: Send + Sync {
    async fn fetch(
        &self,
        app_id: u32,
        steam_id: &str,
        api_key: &str,
    ) -> Result<AchievementRefreshResult, ProviderError>;
}

struct SteamWebAchievementClient {
    http: ProviderHttp,
    schema_endpoint: String,
    player_endpoint: String,
    global_endpoint: String,
    /// Steam's language name (as the local files use it), so both providers show the same text.
    language: String,
}

impl SteamWebAchievementClient {
    fn new(language: &str) -> Result<Self, ProviderError> {
        Ok(Self {
            http: ProviderHttp::new()?,
            schema_endpoint: SCHEMA_ENDPOINT.into(),
            player_endpoint: PLAYER_ENDPOINT.into(),
            global_endpoint: GLOBAL_ENDPOINT.into(),
            language: language.to_owned(),
        })
    }

    #[cfg(test)]
    fn endpoints(schema: String, player: String, global: String) -> Result<Self, ProviderError> {
        Ok(Self {
            http: ProviderHttp::new()?,
            schema_endpoint: schema,
            player_endpoint: player,
            global_endpoint: global,
            language: "english".into(),
        })
    }
}

#[async_trait]
impl SteamAchievementApi for SteamWebAchievementClient {
    async fn fetch(
        &self,
        app_id: u32,
        steam_id: &str,
        api_key: &str,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        let schema: SchemaEnvelope = self
            .http
            .json(
                self.http
                    .client
                    .get(endpoint_url(
                        &self.schema_endpoint,
                        &[("appid", app_id.to_string()), ("l", self.language.clone())],
                    )?)
                    .header("x-webapi-key", api_key),
            )
            .await?;

        let definitions = schema_definitions(schema)?;
        let mut incomplete = Vec::new();
        let player = self
            .http
            .json::<PlayerEnvelope>(
                self.http
                    .client
                    .get(endpoint_url(
                        &self.player_endpoint,
                        &[
                            ("steamid", steam_id.to_owned()),
                            ("appid", app_id.to_string()),
                            ("l", self.language.clone()),
                        ],
                    )?)
                    .header("x-webapi-key", api_key),
            )
            .await;
        let observations = match player {
            Ok(player) if player.playerstats.success => player_observations(player)?,
            Ok(player) => {
                // Steam says why in plain words: a private profile, or no stats for this account.
                let error = player.playerstats.error.unwrap_or_default().to_lowercase();
                incomplete.push(if error.contains("public") || error.contains("private") {
                    PRIVATE_REASON
                } else {
                    NOT_OWNED_REASON
                });
                Vec::new()
            }
            // The key worked for the list just now, so a refusal here is the profile, not the key.
            Err(ProviderError::Safe {
                code: "credentials_rejected",
            }) => {
                incomplete.push(PRIVATE_REASON);
                Vec::new()
            }
            Err(ProviderError::Safe {
                code: "request_rejected" | "not_found",
            }) => {
                incomplete.push(NOT_OWNED_REASON);
                Vec::new()
            }
            Err(
                error @ ProviderError::Safe {
                    code: "rate_limited",
                },
            ) => return Err(error),
            Err(_) => {
                incomplete.push(UNREACHED_REASON);
                Vec::new()
            }
        };

        let global = self
            .http
            .json::<GlobalEnvelope>(self.http.client.get(endpoint_url(
                &self.global_endpoint,
                &[("gameid", app_id.to_string())],
            )?))
            .await;
        let rarity = match global {
            Ok(global) => global_percentages(global)?,
            Err(_) => {
                incomplete.push("Steam global rarity could not be refreshed.");
                BTreeMap::new()
            }
        };
        let definitions = definitions
            .into_iter()
            .map(|mut definition| {
                definition.global_percent = rarity.get(&definition.id).copied();
                definition
            })
            .collect();
        let snapshot = AchievementSnapshot {
            definitions,
            observations,
            observed_at: now_ms()?,
        };
        if incomplete.is_empty() {
            Ok(AchievementRefreshResult::Complete(snapshot))
        } else {
            Ok(AchievementRefreshResult::Incomplete {
                snapshot,
                reason: incomplete.join(" "),
            })
        }
    }
}

pub struct SteamAchievementProvider {
    id: ProviderId,
    settings: SteamSettingsService,
    api: Arc<dyn SteamAchievementApi>,
}

impl SteamAchievementProvider {
    /// `language` is Steam's name for the person's language (`infrastructure::region::user_steam_language`).
    pub fn new(settings: SteamSettingsService, language: &str) -> Result<Self, ProviderError> {
        Ok(Self {
            id: PROVIDER_ID.into(),
            settings,
            api: Arc::new(SteamWebAchievementClient::new(language)?),
        })
    }

    #[cfg(test)]
    fn with_api(settings: SteamSettingsService, api: Arc<dyn SteamAchievementApi>) -> Self {
        Self {
            id: PROVIDER_ID.into(),
            settings,
            api,
        }
    }

    fn app_id(game: &GameIdentity) -> Option<u32> {
        // Any Steam library source, else a Store match (resolved by the achievement store).
        if let Some(app) = game.steam_app {
            return Some(app.app_id);
        }
        let matches: Vec<_> = game
            .sources
            .iter()
            .filter(|source| source.source_instance_id.as_str() == STEAM_SOURCE_ID)
            .filter_map(|source| source.source_game_id.parse::<u32>().ok())
            .collect();
        match matches.as_slice() {
            [app_id] if *app_id > 0 => Some(*app_id),
            _ => None,
        }
    }
}

#[async_trait]
impl AchievementProvider for SteamAchievementProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "Steam (with your key)"
    }

    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Official
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(match self.settings.status() {
            SteamCredentialStatus::Configured { .. } => Availability::Available,
            SteamCredentialStatus::Unconfigured => Availability::RequiresConfiguration {
                missing_fields: vec!["steam_id".into(), "api_key".into()],
            },
            SteamCredentialStatus::Unavailable { message } => Availability::Unavailable {
                reason: message.into(),
            },
        })
    }

    fn tick_scope(&self) -> &str {
        ""
    }
    fn badge(&self) -> &str {
        "STEAM"
    }
    fn supports(&self, game: &GameIdentity) -> bool {
        Self::app_id(game).is_some()
    }

    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        let context = AchievementRefreshContext::new(Default::default());
        Ok(match self.refresh(game, &context).await? {
            AchievementRefreshResult::Complete(snapshot) => {
                AchievementFetchResult::Complete(legacy_achievements(snapshot))
            }
            AchievementRefreshResult::Incomplete { snapshot, reason } => {
                AchievementFetchResult::Incomplete {
                    achievements: legacy_achievements(snapshot),
                    reason,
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
        let app_id = Self::app_id(game).ok_or(failure("unsupported_game"))?;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        let credentials = self
            .settings
            .credentials()
            .map_err(|_| failure("credential_store_unavailable"))?
            .ok_or(failure("credentials_missing"))?;
        let result = self
            .api
            .fetch(app_id, credentials.steam_id(), credentials.api_key())
            .await?;
        if context.is_cancelled() {
            return Err(failure("cancelled"));
        }
        Ok(result)
    }
}

fn legacy_achievements(snapshot: AchievementSnapshot) -> Vec<Achievement> {
    let states: BTreeMap<_, _> = snapshot
        .observations
        .into_iter()
        .map(|observation| (observation.id, observation.state))
        .collect();
    snapshot
        .definitions
        .into_iter()
        .map(|definition| Achievement {
            unlocked: states.get(&definition.id) == Some(&AchievementUnlockState::Unlocked),
            provider_achievement_id: definition.id,
            name: definition.display_name,
        })
        .collect()
}

fn endpoint_url(
    endpoint: &str,
    parameters: &[(&str, String)],
) -> Result<reqwest::Url, ProviderError> {
    let mut url = reqwest::Url::parse(endpoint).map_err(|_| failure("http_setup"))?;
    url.query_pairs_mut()
        .extend_pairs(parameters.iter().map(|(key, value)| (*key, value.as_str())));
    Ok(url)
}

fn now_ms() -> Result<i64, ProviderError> {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .ok_or(failure("clock_invalid"))
}

#[derive(Deserialize)]
struct SchemaEnvelope {
    game: Option<SchemaGame>,
}
#[derive(Deserialize)]
struct SchemaGame {
    #[serde(rename = "availableGameStats")]
    available_game_stats: Option<SchemaStats>,
}
#[derive(Deserialize)]
struct SchemaStats {
    achievements: Option<Vec<SchemaAchievement>>,
}
#[derive(Deserialize)]
struct SchemaAchievement {
    name: String,
    #[serde(rename = "displayName")]
    display_name: String,
    description: Option<String>,
    #[serde(default)]
    hidden: u8,
    icon: Option<String>,
    icongray: Option<String>,
}
#[derive(Deserialize)]
struct PlayerEnvelope {
    playerstats: PlayerStats,
}
#[derive(Deserialize)]
struct PlayerStats {
    #[serde(default)]
    success: bool,
    #[serde(default)]
    error: Option<String>,
    achievements: Option<Vec<PlayerAchievement>>,
}
#[derive(Deserialize)]
struct PlayerAchievement {
    apiname: String,
    achieved: u8,
    #[serde(default)]
    unlocktime: u64,
}
#[derive(Deserialize)]
struct GlobalEnvelope {
    achievementpercentages: GlobalPercentages,
}
#[derive(Deserialize)]
struct GlobalPercentages {
    #[serde(default)]
    achievements: Vec<GlobalAchievement>,
}
#[derive(Deserialize)]
struct GlobalAchievement {
    name: String,
    #[serde(deserialize_with = "number_or_text")]
    percent: f64,
}

/// Steam's percentages page writes each figure as text ("49.4"); a plain number is accepted too.
fn number_or_text<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Figure {
        Number(f64),
        Text(String),
    }
    match Figure::deserialize(deserializer)? {
        Figure::Number(value) => Ok(value),
        Figure::Text(text) => text
            .trim()
            .parse()
            .map_err(|_| serde::de::Error::custom("not a number")),
    }
}

/// The one Steam app a game is (the default Steam source, exactly one), for the other Steam provider.
/// Where Steam's achievement pictures are fetched from. Steam names them on an older host
/// (`steamcdn-a.akamaihd.net`) that serves the same files. The app's own check is not widened: whatever it
/// still refuses (another host, not https) is dropped, so one odd picture never costs the whole list.
const ICON_HOST: &str = "cdn.akamai.steamstatic.com";
const OLD_ICON_HOST: &str = "steamcdn-a.akamaihd.net";
const ICON_PATH: &str = "/steamcommunity/public/images/apps/";

pub(super) fn steam_icon(raw: Option<String>) -> Option<String> {
    let mut url = reqwest::Url::parse(&raw?).ok()?;
    // The game never gave this picture: Steam then sends the folder's address without a file name.
    if url.path().ends_with('/') {
        return None;
    }
    if url.host_str()? == OLD_ICON_HOST && url.path().starts_with(ICON_PATH) {
        url.set_host(Some(ICON_HOST)).ok()?;
    }
    let url = url.to_string();
    crate::persistence::metadata_snapshot::validate_artwork_url(&url)
        .is_ok()
        .then_some(url)
}

/// The text cut to at most this many bytes, at a whole character: what the library can store.
pub(super) fn clip(mut text: String, bytes: usize) -> String {
    if text.len() > bytes {
        let mut end = bytes;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    text
}

pub(super) fn steam_app_id(game: &GameIdentity) -> Option<u32> {
    SteamAchievementProvider::app_id(game)
}

/// Steam's public unlock percentages by achievement name, from the given page.
pub(super) async fn global_percentages_at(
    http: &ProviderHttp,
    url: reqwest::Url,
) -> Result<BTreeMap<String, f64>, ProviderError> {
    let envelope: GlobalEnvelope = http.json(http.client.get(url)).await?;
    global_percentages(envelope)
}

fn valid_id(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 512 && !value.contains('\0')
}

fn schema_definitions(
    envelope: SchemaEnvelope,
) -> Result<Vec<AchievementDefinition>, ProviderError> {
    let rows = envelope
        .game
        .and_then(|game| game.available_game_stats)
        .and_then(|stats| stats.achievements)
        .unwrap_or_default();
    if rows.len() > MAX_ACHIEVEMENTS {
        return Err(failure("response_too_large"));
    }
    let mut seen = BTreeMap::new();
    for row in rows {
        if !valid_id(&row.name)
            || row.display_name.trim().is_empty()
            || row.display_name.len() > 512
            || row
                .description
                .as_ref()
                .is_some_and(|value| value.len() > 4096)
            || row.hidden > 1
        {
            return Err(failure("invalid_response"));
        }
        let id = row.name;
        let definition = AchievementDefinition {
            id: id.clone(),
            display_name: row.display_name,
            description: row.description,
            hidden: row.hidden == 1,
            icon_url: steam_icon(row.icon),
            icon_locked_url: steam_icon(row.icongray),
            global_percent: None,
        };
        if seen.insert(id, definition).is_some() {
            return Err(failure("invalid_response"));
        }
    }
    Ok(seen.into_values().collect())
}

fn player_observations(
    envelope: PlayerEnvelope,
) -> Result<Vec<AchievementObservation>, ProviderError> {
    let rows = envelope.playerstats.achievements.unwrap_or_default();
    if rows.len() > MAX_ACHIEVEMENTS {
        return Err(failure("response_too_large"));
    }
    let mut seen = BTreeMap::new();
    for row in rows {
        if !valid_id(&row.apiname) || row.achieved > 1 {
            return Err(failure("invalid_response"));
        }
        let unlocked_at = if row.achieved == 1 && row.unlocktime > 0 {
            i64::try_from(row.unlocktime)
                .ok()
                .and_then(|value| value.checked_mul(1000))
                .ok_or(failure("invalid_response"))?
                .into()
        } else {
            None
        };
        let observation = AchievementObservation {
            id: row.apiname.clone(),
            state: if row.achieved == 1 {
                AchievementUnlockState::Unlocked
            } else {
                AchievementUnlockState::Locked
            },
            unlocked_at,
            progress: None,
        };
        if seen.insert(row.apiname, observation).is_some() {
            return Err(failure("invalid_response"));
        }
    }
    Ok(seen.into_values().collect())
}

fn global_percentages(envelope: GlobalEnvelope) -> Result<BTreeMap<String, f64>, ProviderError> {
    if envelope.achievementpercentages.achievements.len() > MAX_ACHIEVEMENTS {
        return Err(failure("response_too_large"));
    }
    let mut result = BTreeMap::new();
    for row in envelope.achievementpercentages.achievements {
        if !valid_id(&row.name) || !row.percent.is_finite() || !(0.0..=100.0).contains(&row.percent)
        {
            return Err(failure("invalid_response"));
        }
        if result.insert(row.name, row.percent).is_some() {
            return Err(failure("invalid_response"));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    use crate::infrastructure::credentials::{
        CredentialStore, CredentialStoreError, StoredCredential,
    };

    use super::*;

    #[test]
    fn only_steams_own_pictures_over_https() {
        let icon = |raw: &str| steam_icon(Some(raw.to_owned()));
        let served =
            "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/440/a.jpg";
        assert_eq!(
            icon("https://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/440/a.jpg")
                .as_deref(),
            Some(served)
        );
        assert_eq!(icon(served).as_deref(), Some(served));
        for refused in [
            "https://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/440/",
            "http://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/440/a.jpg",
            "https://steamcdn-a.akamaihd.net/elsewhere/a.jpg",
            "https://steamcdn-b.akamaihd.net/steamcommunity/public/images/apps/440/a.jpg",
            "https://steamcdn-a.akamaihd.net.example/steamcommunity/public/images/apps/440/a.jpg",
            "https://user@steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/440/a.jpg",
            "https://elsewhere.example/a.jpg",
            "nonsense",
        ] {
            assert_eq!(icon(refused), None, "{refused}");
        }
        assert_eq!(clip("éé".into(), 3), "é");
    }

    struct Credentials;
    impl CredentialStore for Credentials {
        fn load(&self, _: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
            Ok(Some(StoredCredential::new("76561198000000000", "secret")))
        }
        fn save(&self, _: &str, _: &StoredCredential) -> Result<(), CredentialStoreError> {
            unreachable!()
        }
        fn remove(&self, _: &str) -> Result<(), CredentialStoreError> {
            unreachable!()
        }
    }

    fn game() -> GameIdentity {
        GameIdentity {
            canonical_id: "game".into(),
            sources: vec![crate::domain::SourceGameRef {
                source_instance_id: STEAM_SOURCE_ID.into(),
                source_game_id: "440".into(),
            }],
            steam_app: None,
            identifiers: vec![],
        }
    }

    fn fixture_server(bodies: Vec<&'static str>) -> (Vec<String>, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let urls = (0..bodies.len())
            .map(|index| format!("http://{address}/{index}"))
            .collect();
        let handle = std::thread::spawn(move || {
            for body in bodies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0; 4096];
                assert!(stream.read(&mut buffer).unwrap() > 0);
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        (urls, handle)
    }

    #[tokio::test]
    async fn official_fixture_maps_hidden_unlock_time_and_rarity_without_exposing_key() {
        let (urls, server) = fixture_server(vec![
            r#"{"game":{"availableGameStats":{"achievements":[{"name":"FIRST","displayName":"First","description":"Win","hidden":1,"icon":"https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/440/a.jpg","icongray":"https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/440/b.jpg"}]}}}"#,
            r#"{"playerstats":{"success":true,"achievements":[{"apiname":"FIRST","achieved":1,"unlocktime":123}]}}"#,
            r#"{"achievementpercentages":{"achievements":[{"name":"FIRST","percent":2.5}]}}"#,
        ]);
        let api =
            SteamWebAchievementClient::endpoints(urls[0].clone(), urls[1].clone(), urls[2].clone())
                .unwrap();
        let provider = SteamAchievementProvider::with_api(
            SteamSettingsService::new(Arc::new(Credentials), "test"),
            Arc::new(api),
        );
        let result = provider
            .refresh(&game(), &AchievementRefreshContext::new(Default::default()))
            .await
            .unwrap();
        server.join().unwrap();
        let AchievementRefreshResult::Complete(snapshot) = result else {
            panic!("complete")
        };
        assert!(snapshot.definitions[0].hidden);
        assert_eq!(snapshot.definitions[0].global_percent, Some(2.5));
        assert_eq!(snapshot.observations[0].unlocked_at, Some(123_000));
    }

    #[test]
    fn unsupported_or_ambiguous_sources_never_index_an_empty_match() {
        let mut identity = game();
        assert_eq!(SteamAchievementProvider::app_id(&identity), Some(440));
        identity.sources.clear();
        assert_eq!(SteamAchievementProvider::app_id(&identity), None);
        identity.sources = game().sources;
        identity.sources[0].source_instance_id = "folder-local".into();
        assert_eq!(SteamAchievementProvider::app_id(&identity), None);
        identity.sources = game().sources;
        identity.sources[0].source_game_id = "not-an-app-id".into();
        assert_eq!(SteamAchievementProvider::app_id(&identity), None);
        identity.sources[0].source_game_id = "0".into();
        assert_eq!(SteamAchievementProvider::app_id(&identity), None);
        identity.sources = game().sources;
        identity.sources.extend(game().sources);
        assert_eq!(SteamAchievementProvider::app_id(&identity), None);
    }

    #[test]
    fn parsers_reject_duplicates_invalid_rarity_and_bad_unlock_state() {
        let duplicate: SchemaEnvelope = serde_json::from_str(r#"{"game":{"availableGameStats":{"achievements":[{"name":"A","displayName":"A"},{"name":"A","displayName":"A"}]}}}"#).unwrap();
        assert!(schema_definitions(duplicate).is_err());
        let bad_player: PlayerEnvelope = serde_json::from_str(
            r#"{"playerstats":{"success":true,"achievements":[{"apiname":"A","achieved":2}]}}"#,
        )
        .unwrap();
        assert!(player_observations(bad_player).is_err());
        let bad_global: GlobalEnvelope = serde_json::from_str(
            r#"{"achievementpercentages":{"achievements":[{"name":"A","percent":101}]}}"#,
        )
        .unwrap();
        assert!(global_percentages(bad_global).is_err());
    }

    #[test]
    fn steams_percentages_written_as_text_are_read() {
        // The live page writes each figure as a string.
        let live: GlobalEnvelope = serde_json::from_str(
            r#"{"achievementpercentages":{"achievements":[{"name":"A","percent":"49.4"},{"name":"B","percent":3}]}}"#,
        )
        .unwrap();
        let rarity = global_percentages(live).unwrap();
        assert_eq!(rarity["A"], 49.4);
        assert_eq!(rarity["B"], 3.0);
        assert!(serde_json::from_str::<GlobalEnvelope>(
            r#"{"achievementpercentages":{"achievements":[{"name":"A","percent":"many"}]}}"#
        )
        .is_err());
    }
}
