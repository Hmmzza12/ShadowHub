use crate::cloud::transport::Result;
use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use zeroize::Zeroize;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub manual_linking: bool,
    pub provider: String,
    pub url: String,
    pub issuer: String,
    pub audience: String,
    pub publishable_key: String,
    pub environment: String,
}
impl Config {
    pub fn validate(&self) -> Result<()> {
        let parsed = Url::parse(&self.url).map_err(|_| "auth_configuration_invalid")?;
        let host = parsed.host_str().ok_or("auth_configuration_invalid")?;
        let project = host
            .strip_suffix(".supabase.co")
            .ok_or("auth_configuration_invalid")?;
        if self.provider != "supabase"
            || project.len() != 20
            || !project
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            || self.url != format!("https://{host}")
            || self.issuer != format!("{}/auth/v1", self.url)
            || self.audience != "authenticated"
            || !matches!(self.environment.as_str(), "sandbox" | "live")
            || !self.publishable_key.starts_with("sb_publishable_")
            || self.publishable_key.len() > 220
            || self.publishable_key.chars().any(char::is_control)
        {
            return Err("auth_configuration_invalid".into());
        }
        Ok(())
    }
}
// Explicit secure-store serialization, never Debug. Access JWT is memory-only.
#[derive(Serialize, Deserialize)]
pub struct StoredSession {
    pub config: Config,
    pub refresh_token: String,
    pub shadow_token: String,
    pub expires_at: i64,
}
impl Drop for StoredSession {
    fn drop(&mut self) {
        self.refresh_token.zeroize();
        self.shadow_token.zeroize();
    }
}
#[derive(Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
}
impl Drop for Tokens {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}
impl Tokens {
    pub fn parse(value: Value) -> Result<Self> {
        let result: Self = serde_json::from_value(value).map_err(|_| "auth_invalid_response")?;
        if result.access_token.len() > 16_384
            || result.access_token.len() < 20
            || result.refresh_token.is_empty()
            || result.refresh_token.len() > 2048
            || !(1..=86_400).contains(&result.expires_in)
        {
            return Err("auth_invalid_response".into());
        }
        Ok(result)
    }
}
#[derive(Clone)]
pub struct Provider {
    pub config: Config,
    client: Client,
    #[cfg(test)]
    pub responses: Option<FixtureResponses>,
}
#[cfg(test)]
pub type FixtureResponses =
    std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<(String, Result<Value>)>>>;
impl Provider {
    pub fn new(config: Config) -> Result<Self> {
        config.validate()?;
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .no_proxy()
            .build()
            .map_err(|_| "auth_http_unavailable")?;
        Ok(Self {
            config,
            client,
            #[cfg(test)]
            responses: None,
        })
    }
    pub async fn request(
        &self,
        method: Method,
        path: &str,
        access: Option<&str>,
        body: Option<Value>,
    ) -> Result<Value> {
        #[cfg(test)]
        if let Some(responses) = &self.responses {
            let (expected, result) = responses
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected provider request");
            assert_eq!(path, expected);
            return result;
        }
        if !path.starts_with('/') || path.starts_with("//") || path.contains(['\\', '#']) {
            return Err("auth_invalid_request".into());
        }
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.config.issuer))
            .header("apikey", &self.config.publishable_key);
        if let Some(token) = access {
            request = request.bearer_auth(token);
        }
        // Do not log Request/Response: both can contain provider credentials.
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| "auth_offline_or_timeout")?;
        let status = response.status();
        let mut bytes = zeroize::Zeroizing::new(Vec::new());
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "auth_offline_or_timeout")?
        {
            if bytes.len().saturating_add(chunk.len()) > 65_536 {
                return Err("auth_invalid_response".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = if bytes.is_empty() {
            json!({})
        } else {
            serde_json::from_slice(&bytes).map_err(|_| "auth_invalid_response")?
        };
        if !status.is_success() {
            let code = value
                .get("error_code")
                .or_else(|| value.get("code"))
                .and_then(Value::as_str)
                .unwrap_or("");
            return Err(match (status.as_u16(), code) {
                (429, _) => "auth_rate_limited",
                (500..=599, _) => "auth_provider_unavailable",
                (
                    _,
                    "refresh_token_not_found"
                    | "refresh_token_already_used"
                    | "session_not_found"
                    | "session_expired",
                ) => "auth_session_revoked",
                (_, "email_not_confirmed") => "auth_email_unverified",
                (_, "weak_password") => "auth_password_rules",
                (_, "reauthentication_needed" | "reauthentication_not_valid") => {
                    "auth_reauthentication_required"
                }
                (_, "mfa_verification_failed") => "auth_code_invalid",
                _ => "auth_request_rejected",
            }
            .into());
        }
        Ok(value)
    }
    pub async fn refresh(&self, token: &str) -> Result<Tokens> {
        Tokens::parse(
            self.request(
                Method::POST,
                "/token?grant_type=refresh_token",
                None,
                Some(json!({"refresh_token":token})),
            )
            .await?,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn config_does_not_allow_secret_keys_or_arbitrary_provider_hosts() {
        let mut c = Config {
            manual_linking: false,
            provider: "supabase".into(),
            url: "https://abcdefghijklmnopqrst.supabase.co".into(),
            issuer: "https://abcdefghijklmnopqrst.supabase.co/auth/v1".into(),
            audience: "authenticated".into(),
            publishable_key: "sb_publishable_fixture".into(),
            environment: "sandbox".into(),
        };
        assert!(c.validate().is_ok());
        c.publishable_key = "sb_secret_fixture".into();
        assert!(c.validate().is_err());
        c.publishable_key = "sb_publishable_fixture".into();
        c.url.push_str(".evil.example");
        assert!(c.validate().is_err());
    }
    #[test]
    fn provider_token_payloads_are_bounded() {
        assert!(Tokens::parse(
            json!({"access_token":"x".repeat(40),"refresh_token":"r","expires_in":3600})
        )
        .is_ok());
        assert!(Tokens::parse(
            json!({"access_token":"x".repeat(17000),"refresh_token":"r","expires_in":3600})
        )
        .is_err());
        assert!(Tokens::parse(
            json!({"access_token":"x".repeat(40),"refresh_token":"r","expires_in":-1})
        )
        .is_err());
    }
}
