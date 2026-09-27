use super::{failure, http::ProviderHttp, numeric_id, settings::ProviderSettings};
use crate::{
    domain::{
        ArtworkCandidate, Availability, ExternalIdentifier, MetadataMatch, MetadataPatch,
        ProviderError, ProviderId,
    },
    plugins::MetadataProvider,
};
use async_trait::async_trait;
use serde::Deserialize;
pub struct SteamGridDb {
    id: ProviderId,
    settings: ProviderSettings,
    http: ProviderHttp,
}
#[derive(Deserialize)]
struct Envelope<T> {
    success: bool,
    data: T,
}
#[derive(Deserialize)]
struct Game {
    id: u64,
    name: String,
}
#[derive(Deserialize)]
struct Author {
    name: String,
}
#[derive(Deserialize)]
struct Art {
    url: String,
    author: Option<Author>,
}
impl SteamGridDb {
    pub fn new(settings: ProviderSettings) -> Result<Self, ProviderError> {
        Ok(Self {
            id: "steamgriddb".into(),
            settings,
            http: ProviderHttp::new()?,
        })
    }
    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> Result<T, ProviderError> {
        let mut url = reqwest::Url::parse("https://www.steamgriddb.com/api/v2/")
            .map_err(|_| failure("request_invalid"))?;
        url.path_segments_mut()
            .map_err(|_| failure("request_invalid"))?
            .pop_if_empty()
            .extend(path);
        url.query_pairs_mut().extend_pairs(query.iter().copied());
        let credential = self.settings.load("steamgriddb")?;
        let result: Envelope<T> = self
            .http
            .json(self.http.client.get(url).bearer_auth(credential.secret()))
            .await?;
        if !result.success {
            return Err(failure("provider_unavailable"));
        }
        Ok(result.data)
    }
}
fn candidate(g: Game) -> MetadataMatch {
    MetadataMatch {
        provider_match_id: g.id.to_string(),
        display_name: g.name,
        ..Default::default()
    }
}
#[async_trait]
impl MetadataProvider for SteamGridDb {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        "SteamGridDB"
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        self.settings.availability("steamgriddb")
    }
    async fn search(&self, query: &str) -> Result<Vec<MetadataMatch>, ProviderError> {
        if query.trim().is_empty() || query.len() > 256 || query.chars().any(char::is_control) {
            return Err(failure("invalid_query"));
        }
        let games: Vec<Game> = self.get(&["search", "autocomplete", query], &[]).await?;
        Ok(games.into_iter().take(20).map(candidate).collect())
    }
    async fn search_identity(
        &self,
        query: &str,
        ids: &[ExternalIdentifier],
    ) -> Result<Vec<MetadataMatch>, ProviderError> {
        if let Some(id) = ids.iter().find(|i| i.namespace == "steam:appid") {
            numeric_id(&id.value)?;
            let game: Game = self.get(&["games", "steam", &id.value], &[]).await?;
            let mut c = candidate(game);
            c.identifiers.push(id.clone());
            return Ok(vec![c]);
        }
        self.search(query).await
    }
    async fn fetch(&self, id: &str) -> Result<MetadataPatch, ProviderError> {
        numeric_id(id)?;
        let mut patch = MetadataPatch::default();
        for (endpoint, kind) in [
            ("grids", "cover"),
            ("heroes", "hero"),
            ("logos", "logo"),
            ("icons", "icon"),
        ] {
            let mut params = vec![
                ("types", "static"),
                ("mimes", "image/png"),
                ("limit", "12"),
                ("nsfw", "false"),
                ("humor", "false"),
                ("epilepsy", "false"),
            ];
            if kind == "cover" {
                params.push(("dimensions", "600x900"));
            }
            let images: Vec<Art> = self.get(&[endpoint, "game", id], &params).await?;
            append_art(&mut patch, kind, images);
        }
        Ok(patch)
    }
}
fn append_art(patch: &mut MetadataPatch, kind: &str, images: Vec<Art>) {
    for art in images.into_iter().take(12) {
        if super::super::persistence::metadata_snapshot::validate_artwork_url(&art.url).is_ok() {
            patch.artwork.push(ArtworkCandidate {
                kind: kind.into(),
                url: art.url,
                attribution: format!(
                    "SteamGridDB{}",
                    art.author
                        .map(|a| format!(" · {}", a.name))
                        .unwrap_or_default()
                ),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixture_keeps_artist_credit_and_independent_kinds_but_rejects_remote_hosts() {
        let fixture = r#"{"success":true,"data":[{"url":"https://cdn2.steamgriddb.com/grid/test.png","author":{"name":"Fixture Artist"}},{"url":"https://evil.invalid/payload.png"}]}"#;
        let mut patch = MetadataPatch::default();
        for kind in ["cover", "hero", "logo", "icon"] {
            let response: Envelope<Vec<Art>> = serde_json::from_str(fixture).unwrap();
            assert!(response.success);
            append_art(&mut patch, kind, response.data);
        }
        assert_eq!(patch.artwork.len(), 4);
        assert_eq!(patch.artwork[2].kind, "logo");
        assert!(patch
            .artwork
            .iter()
            .all(|a| a.attribution.contains("Fixture Artist")));
    }
    #[test]
    fn absent_search_context_stays_unknown() {
        let c = candidate(serde_json::from_str(r#"{"id":123,"name":"Game"}"#).unwrap());
        assert!(c.release_date.is_none() && c.platforms.is_empty() && c.cover_url.is_none());
        assert_eq!(c.provider_match_id, "123");
    }
}
