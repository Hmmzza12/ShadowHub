//! IGDB v4 adapter. Provider-specific query syntax and identifiers stay here.
use super::{failure, http::ProviderHttp, numeric_id, settings::ProviderSettings};
use crate::{
    domain::{
        ArtworkCandidate, Availability, ExternalIdentifier, FieldUpdate, MetadataMatch,
        MetadataPatch, ProviderError, ProviderId,
    },
    plugins::MetadataProvider,
};
use async_trait::async_trait;
use serde::Deserialize;
use tokio::{
    sync::Mutex,
    time::{Duration, Instant},
};

const FIELDS:&str="id,name,summary,first_release_date,platforms.name,genres.name,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,franchises.name,rating,rating_count,cover.image_id,screenshots.image_id,external_games.uid,external_games.external_game_source.name,language_supports.language.locale,language_supports.language_support_type.name";
struct Token {
    value: String,
    client_id: String,
    expires: Instant,
    validated: Instant,
    version: u64,
}
pub struct Igdb {
    id: ProviderId,
    settings: ProviderSettings,
    http: ProviderHttp,
    token: Mutex<Option<Token>>,
}
/// Asks Twitch whether a Client ID and secret work, before they are saved (Settings). Ok(false): Twitch
/// refused them; Err: Twitch could not be reached. The secret is sent only to Twitch and never logged.
pub async fn check_keys(client_id: &str, secret: &str) -> Result<bool, ProviderError> {
    let http = ProviderHttp::new()?;
    let result = http
        .json::<TokenResponse>(
            http.client
                .post("https://id.twitch.tv/oauth2/token")
                .form(&[
                    ("client_id", client_id),
                    ("client_secret", secret),
                    ("grant_type", "client_credentials"),
                ]),
        )
        .await;
    match result {
        Ok(response) => Ok(!response.access_token.is_empty()),
        Err(ProviderError::Safe {
            code: "credentials_rejected" | "request_rejected",
        }) => Ok(false),
        Err(error) => Err(error),
    }
}
impl Igdb {
    pub fn new(settings: ProviderSettings) -> Result<Self, ProviderError> {
        Ok(Self {
            id: "igdb".into(),
            settings,
            http: ProviderHttp::new()?,
            token: Mutex::new(None),
        })
    }
    async fn credentials(&self) -> Result<(String, String), ProviderError> {
        let mut cached = self.token.lock().await;
        let version = self.settings.version();
        if let Some(t) = cached.as_mut().filter(|t| {
            t.version == version && t.expires > Instant::now() + Duration::from_secs(60)
        }) {
            if t.validated.elapsed() > Duration::from_secs(3600) {
                let result = self
                    .http
                    .json::<Validation>(
                        self.http
                            .client
                            .get("https://id.twitch.tv/oauth2/validate")
                            .header("Authorization", format!("OAuth {}", t.value)),
                    )
                    .await;
                match result {
                    Ok(v) if v.client_id == t.client_id => t.validated = Instant::now(),
                    _ => {
                        *cached = None;
                        return Err(failure("credentials_rejected"));
                    }
                }
            }
            let t = cached.as_ref().ok_or(failure("credentials_missing"))?;
            return Ok((t.client_id.clone(), t.value.clone()));
        }
        let credential = self.settings.load("igdb")?;
        let response: TokenResponse = self
            .http
            .json(
                self.http
                    .client
                    .post("https://id.twitch.tv/oauth2/token")
                    .form(&[
                        ("client_id", credential.username()),
                        ("client_secret", credential.secret()),
                        ("grant_type", "client_credentials"),
                    ]),
            )
            .await?;
        if response.access_token.is_empty()
            || response.expires_in < 120
            || response.expires_in > 31_536_000
        {
            return Err(failure("invalid_response"));
        }
        let validation: Validation = self
            .http
            .json(
                self.http
                    .client
                    .get("https://id.twitch.tv/oauth2/validate")
                    .header("Authorization", format!("OAuth {}", response.access_token)),
            )
            .await?;
        if validation.client_id != credential.username() {
            return Err(failure("credentials_rejected"));
        }
        let output = (
            credential.username().to_owned(),
            response.access_token.clone(),
        );
        *cached = Some(Token {
            client_id: output.0.clone(),
            value: response.access_token,
            expires: Instant::now() + Duration::from_secs(response.expires_in),
            validated: Instant::now(),
            version,
        });
        Ok(output)
    }
    /// IGDB's time-to-beat averages for one game (seconds), labelled "IGDB" when shown.
    async fn time_to_beat(&self, id: u64) -> Result<Vec<TimeToBeat>, ProviderError> {
        let (client, token) = self.credentials().await?;
        self.http
            .json(
                self.http
                    .client
                    .post("https://api.igdb.com/v4/game_time_to_beats")
                    .header("Client-ID", client)
                    .bearer_auth(token)
                    .body(format!(
                        "fields game_id,hastily,normally,completely; where game_id = {id}; limit 1;"
                    )),
            )
            .await
    }

