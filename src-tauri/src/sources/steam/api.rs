use std::{collections::BTreeMap, time::Duration};

use async_trait::async_trait;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::domain::{OwnershipState, ScanObservation, SourceGameRef, SourceInstanceId};

use super::is_valid_steam_id;

const OWNED_GAMES_ENDPOINT: &str = "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_ATTEMPTS: u8 = 3;
const INITIAL_BACKOFF: Duration = Duration::from_millis(200);
const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone)]
pub struct SteamOwnedGamesClient {
    client: Client,
    endpoint: String,
    max_attempts: u8,
    initial_backoff: Duration,
}

#[async_trait]
pub trait SteamOwnershipProvider: Send + Sync {
    async fn fetch(
        &self,
        source_instance_id: &SourceInstanceId,
        steam_id: &str,
        api_key: &str,
    ) -> Result<Vec<ScanObservation>, SteamApiError>;
}

impl SteamOwnedGamesClient {
    pub fn new() -> Result<Self, SteamApiError> {
        Self::configured(
            OWNED_GAMES_ENDPOINT,
            REQUEST_TIMEOUT,
            MAX_ATTEMPTS,
            INITIAL_BACKOFF,
        )
    }

    pub async fn fetch(
        &self,
        source_instance_id: &SourceInstanceId,
        steam_id: &str,
        api_key: &str,
    ) -> Result<Vec<ScanObservation>, SteamApiError> {
        if !is_valid_steam_id(steam_id) {
            return Err(SteamApiError::InvalidSteamId);
        }
        if api_key.is_empty() {
            return Err(SteamApiError::Authentication);
        }

        let input = serde_json::to_string(&OwnedGamesInput {
            steamid: steam_id
                .parse()
                .map_err(|_| SteamApiError::InvalidSteamId)?,
            include_appinfo: true,
            include_played_free_games: true,
        })
        .map_err(|_| SteamApiError::MalformedResponse)?;
        let form = [("key", api_key), ("format", "json"), ("input_json", &input)];

        for attempt in 0..self.max_attempts {
            let response = self.client.post(&self.endpoint).form(&form).send().await;
            let mut response = match response {
                Ok(response) => response,
                Err(error) if error.is_timeout() => {
                    if self.retry(attempt).await {
                        continue;
                    }
                    return Err(SteamApiError::Timeout);
                }
                Err(_) => {
                    if self.retry(attempt).await {
                        continue;
                    }
                    return Err(SteamApiError::Transport);
                }
            };

            let status = response.status();
            if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                return Err(SteamApiError::Authentication);
            }
            if status == StatusCode::TOO_MANY_REQUESTS {
                tracing::warn!(
                    event = "steam_api_rate_limited",
                    attempt = attempt + 1,
                    "Steam ownership request was rate limited"
                );
                if self.retry(attempt).await {
                    continue;
                }
                return Err(SteamApiError::RateLimited);
            }
            if status.is_server_error() {
                tracing::warn!(
                    event = "steam_api_server_error",
                    attempt = attempt + 1,
                    status = status.as_u16(),
                    "Steam ownership service returned a server error"
                );
                if self.retry(attempt).await {
                    continue;
                }
                return Err(SteamApiError::Server {
                    status: status.as_u16(),
                });
            }
            if !status.is_success() {
                return Err(SteamApiError::Rejected {
                    status: status.as_u16(),
                });
            }
            if response
                .content_length()
                .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
            {
                return Err(SteamApiError::ResponseTooLarge);
            }

            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|error| {
                if error.is_timeout() {
                    SteamApiError::Timeout
                } else {
                    SteamApiError::Transport
                }
            })? {
                if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                    return Err(SteamApiError::ResponseTooLarge);
                }
                body.extend_from_slice(&chunk);
            }
            return parse_response(source_instance_id, &body);
        }

        Err(SteamApiError::Transport)
    }

    async fn retry(&self, completed_attempt: u8) -> bool {
        if completed_attempt + 1 >= self.max_attempts {
            return false;
        }
        let multiplier = 1_u32 << u32::from(completed_attempt.min(4));
        tokio::time::sleep(self.initial_backoff.saturating_mul(multiplier)).await;
        true
    }

    fn configured(
        endpoint: &str,
        timeout: Duration,
        max_attempts: u8,
        initial_backoff: Duration,
    ) -> Result<Self, SteamApiError> {
        if max_attempts == 0 {
            return Err(SteamApiError::InvalidClientConfiguration);
        }
        let client = Client::builder()
            .connect_timeout(CONNECT_TIMEOUT.min(timeout))
            .timeout(timeout)
            .user_agent("SHADOW-HUB/0.1")
            .build()
            .map_err(|_| SteamApiError::InvalidClientConfiguration)?;
        Ok(Self {
            client,
            endpoint: endpoint.to_owned(),
            max_attempts,
            initial_backoff,
        })
    }
}