    async fn games(&self, clause: &str) -> Result<Vec<Game>, ProviderError> {
        let (client, token) = self.credentials().await?;
        let result = self
            .http
            .json(
                self.http
                    .client
                    .post("https://api.igdb.com/v4/games")
                    .header("Client-ID", client)
                    .bearer_auth(token)
                    .body(format!("fields {FIELDS}; {clause} limit 20;")),
            )
            .await;
        if matches!(
            result,
            Err(ProviderError::Safe {
                code: "credentials_rejected"
            })
        ) {
            *self.token.lock().await = None;
        }
        result
    }
}
#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
}
#[derive(Deserialize)]
struct Validation {
    client_id: String,
}
#[derive(Clone, Deserialize)]
struct Named {
    name: String,
}
#[derive(Clone, Deserialize)]
struct Image {
    image_id: String,
}
#[derive(Clone, Deserialize)]
struct Company {
    company: Named,
    developer: Option<bool>,
    publisher: Option<bool>,
}
#[derive(Clone, Deserialize)]
struct External {
    uid: String,
    external_game_source: Option<Named>,
}
#[derive(Clone, Deserialize)]
struct Language {
    locale: String,
}
#[derive(Clone, Deserialize)]
struct LanguageSupport {
    language: Language,
    language_support_type: Named,
}
#[derive(Clone, Deserialize)]
struct Game {
    id: u64,
    name: String,
    summary: Option<String>,
    first_release_date: Option<i64>,
    platforms: Option<Vec<Named>>,
    genres: Option<Vec<Named>>,
    involved_companies: Option<Vec<Company>>,
    franchises: Option<Vec<Named>>,
    rating: Option<f64>,
    rating_count: Option<u64>,
    cover: Option<Image>,
    screenshots: Option<Vec<Image>>,
    external_games: Option<Vec<External>>,
    language_supports: Option<Vec<LanguageSupport>>,
}
#[derive(Debug, Deserialize)]
struct TimeToBeat {
    hastily: Option<u64>,
    normally: Option<u64>,
    completely: Option<u64>,
}

/// IGDB's averages, in minutes: main story (hastily), main plus extras (normally) and 100 %
/// (completely). None when IGDB has no usable number, so the row stays hidden.
fn completion_times(rows: &[TimeToBeat], observed_at: i64) -> Option<String> {
    let row = rows.first()?;
    let minutes = |seconds: Option<u64>| {
        seconds
            .map(|s| s.div_ceil(60))
            .filter(|m| (1..=6_000_000).contains(m))
    };
    let (main, extras, all) = (
        minutes(row.hastily),
        minutes(row.normally),
        minutes(row.completely),
    );
    if main.is_none() && extras.is_none() && all.is_none() {
        return None;
    }
    Some(
        serde_json::json!({
            "mainMinutes": main,
            "extrasMinutes": extras,
            "completionistMinutes": all,
            "source": "IGDB",
            "observedAt": observed_at,
        })
        .to_string(),
    )
}