#[async_trait]
impl SteamOwnershipProvider for SteamOwnedGamesClient {
    async fn fetch(
        &self,
        source_instance_id: &SourceInstanceId,
        steam_id: &str,
        api_key: &str,
    ) -> Result<Vec<ScanObservation>, SteamApiError> {
        SteamOwnedGamesClient::fetch(self, source_instance_id, steam_id, api_key).await
    }
}

impl Default for SteamOwnedGamesClient {
    fn default() -> Self {
        Self::new().expect("the static Steam HTTP client configuration is valid")
    }
}

#[derive(Serialize)]
struct OwnedGamesInput {
    steamid: u64,
    include_appinfo: bool,
    include_played_free_games: bool,
}

#[derive(Deserialize)]
struct OwnedGamesEnvelope {
    response: OwnedGamesResponse,
}

#[derive(Deserialize)]
struct OwnedGamesResponse {
    game_count: Option<u64>,
    games: Option<Vec<OwnedGame>>,
}

#[derive(Deserialize)]
struct OwnedGame {
    appid: u32,
    name: String,
    #[serde(default)]
    playtime_forever: Option<u64>,
}

fn parse_response(
    source_instance_id: &SourceInstanceId,
    body: &[u8],
) -> Result<Vec<ScanObservation>, SteamApiError> {
    let envelope: OwnedGamesEnvelope =
        serde_json::from_slice(body).map_err(|_| SteamApiError::MalformedResponse)?;
    let games = match envelope.response.games {
        Some(games) => games,
        None if envelope.response.game_count == Some(0) => Vec::new(),
        None => return Err(SteamApiError::InaccessibleLibrary),
    };

    let mut unique = BTreeMap::new();
    for game in games {
        let title = game.name.trim();
        if game.appid == 0 || title.is_empty() {
            return Err(SteamApiError::MalformedResponse);
        }
        let reported = match game.playtime_forever {
            Some(minutes) => Some(
                minutes
                    .checked_mul(60_000)
                    .and_then(|ms| i64::try_from(ms).ok())
                    .filter(|ms| *ms <= crate::persistence::playtime::MAX_PLAYTIME_MS)
                    .ok_or(SteamApiError::MalformedResponse)?,
            ),
            None => None,
        };
        unique
            .entry(game.appid)
            .or_insert_with(|| (title.to_owned(), reported));
    }

    Ok(unique
        .into_iter()
        .map(|(app_id, (title, reported))| ScanObservation {
            reported_playtime_ms: reported,
            reported_last_played_at: None,
            identifiers: vec![crate::domain::ExternalIdentifier {
                namespace: "steam:appid".into(),
                value: app_id.to_string(),
            }],
            game: SourceGameRef {
                source_instance_id: source_instance_id.clone(),
                source_game_id: app_id.to_string(),
            },
            title: Some(title),
            ownership: OwnershipState::Owned,
            installations: Vec::new(),
        })
        .collect())
}

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum SteamApiError {
    #[error("SteamID is invalid")]
    InvalidSteamId,
    #[error("Steam rejected the configured credentials")]
    Authentication,
    #[error("the Steam library is private or inaccessible")]
    InaccessibleLibrary,
    #[error("Steam rate limited the ownership request")]
    RateLimited,
    #[error("the Steam ownership request timed out")]
    Timeout,
    #[error("the Steam ownership response was malformed")]
    MalformedResponse,
    #[error("Steam returned a server error ({status})")]
    Server { status: u16 },
    #[error("Steam rejected the ownership request ({status})")]
    Rejected { status: u16 },
    #[error("the Steam ownership service could not be reached")]
    Transport,
    #[error("the Steam ownership response exceeded the safety limit")]
    ResponseTooLarge,
    #[error("the Steam HTTP client configuration is invalid")]
    InvalidClientConfiguration,
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
        thread,
    };

    use super::*;

    const STEAM_ID: &str = "76561198000000000";
    const API_KEY: &str = "test-api-key-never-log";

    #[tokio::test]
    async fn normal_owned_and_played_free_games_become_generic_observations() {
        let server = MockServer::start(vec![MockResponse::json(
            200,
            r#"{"response":{"game_count":2,"games":[
                {"appid":440,"name":"Team Fortress 2","playtime_forever":5},
                {"appid":570,"name":"Dota 2","unknown_future_field":true}
            ]}}"#,
        )]);
        let observations = server
            .client(1)
            .fetch(&source(), STEAM_ID, API_KEY)
            .await
            .unwrap();

        assert_eq!(observations.len(), 2);
        assert_eq!(observations[0].game.source_game_id, "440");
        assert_eq!(observations[0].ownership, OwnershipState::Owned);
        assert!(observations[0].installations.is_empty());
        assert_eq!(observations[0].reported_playtime_ms, Some(300_000));
        assert_eq!(observations[1].reported_playtime_ms, None);
        let request = server.requests().remove(0);
        let request_line = request.lines().next().unwrap();
        assert!(!request_line.contains(API_KEY));
        assert!(request.contains(API_KEY));
        assert!(request.contains("include_played_free_games%22%3Atrue"));
    }

    #[tokio::test]
    async fn valid_empty_library_is_distinct_from_private_library() {
        let empty = MockServer::start(vec![MockResponse::json(
            200,
            r#"{"response":{"game_count":0}}"#,
        )]);
        assert!(empty
            .client(1)
            .fetch(&source(), STEAM_ID, API_KEY)
            .await
            .unwrap()
            .is_empty());

        let private = MockServer::start(vec![MockResponse::json(200, r#"{"response":{}}"#)]);
        assert_eq!(
            private.client(1).fetch(&source(), STEAM_ID, API_KEY).await,
            Err(SteamApiError::InaccessibleLibrary)
        );
    }

    #[tokio::test]
    async fn authentication_failure_is_distinct() {
        let server = MockServer::start(vec![MockResponse::json(403, "{}")]);
        assert_eq!(
            server.client(1).fetch(&source(), STEAM_ID, API_KEY).await,
            Err(SteamApiError::Authentication)
        );
    }

    #[tokio::test]
    async fn rate_limit_and_server_failures_retry_only_within_the_bound() {
        let rate_limited = MockServer::start(vec![
            MockResponse::json(429, "{}"),
            MockResponse::json(200, r#"{"response":{"game_count":0}}"#),
        ]);
        assert!(rate_limited
            .client(2)
            .fetch(&source(), STEAM_ID, API_KEY)
            .await
            .unwrap()
            .is_empty());
        assert_eq!(rate_limited.requests().len(), 2);

        let server_error = MockServer::start(vec![
            MockResponse::json(503, "{}"),
            MockResponse::json(200, r#"{"response":{"game_count":0,"games":[]}}"#),
        ]);
        assert!(server_error
            .client(2)
            .fetch(&source(), STEAM_ID, API_KEY)
            .await
            .unwrap()
            .is_empty());
        assert_eq!(server_error.requests().len(), 2);
    }

    #[tokio::test]
    async fn terminal_rate_limit_and_server_failure_keep_distinct_errors() {
        let rate = MockServer::start(vec![MockResponse::json(429, "{}")]);
        assert_eq!(
            rate.client(1).fetch(&source(), STEAM_ID, API_KEY).await,
            Err(SteamApiError::RateLimited)
        );
        let server = MockServer::start(vec![MockResponse::json(500, "{}")]);
        assert_eq!(
            server.client(1).fetch(&source(), STEAM_ID, API_KEY).await,
            Err(SteamApiError::Server { status: 500 })
        );
    }

    #[tokio::test]
    async fn timeout_is_bounded_and_distinct() {
        let server = MockServer::start(vec![MockResponse {
            status: 200,
            body: r#"{"response":{"game_count":0}}"#.into(),
            delay: Duration::from_millis(150),
        }]);
        let client = SteamOwnedGamesClient::configured(
            &server.endpoint,
            Duration::from_millis(30),
            1,
            Duration::ZERO,
        )
        .unwrap();
        assert_eq!(
            client.fetch(&source(), STEAM_ID, API_KEY).await,
            Err(SteamApiError::Timeout)
        );
    }

    #[tokio::test]
    async fn malformed_json_and_invalid_steam_id_are_rejected() {
        let server = MockServer::start(vec![MockResponse::json(200, "not-json")]);
        assert_eq!(
            server.client(1).fetch(&source(), STEAM_ID, API_KEY).await,
            Err(SteamApiError::MalformedResponse)
        );
        assert_eq!(
            SteamOwnedGamesClient::default()
                .fetch(&source(), "123", API_KEY)
                .await,
            Err(SteamApiError::InvalidSteamId)
        );
    }

    fn source() -> SourceInstanceId {
        SourceInstanceId::new("steam-default")
    }

    struct MockResponse {
        status: u16,
        body: String,
        delay: Duration,
    }

    impl MockResponse {
        fn json(status: u16, body: &str) -> Self {
            Self {
                status,
                body: body.into(),
                delay: Duration::ZERO,
            }
        }
    }

    struct MockServer {
        endpoint: String,
        requests: Arc<Mutex<Vec<String>>>,
        worker: Option<thread::JoinHandle<()>>,
    }

    impl MockServer {
        fn start(responses: Vec<MockResponse>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}/owned-games", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let captured = requests.clone();
            let worker = thread::spawn(move || {
                for response in responses {
                    let (mut stream, _) = listener.accept().unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let request = read_request(&mut stream);
                    captured.lock().unwrap().push(request);
                    thread::sleep(response.delay);
                    let reason = match response.status {
                        200 => "OK",
                        403 => "Forbidden",
                        429 => "Too Many Requests",
                        _ => "Server Error",
                    };
                    let reply = format!(
                        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        response.status,
                        reason,
                        response.body.len(),
                        response.body
                    );
                    let _ = stream.write_all(reply.as_bytes());
                }
            });
            Self {
                endpoint,
                requests,
                worker: Some(worker),
            }
        }

        fn client(&self, attempts: u8) -> SteamOwnedGamesClient {
            SteamOwnedGamesClient::configured(
                &self.endpoint,
                Duration::from_secs(2),
                attempts,
                Duration::ZERO,
            )
            .unwrap()
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            if let Some(worker) = self.worker.take() {
                worker.join().unwrap();
            }
        }
    }

    fn read_request(stream: &mut impl Read) -> String {
        let mut bytes = Vec::new();
        let mut buffer = [0_u8; 1024];
        let mut expected_length = None;
        loop {
            let read = stream.read(&mut buffer).unwrap();
            if read == 0 {
                break;
            }
            bytes.extend_from_slice(&buffer[..read]);
            if expected_length.is_none() {
                if let Some(header_end) = bytes.windows(4).position(|window| window == b"\r\n\r\n")
                {
                    let headers = String::from_utf8_lossy(&bytes[..header_end]);
                    let content_length = headers
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length: ")
                                .map(str::to_owned)
                        })
                        .and_then(|value| value.parse::<usize>().ok())
                        .unwrap_or(0);
                    expected_length = Some(header_end + 4 + content_length);
                }
            }
            if expected_length.is_some_and(|length| bytes.len() >= length) {
                break;
            }
        }
        String::from_utf8(bytes).unwrap()
    }
}