fn image_url(id: &str, size: &str) -> Option<String> {
    if id.is_empty()
        || id.len() > 128
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    Some(format!(
        "https://images.igdb.com/igdb/image/upload/t_{size}/{id}.jpg"
    ))
}
fn identifiers(g: &Game) -> Vec<ExternalIdentifier> {
    g.external_games
        .iter()
        .flatten()
        .filter_map(|e| {
            let namespace = match e
                .external_game_source
                .as_ref()?
                .name
                .to_lowercase()
                .as_str()
            {
                "steam" => "steam:appid",
                "gog" => "gog:productid",
                _ => return None,
            };
            if numeric_id(&e.uid).is_err() {
                return None;
            }
            Some(ExternalIdentifier {
                namespace: namespace.into(),
                value: e.uid.clone(),
            })
        })
        .collect()
}
fn candidate(g: Game) -> MetadataMatch {
    MetadataMatch {
        provider_match_id: g.id.to_string(),
        display_name: g.name.clone(),
        release_date: g.first_release_date,
        platforms: g
            .platforms
            .iter()
            .flatten()
            .map(|p| p.name.clone())
            .collect(),
        cover_url: g
            .cover
            .as_ref()
            .and_then(|i| image_url(&i.image_id, "cover_big")),
        identifiers: identifiers(&g),
    }
}
fn patch(g: Game) -> Result<MetadataPatch, ProviderError> {
    let mut patch = MetadataPatch {
        title: FieldUpdate::Set(g.name.clone()),
        identifiers: identifiers(&g),
        ..Default::default()
    };
    let mut set = |name: &str, value: serde_json::Value| {
        patch
            .fields
            .insert(name.into(), FieldUpdate::Set(value.to_string()));
    };
    if let Some(v) = g.summary.filter(|s| !s.trim().is_empty()) {
        set("summary", v.into());
    }
    if let Some(v) = g.first_release_date {
        set("release_date", v.into());
    }
    for (name, values) in [("genres", g.genres), ("franchises", g.franchises)] {
        if let Some(values) = values {
            if !values.is_empty() {
                set(
                    name,
                    serde_json::json!(values.into_iter().map(|v| v.name).collect::<Vec<_>>()),
                );
            }
        }
    }
    if let Some(companies) = g.involved_companies {
        for (field, developer) in [("developers", true), ("publishers", false)] {
            let names: Vec<_> = companies
                .iter()
                .filter(|c| {
                    if developer {
                        c.developer == Some(true)
                    } else {
                        c.publisher == Some(true)
                    }
                })
                .map(|c| &c.company.name)
                .collect();
            if !names.is_empty() {
                set(field, serde_json::json!(names));
            }
        }
    }
    let now = crate::persistence::metadata::now().map_err(|_| failure("invalid_clock"))?;
    let mut metrics = Vec::new();
    if let Some(r) = g
        .rating
        .filter(|r| r.is_finite() && (0.0..=100.0).contains(r))
    {
        metrics.push(serde_json::json!({"kind":"rating","provider":"igdb","value":r,"scale":100,"observedAt":now}));
    }
    if let Some(r) = g.rating_count {
        metrics.push(serde_json::json!({"kind":"review_count","provider":"igdb","value":r,"scale":null,"observedAt":now}));
    }
    if !metrics.is_empty() {
        set("metrics", metrics.into());
    }
    if let Some(supports) = g.language_supports {
        let mut languages = crate::domain::metadata::Languages::default();
        for s in supports {
            let locale = s.language.locale.replace('_', "-");
            let list = match s.language_support_type.name.to_lowercase().as_str() {
                "interface" => &mut languages.interface,
                "subtitles" => &mut languages.subtitles,
                "audio" | "full audio" => &mut languages.audio,
                _ => continue,
            };
            if !list.contains(&locale) {
                list.push(locale);
            }
        }
        if !languages.interface.is_empty()
            || !languages.subtitles.is_empty()
            || !languages.audio.is_empty()
        {
            set("languages", serde_json::json!(languages));
        }
    }
    if let Some(url) = g.cover.and_then(|i| image_url(&i.image_id, "cover_big")) {
        patch.artwork.push(ArtworkCandidate {
            kind: "cover".into(),
            url,
            attribution: "IGDB.com".into(),
        });
    }
    for i in g.screenshots.into_iter().flatten().take(12) {
        if let Some(url) = image_url(&i.image_id, "screenshot_big") {
            patch.artwork.push(ArtworkCandidate {
                kind: "screenshot".into(),
                url,
                attribution: "IGDB.com".into(),
            });
        }
    }
    for (name, value) in &patch.fields {
        if let FieldUpdate::Set(v) = value {
            crate::domain::metadata::validate_field(name, Some(v))
                .map_err(|_| failure("invalid_response"))?;
        }
    }
    Ok(patch)
}
pub fn search_clause(query: &str) -> Result<String, ProviderError> {
    if query.trim().is_empty() || query.len() > 256 || query.chars().any(char::is_control) {
        return Err(failure("invalid_query"));
    }
    Ok(format!(
        "search {};",
        serde_json::to_string(query.trim()).map_err(|_| failure("invalid_query"))?
    ))
}
#[async_trait]
impl MetadataProvider for Igdb {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        "IGDB"
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        self.settings.availability("igdb")
    }
    async fn search(&self, query: &str) -> Result<Vec<MetadataMatch>, ProviderError> {
        Ok(self
            .games(&search_clause(query)?)
            .await?
            .into_iter()
            .map(candidate)
            .collect())
    }
    async fn search_identity(
        &self,
        query: &str,
        ids: &[ExternalIdentifier],
    ) -> Result<Vec<MetadataMatch>, ProviderError> {
        if let Some(id) = ids.iter().find(|i| i.namespace == "steam:appid") {
            let id = numeric_id(&id.value)?;
            return Ok(self.games(&format!("where external_games.uid = \"{id}\" & external_games.external_game_source.name = \"Steam\";")).await?.into_iter().map(candidate).collect());
        }
        self.search(query).await
    }
    async fn fetch(&self, id: &str) -> Result<MetadataPatch, ProviderError> {
        let id = numeric_id(id)?;
        let g = self
            .games(&format!("where id = {id};"))
            .await?
            .into_iter()
            .find(|g| g.id == id)
            .ok_or(failure("not_found"))?;
        let mut patch = patch(g)?;
        // Time to beat is optional (D30): a failed or empty answer leaves the field untouched.
        if let Ok(rows) = self.time_to_beat(id).await {
            let now = crate::persistence::metadata::now().map_err(|_| failure("invalid_clock"))?;
            if let Some(value) = completion_times(&rows, now) {
                crate::domain::metadata::validate_field("completion_times", Some(&value))
                    .map_err(|_| failure("invalid_response"))?;
                patch
                    .fields
                    .insert("completion_times".into(), FieldUpdate::Set(value));
            }
        }
        Ok(patch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn omission_is_not_clear_and_artwork_ids_are_safe() {
        let g: Game = serde_json::from_str(
            r#"{"id":1,"name":"Game","summary":null,"cover":{"image_id":"../../secret"}}"#,
        )
        .unwrap();
        let p = patch(g).unwrap();
        assert!(p.fields.is_empty());
        assert!(p.artwork.is_empty());
    }
    #[test]
    fn parses_identity_metrics_languages_and_credit_roles() {
        let g:Game=serde_json::from_str(r#"{"id":1,"name":"Game","rating":87,"rating_count":12,"external_games":[{"uid":"620","external_game_source":{"name":"Steam"}}],"involved_companies":[{"company":{"name":"Studio"},"developer":true}],"language_supports":[{"language":{"locale":"en_US"},"language_support_type":{"name":"Audio"}}]}"#).unwrap();
        let p = patch(g).unwrap();
        assert_eq!(p.identifiers[0].namespace, "steam:appid");
        assert!(p.fields.contains_key("developers"));
        assert!(!p.fields.contains_key("publishers"));
        assert!(p.fields.contains_key("languages"));
        assert!(p.fields.contains_key("metrics"));
    }
    #[test]
    fn time_to_beat_becomes_minutes_or_nothing() {
        let rows: Vec<TimeToBeat> = serde_json::from_str(
            r#"[{"game_id":1,"hastily":79200,"normally":122400,"completely":208801}]"#,
        )
        .unwrap();
        let value = completion_times(&rows, 5).unwrap();
        assert!(crate::domain::metadata::validate_field("completion_times", Some(&value)).is_ok());
        let parsed: serde_json::Value = serde_json::from_str(&value).unwrap();
        assert_eq!(parsed["mainMinutes"], 1320);
        assert_eq!(parsed["extrasMinutes"], 2040);
        assert_eq!(parsed["completionistMinutes"], 3481);
        assert_eq!(parsed["source"], "IGDB");
        let empty: Vec<TimeToBeat> =
            serde_json::from_str(r#"[{"game_id":1,"hastily":0}]"#).unwrap();
        assert_eq!(completion_times(&empty, 5), None);
        assert_eq!(completion_times(&[], 5), None);
    }

    #[test]
    fn query_injection_is_escaped_not_executed() {
        assert_eq!(
            search_clause("Game\"; fields *; //").unwrap(),
            "search \"Game\\\"; fields *; //\";"
        );
        assert!(search_clause("bad\nquery").is_err());
        assert!(numeric_id("1;where id>0").is_err());
    }
}
