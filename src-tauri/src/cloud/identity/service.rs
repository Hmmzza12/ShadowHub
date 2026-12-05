use super::{
    callback::Callback,
    supabase::{Config, Provider, StoredSession, Tokens, ENROLL_RESPONSE_LIMIT},
};
use crate::{
    cloud::{
        model::{AccountBinding, Credentials, Login},
        service::{db, now, CloudService},
        transport::{Remote, Result},
    },
    infrastructure::{
        credentials::StoredCredential,
        diagnostics::{identity_device_name_fallback, identity_flow_failed},
    },
    saves::model::{id, valid_id},
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use zeroize::Zeroizing;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthState {
    pub manual_linking: bool,
    pub status: String,
    pub error: Option<String>,
    pub email: Option<String>,
    pub methods: Vec<String>,
    pub factors: Vec<Factor>,
    pub recovery: bool,
}
#[derive(Clone, Serialize)]
pub struct Factor {
    id: String,
    name: String,
    status: String,
}
#[derive(Default)]
pub struct Runtime {
    pub(super) state: AuthState,
    pub(super) provider: Option<Provider>,
    pub(super) tokens: Option<Tokens>,
    pub(super) endpoint: String,
    pub(super) device_name: String,
    cancel: Option<Arc<AtomicBool>>,
    pub(super) generation: u64,
    pub(super) retry_after: i64,
    exchange_pending: bool,
    access_expires_at: i64,
    email_redirect: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    LinkGoogle {
        confirmed: bool,
    },
    UnlinkGoogle {
        confirmed: bool,
    },
    SignIn {
        endpoint: String,
        email: String,
        password: String,
        device_name: String,
    },
    SignUp {
        endpoint: String,
        email: String,
        password: String,
        device_name: String,
    },
    Google {
        endpoint: String,
        device_name: String,
    },
    Recover {
        endpoint: String,
        email: String,
        device_name: String,
    },
    Resend {
        email: String,
    },
    Cancel,
    Security,
    Enroll {
        name: String,
        confirmed: bool,
    },
    Verify {
        factor: String,
        code: String,
    },
    RemoveFactor {
        factor: String,
        confirmed: bool,
    },
    Password {
        password: String,
        confirmed: bool,
    },
    LogoutAll {
        confirmed: bool,
    },
}
pub(super) fn reference(account: &AccountBinding) -> String {
    format!("{}/identity", account.credential_ref)
}
fn remote(endpoint: &str) -> Result<Remote> {
    Remote::new(endpoint, Arc::new(AtomicBool::new(false)))
}
/// Sent only for sessions saved before the chosen device name was kept.
pub(super) const FALLBACK_DEVICE_NAME: &str = "SHADOW HUB PC";
/// The same rules the Worker applies to a device name, checked before sending it.
fn valid_device_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 80 && !name.chars().any(char::is_control)
}
/// The device name for a `/v1/login` exchange: the chosen one, or the fixed fallback
/// for an older stored session (logged by stage only, never the name).
pub(super) fn login_device_name(chosen: Option<&str>, stage: &'static str) -> Result<String> {
    match chosen.filter(|name| !name.is_empty()) {
        Some(name) if valid_device_name(name) => Ok(name.to_owned()),
        Some(_) => Err("auth_device_name_invalid".into()),
        None => {
            identity_device_name_fallback(stage);
            Ok(FALLBACK_DEVICE_NAME.into())
        }
    }
}
/// Statuses of a browser/email flow that is still waiting for its callback.
pub(super) fn pending_flow(status: &str) -> bool {
    matches!(
        status,
        "waiting_for_browser" | "verification_pending" | "recovery_email_sent"
    )
}
impl CloudService {
    pub(super) fn read_identity(&self, account: &AccountBinding) -> Result<Option<StoredSession>> {
        self.credentials
            .load(&reference(account))
            .map_err(|_| "cloud_keychain_unavailable")?
            .map(|c| serde_json::from_str(c.secret()).map_err(|_| "cloud_keychain_invalid".into()))
            .transpose()
    }
    pub(super) fn write_identity(
        &self,
        account: &AccountBinding,
        value: &StoredSession,
    ) -> Result<()> {
        let encoded =
            Zeroizing::new(serde_json::to_string(value).map_err(|_| "cloud_encoding_failed")?);
        self.credentials
            .save(
                &reference(account),
                &StoredCredential::new(&account.account_id, encoded.as_str()),
            )
            .map_err(|_| "cloud_keychain_unavailable".into())
    }
    pub(crate) async fn clear_identity(&self, account: &AccountBinding) -> Result<()> {
        let mut runtime = self.identity.lock().await;
        if let Some(cancel) = &runtime.cancel {
            cancel.store(true, Ordering::Release);
        }
        let generation = runtime.generation + 1;
        *runtime = Runtime::default();
        runtime.generation = generation;
        self.credentials
            .remove(&reference(account))
            .map_err(|_| "cloud_keychain_unavailable".into())
    }
    pub async fn auth_state(&self) -> Result<AuthState> {
        if !self.edition.cloud_enabled() {
            // Nothing is read or refreshed: the beta is signed out, always.
            return Ok(AuthState {
                status: "signed_out".into(),
                ..AuthState::default()
            });
        }
        let mut state = self.identity.lock().await.state.clone();
        if state.status.is_empty() {
            state.status = if self
                .account()
                .await?
                .as_ref()
                .is_some_and(|a| self.read_identity(a).ok().flatten().is_some())
            {
                "signed_in_cached"
            } else {
                "signed_out"
            }
            .into();
        }
        Ok(state)
    }
    pub(crate) async fn identity_connection(
        &self,
        account: &AccountBinding,
        credentials: &mut Credentials,
    ) -> Result<Remote> {
        let mut runtime = self.identity.lock().await;
        let Some(mut stored) = self.read_identity(account)? else {
            if credentials.identity_managed {
                return Err("auth_session_revoked".into());
            }
            return remote(&account.endpoint);
        };
        let provider = match &runtime.provider {
            Some(existing) if existing.config == stored.config => existing.clone(),
            _ => Provider::new(stored.config.clone())?,
        };
        let needs_refresh = runtime.exchange_pending
            || stored.expires_at <= now() + 60_000
            || runtime.tokens.is_none();
        if needs_refresh {
            if runtime.retry_after > now() {
                return Err("auth_offline_or_timeout".into());
            }
            runtime.retry_after = now() + 30_000;
            if !runtime.exchange_pending || runtime.access_expires_at <= now() + 60_000 {
                match provider.refresh(&stored.refresh_token).await {
                    Ok(tokens) => {
                        // Persist the rotated refresh credential before another network request.
                        stored.refresh_token = tokens.refresh_token.clone();
                        self.write_identity(account, &stored)?;
                        runtime.access_expires_at = now() + tokens.expires_in * 1000;
                        runtime.tokens = Some(tokens);
                        runtime.exchange_pending = true;
                    }
                    Err(error) => {
                        identity_flow_failed("session_refresh", &error);
                        runtime.state.error = Some(error.clone());
                        if error == "auth_session_revoked" {
                            self.credentials
                                .remove(&reference(account))
                                .map_err(|_| "cloud_keychain_unavailable")?;
                            runtime.tokens = None;
                            runtime.state.status = "signed_out".into();
                        }
                        return Err(error);
                    }
                }
            }
            let device_name = login_device_name(stored.device_name.as_deref(), "session_exchange")?;
            let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
            let exchange: Result<Login> = remote(&account.endpoint)?
                .json(
                    Method::POST,
                    "/v1/login",
                    None,
                    Some(&json!({
                        "proof": tokens.access_token, "deviceId": account.device_id,
                        "deviceName": device_name, "platform": "windows"
                    })),
                )
                .await;
            let login = match exchange {
                Ok(login) => login,
                Err(error) => {
                    identity_flow_failed("session_exchange", &error);
                    runtime.state.error = Some(error.clone());
                    if matches!(
                        error.as_str(),
                        "identity_session_revoked" | "device_revoked"
                    ) {
                        self.credentials
                            .remove(&reference(account))
                            .map_err(|_| "cloud_keychain_unavailable")?;
                        runtime.tokens = None;
                        runtime.exchange_pending = false;
                        runtime.state.status = "signed_out".into();
                    }
                    return Err(error);
                }
            };
            if login.account_id != account.account_id || login.device_id != account.device_id {
                return Err("identity_account_mismatch".into());
            }
            stored.shadow_token = login.token;
            stored.expires_at = login.expires_at;
            self.write_identity(account, &stored)?;
            runtime.provider = Some(provider);
            runtime.endpoint = account.endpoint.clone();
            runtime.retry_after = 0;
            runtime.exchange_pending = false;
            // A pending browser/email flow keeps its status; only its callback,
            // failure or cancellation ends it.
            if !pending_flow(&runtime.state.status) {
                runtime.state.status = "signed_in".into();
            }
            runtime.state.error = None;
        }
        credentials.token = stored.shadow_token.clone();
        let mut result = remote(&account.endpoint)?;
        if let Some(tokens) = &runtime.tokens {
            result = result.with_identity_proof(&tokens.access_token);
        }
        Ok(result)
    }
    async fn configure_identity(
        &self,
        runtime: &mut Runtime,
        endpoint: &str,
        name: &str,
    ) -> Result<()> {
        if !valid_device_name(name) {
            return Err("auth_device_name_invalid".into());
        }
        if self
            .account()
            .await?
            .is_some_and(|a| a.endpoint != endpoint)
        {
            return Err("cloud_disconnect_before_switching_account".into());
        }
        let config: Config = remote(endpoint)?
            .json(Method::GET, "/v1/auth/config", None, None::<&Value>)
            .await?;
        runtime.provider = Some(Provider::new(config)?);
        runtime.endpoint = endpoint.into();
        runtime.device_name = name.into();
        runtime.state.error = None;
        runtime.tokens = None;
        runtime.exchange_pending = false;
        Ok(())
    }
    async fn inspect_identity(runtime: &mut Runtime) -> Result<()> {
        let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
        let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
        let user = provider
            .request(Method::GET, "/user", Some(&tokens.access_token), None)
            .await?;
        runtime.state.email = user.get("email").and_then(Value::as_str).map(str::to_owned);
        runtime.state.manual_linking = provider.config.manual_linking;
        runtime.state.methods = user
            .get("identities")
            .and_then(Value::as_array)
            .map(|xs| {
                xs.iter()
                    .filter_map(|x| x.get("provider").and_then(Value::as_str).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        runtime.state.factors = user
            .get("factors")
            .and_then(Value::as_array)
            .map(|xs| {
                xs.iter()
                    .filter_map(|x| {
                        Some(Factor {
                            id: x.get("id")?.as_str()?.into(),
                            name: x
                                .get("friendly_name")
                                .and_then(Value::as_str)
                                .unwrap_or("Authenticator")
                                .into(),
                            status: x.get("status")?.as_str()?.into(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(())
    }
    async fn finish_identity(&self, runtime: &mut Runtime) -> Result<()> {
        Self::inspect_identity(runtime).await?;
        let existing = self.account().await?;
        let device = existing.as_ref().map_or_else(id, |a| a.device_id.clone());
        // The name chosen in this run's sign-in, else the one kept with the stored
        // session (after a restart); older sessions without one use the fallback.
        let chosen = if runtime.device_name.is_empty() {
            match &existing {
                Some(account) => self
                    .read_identity(account)?
                    .and_then(|stored| stored.device_name.clone()),
                None => None,
            }
        } else {
            Some(runtime.device_name.clone())
        }
        .filter(|name| !name.is_empty());
        let device_name = login_device_name(chosen.as_deref(), "sign_in_exchange")?;
        let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
        let login:Login=match remote(&runtime.endpoint)?.json(Method::POST,"/v1/login",None,Some(&json!({"proof":tokens.access_token,"deviceId":device,"deviceName":device_name,"platform":"windows"}))).await {
            Ok(value)=>value,Err(error) if error=="identity_mfa_required"=>{runtime.state.status="mfa_required".into();return Ok(());},Err(error)=>return Err(error),
        };
        if !valid_id(&login.account_id)
            || login.device_id != device
            || existing
                .as_ref()
                .is_some_and(|a| a.account_id != login.account_id)
        {
            return Err("cloud_disconnect_before_switching_account".into());
        }
        let account = AccountBinding {
            endpoint: runtime.endpoint.clone(),
            account_id: login.account_id,
            device_id: device,
            credential_ref: existing.as_ref().map_or_else(
                || format!("SHADOW-HUB/cloud/{}", id()),
                |a| a.credential_ref.clone(),
            ),
            recovery_confirmed: existing.as_ref().is_some_and(|a| a.recovery_confirmed),
        };
        let stored = StoredSession {
            config: runtime
                .provider
                .as_ref()
                .ok_or("auth_sign_in_required")?
                .config
                .clone(),
            refresh_token: tokens.refresh_token.clone(),
            shadow_token: login.token,
            expires_at: login.expires_at,
            device_name: chosen,
        };
        let previous = existing
            .as_ref()
            .map(|a| self.load(a))
            .transpose()?
            .unwrap_or(Credentials {
                identity_managed: true,
                token: "identity-managed".into(),
                key: None,
                pending_recovery: None,
                pending_wrapper: None,
            });
        self.store(&account, &previous)?;
        self.write_identity(&account, &stored)?;
        sqlx::query("INSERT INTO cloud_account(singleton,endpoint,account_id,device_id,credential_ref,recovery_confirmed,created_at) VALUES(1,?,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET credential_ref=excluded.credential_ref").bind(&account.endpoint).bind(&account.account_id).bind(&account.device_id).bind(&account.credential_ref).bind(account.recovery_confirmed).bind(now()).execute(&self.pool).await.map_err(db)?;
        runtime.state.status = if runtime.state.recovery {
            "recovery_ready"
        } else {
            "signed_in"
        }
        .into();
        runtime.state.error = None;
        runtime.retry_after = 0;
        runtime.exchange_pending = false;
        runtime.access_expires_at = now() + tokens.expires_in * 1000;
        Ok(())
    }
    async fn security_check(&self, runtime: &Runtime) -> Result<(AccountBinding, StoredSession)> {
        let account = self.account().await?.ok_or("auth_sign_in_required")?;
        let stored = self
            .read_identity(&account)?
            .ok_or("auth_sign_in_required")?;
        let tokens = runtime
            .tokens
            .as_ref()
            .ok_or("auth_reauthentication_required")?;
        let _: Value = remote(&account.endpoint)?
            .with_identity_proof(&tokens.access_token)
            .json(
                Method::POST,
                "/v1/auth/security/check",
                Some(&stored.shadow_token),
                Some(&json!({})),
            )
            .await?;
        Ok((account, stored))
    }
    pub async fn auth_action(&self, action: Action) -> Result<Value> {
        if !matches!(action, Action::Cancel) {
            self.require_cloud()?;
        }
        // Each action logs one line per failure: stage and code only. A password change
        // logs its own stages, and cancelling cannot fail.
        let stage = match &action {
            Action::SignIn { .. } => Some("password_sign_in"),
            Action::SignUp { .. } => Some("sign_up"),
            Action::Google { .. } => Some("google_start"),
            Action::Recover { .. } => Some("recover_request"),
            Action::Resend { .. } => Some("resend"),
            Action::Security => Some("security_refresh"),
            Action::LinkGoogle { .. } => Some("link_google"),
            Action::UnlinkGoogle { .. } => Some("unlink_google"),
            Action::LogoutAll { .. } => Some("logout_all"),
            Action::Enroll { .. } => Some("enroll"),
            Action::Verify { .. } => Some("verify"),
            Action::RemoveFactor { .. } => Some("remove_factor"),
            Action::Password { .. } | Action::Cancel => None,
        };
        let result = self.run_auth_action(action).await;
        if let (Some(stage), Err(error)) = (stage, &result) {
            identity_flow_failed(stage, error);
        }
        result
    }
    async fn run_auth_action(&self, action: Action) -> Result<Value> {
        if matches!(action, Action::Cancel) {
            let mut runtime = self.identity.lock().await;
            if let Some(cancel) = runtime.cancel.take() {
                cancel.store(true, Ordering::Release);
            }
            runtime.generation += 1;
            runtime.state.status = "cancelled".into();
            runtime.tokens = None;
            runtime.state.recovery = false;
            return Ok(json!({}));
        }
        // Serialize account mutation with existing Cloud key/binding operations.
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let mut runtime = self.identity.lock().await;
        if runtime.cancel.is_some() && !matches!(action, Action::Resend { .. }) {
            return Err("auth_flow_in_progress".into());
        }
        match action {
            Action::LinkGoogle { confirmed } => {
                if !confirmed {
                    return Err("cloud_confirmation_required".into());
                }
                self.security_check(&runtime).await?;
                if !runtime
                    .provider
                    .as_ref()
                    .is_some_and(|p| p.config.manual_linking)
                {
                    return Err("auth_linking_disabled".into());
                }
                self.begin_callback(&mut runtime, None, None, false, true)
                    .await?;
            }
            Action::UnlinkGoogle { confirmed } => {
                if !confirmed {
                    return Err("cloud_confirmation_required".into());
                }
                self.security_check(&runtime).await?;
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                if !provider.config.manual_linking {
                    return Err("auth_linking_disabled".into());
                }
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                let user = provider
                    .request(Method::GET, "/user", Some(&tokens.access_token), None)
                    .await?;
                let identities = user
                    .get("identities")
                    .and_then(Value::as_array)
                    .ok_or("auth_invalid_response")?;
                if !identities
                    .iter()
                    .any(|v| v.get("provider").and_then(Value::as_str) == Some("email"))
                {
                    return Err("auth_last_method".into());
                }
                let google = identities
                    .iter()
                    .find(|v| v.get("provider").and_then(Value::as_str) == Some("google"))
                    .and_then(|v| v.get("identity_id"))
                    .and_then(Value::as_str)
                    .ok_or("auth_invalid_response")?;
                if !valid_id(google) {
                    return Err("auth_invalid_response".into());
                }
                provider
                    .request(
                        Method::DELETE,
                        &format!("/user/identities/{google}"),
                        Some(&tokens.access_token),
                        None,
                    )
                    .await?;
                Self::inspect_identity(&mut runtime).await?;
            }
            Action::SignIn {
                endpoint,
                email,
                password,
                device_name,
            } => {
                let password = Zeroizing::new(password);
                self.configure_identity(&mut runtime, &endpoint, &device_name)
                    .await?;
                runtime.state.recovery = false;
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let tokens = Tokens::parse(
                    provider
                        .request(
                            Method::POST,
                            "/token?grant_type=password",
                            None,
                            Some(json!({"email":email,"password":password.as_str()})),
                        )
                        .await?,
                )?;
                runtime.tokens = Some(tokens);
                self.finish_identity(&mut runtime).await?;
            }
            Action::Google {
                endpoint,
                device_name,
            } => {
                self.configure_identity(&mut runtime, &endpoint, &device_name)
                    .await?;
                self.begin_callback(&mut runtime, None, None, false, false)
                    .await?;
            }
            Action::SignUp {
                endpoint,
                email,
                password,
                device_name,
            } => {
                let password = Zeroizing::new(password);
                self.configure_identity(&mut runtime, &endpoint, &device_name)
                    .await?;
                self.begin_callback(
                    &mut runtime,
                    Some(email),
                    Some(password.as_str()),
                    false,
                    false,
                )
                .await?;
            }
            Action::Recover {
                endpoint,
                email,
                device_name,
            } => {
                self.configure_identity(&mut runtime, &endpoint, &device_name)
                    .await?;
                self.begin_callback(&mut runtime, Some(email), None, true, false)
                    .await?;
            }
            Action::Resend { email } => {
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let redirect = runtime
                    .email_redirect
                    .as_ref()
                    .ok_or("auth_flow_in_progress")?;
                let mut url = reqwest::Url::parse(&format!("{}/resend", provider.config.issuer))
                    .map_err(|_| "auth_configuration_invalid")?;
                url.query_pairs_mut().append_pair("redirect_to", redirect);
                provider
                    .request(
                        Method::POST,
                        &format!("/resend?{}", url.query().unwrap_or("")),
                        None,
                        Some(json!({"type":"signup","email":email})),
                    )
                    .await?;
            }
            Action::Security => {
                Self::inspect_identity(&mut runtime).await?;
            }
            Action::Enroll { name, confirmed } => {
                if !confirmed || name.len() > 60 {
                    return Err("cloud_confirmation_required".into());
                }
                self.security_check(&runtime).await?;
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                let response = provider
                    .request_bounded(
                        Method::POST,
                        "/factors",
                        Some(&tokens.access_token),
                        Some(json!({"factor_type":"totp","friendly_name":name,"issuer":"SHADOW HUB"})),
                        ENROLL_RESPONSE_LIMIT,
                    )
                    .await?;
                Self::inspect_identity(&mut runtime).await?;
                // The enrollment seed/QR is returned once, not included in polling/cache state.
                // Only what the enrollment screen shows (SVG QR, manual secret); the
                // otpauth:// URI is never passed on, stored or logged.
                let totp = response.get("totp");
                return Ok(json!({
                    "id": response.get("id"),
                    "totp": {
                        "qr_code": totp.and_then(|t| t.get("qr_code")),
                        "secret": totp.and_then(|t| t.get("secret")),
                    },
                }));
            }
            Action::Verify { factor, code } => {
                let code = Zeroizing::new(code);
                if !valid_id(&factor)
                    || code.len() != 6
                    || !code.bytes().all(|b| b.is_ascii_digit())
                {
                    return Err("auth_code_invalid".into());
                }
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                let challenge = provider
                    .request(
                        Method::POST,
                        &format!("/factors/{factor}/challenge"),
                        Some(&tokens.access_token),
                        Some(json!({})),
                    )
                    .await?;
                let verified = provider
                    .request(
                        Method::POST,
                        &format!("/factors/{factor}/verify"),
                        Some(&tokens.access_token),
                        Some(json!({"challenge_id":challenge.get("id"),"code":code.as_str()})),
                    )
                    .await?;
                runtime.tokens = Some(Tokens::parse(verified)?);
                self.finish_identity(&mut runtime).await?;
            }
            Action::RemoveFactor { factor, confirmed } => {
                if !confirmed || !valid_id(&factor) {
                    return Err("cloud_confirmation_required".into());
                }
                let (account, stored) = self.security_check(&runtime).await?;
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                provider
                    .request(
                        Method::DELETE,
                        &format!("/factors/{factor}"),
                        Some(&tokens.access_token),
                        None,
                    )
                    .await?;
                let _: Value = remote(&account.endpoint)?
                    .with_identity_proof(&tokens.access_token)
                    .json(
                        Method::POST,
                        "/v1/auth/security/refresh",
                        Some(&stored.shadow_token),
                        Some(&json!({})),
                    )
                    .await?;
                Self::inspect_identity(&mut runtime).await?;
            }
            Action::Password {
                password,
                confirmed,
            } => {
                let password = Zeroizing::new(password);
                if !confirmed {
                    return Err("cloud_confirmation_required".into());
                }
                // Each stage logs only its name and the failure code.
                let (account, stored) = self
                    .security_check(&runtime)
                    .await
                    .inspect_err(|error| identity_flow_failed("security_check", error))?;
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                provider
                    .request(
                        Method::PUT,
                        "/user",
                        Some(&tokens.access_token),
                        Some(json!({"password":password.as_str()})),
                    )
                    .await
                    .inspect_err(|error| identity_flow_failed("password_update", error))?;
                let _: Value = remote(&account.endpoint)?
                    .with_identity_proof(&tokens.access_token)
                    .json(
                        Method::POST,
                        "/v1/session/revoke-all",
                        Some(&stored.shadow_token),
                        Some(&json!({"confirm":true})),
                    )
                    .await
                    .inspect_err(|error| identity_flow_failed("revoke_all", error))
                    .map_err(|_| "auth_password_changed_revocation_pending")?;
                let provider_logout = provider
                    .request(
                        Method::POST,
                        "/logout?scope=global",
                        Some(&tokens.access_token),
                        None,
                    )
                    .await
                    .inspect_err(|error| identity_flow_failed("provider_logout", error));
                self.credentials
                    .remove(&reference(&account))
                    .map_err(|_| "cloud_keychain_unavailable")?;
                runtime.tokens = None;
                runtime.state.status = "password_changed_sign_in".into();
                runtime.state.recovery = false;
                if provider_logout.is_err() {
                    return Err("auth_password_changed_provider_logout_pending".into());
                }
            }
            Action::LogoutAll { confirmed } => {
                if !confirmed {
                    return Err("cloud_confirmation_required".into());
                }
                let (account, stored) = self.security_check(&runtime).await?;
                let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                // This PC forgets its binding below and never reuses the device ID,
                // so the server also revokes it and frees its slot in the PC limit.
                let _: Value = remote(&account.endpoint)?
                    .with_identity_proof(&tokens.access_token)
                    .json(
                        Method::POST,
                        "/v1/session/revoke-all",
                        Some(&stored.shadow_token),
                        Some(&json!({"confirm":true,"revokeDevice":true})),
                    )
                    .await?;
                let result = provider
                    .request(
                        Method::POST,
                        "/logout?scope=global",
                        Some(&tokens.access_token),
                        None,
                    )
                    .await;
                drop(runtime);
                self.disconnect_inner().await?;
                result?;
            }
            Action::Cancel => unreachable!(),
        }
        Ok(json!({}))
    }
    async fn begin_callback(
        &self,
        runtime: &mut Runtime,
        email: Option<String>,
        password: Option<&str>,
        recovery: bool,
        linking: bool,
    ) -> Result<()> {
        let callback = Callback::bind().await?;
        runtime.email_redirect = Some(callback.redirect.clone());
        let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
        if let Some(email) = email {
            let endpoint = if recovery { "recover" } else { "signup" };
            let mut url = reqwest::Url::parse(&format!("{}/{endpoint}", provider.config.issuer))
                .map_err(|_| "auth_configuration_invalid")?;
            url.query_pairs_mut()
                .append_pair("redirect_to", &callback.redirect);
            provider.request(Method::POST,&format!("/{endpoint}?{}",url.query().unwrap_or("")),None,Some(json!({"email":email,"password":password,"code_challenge":callback.challenge,"code_challenge_method":"s256"}))).await?;
            runtime.state.status = if recovery {
                "recovery_email_sent"
            } else {
                "verification_pending"
            }
            .into();
        } else {
            let route = if linking {
                "user/identities/authorize"
            } else {
                "authorize"
            };
            let mut url = reqwest::Url::parse(&format!("{}/{route}", provider.config.issuer))
                .map_err(|_| "auth_configuration_invalid")?;
            url.query_pairs_mut()
                .append_pair("provider", "google")
                .append_pair("redirect_to", &callback.redirect)
                .append_pair("code_challenge", &callback.challenge)
                .append_pair("code_challenge_method", "s256")
                .append_pair("scopes", "openid email profile");
            if linking {
                url.query_pairs_mut()
                    .append_pair("skip_http_redirect", "true");
                let tokens = runtime.tokens.as_ref().ok_or("auth_sign_in_required")?;
                let response = provider
                    .request(
                        Method::GET,
                        &format!("/{route}?{}", url.query().unwrap_or("")),
                        Some(&tokens.access_token),
                        None,
                    )
                    .await?;
                url = google_link_url(
                    response
                        .get("url")
                        .and_then(Value::as_str)
                        .ok_or("auth_invalid_response")?,
                    &provider.config.issuer,
                )?;
            }
            crate::infrastructure::billing_browser::open(&url)
                .map_err(|_| "auth_browser_unavailable")?;
            runtime.state.status = "waiting_for_browser".into();
        }
        runtime.state.recovery = recovery;
        runtime.generation += 1;
        let generation = runtime.generation;
        let cancel = Arc::new(AtomicBool::new(false));
        runtime.cancel = Some(cancel.clone());
        let service = self.clone();
        tokio::spawn(async move {
            let code = callback.wait(cancel).await;
            service
                .settle_callback(generation, code, callback.verifier.as_str())
                .await;
        });
        Ok(())
    }
    /// Ends a browser/email flow when its callback arrives: completion sets the
    /// signed-in or recovery status, failure sets "failed". A newer flow wins.
    pub(super) async fn settle_callback(
        &self,
        generation: u64,
        code: Result<Zeroizing<String>>,
        verifier: &str,
    ) {
        let _guard = self.gate.lock().await;
        let mut runtime = self.identity.lock().await;
        if runtime.generation != generation {
            return;
        }
        runtime.cancel = None;
        let mut stage = "callback";
        let result = async {
            let code = code?;
            stage = "token_exchange";
            let provider = runtime.provider.as_ref().ok_or("auth_sign_in_required")?;
            let tokens = Tokens::parse(
                provider
                    .request(
                        Method::POST,
                        "/token?grant_type=pkce",
                        None,
                        Some(json!({"auth_code":code.as_str(),"code_verifier":verifier})),
                    )
                    .await?,
            )?;
            stage = "account_exchange";
            runtime.tokens = Some(tokens);
            self.finish_identity(&mut runtime).await
        }
        .await;
        if let Err(error) = result {
            identity_flow_failed(stage, &error);
            runtime.state.status = "failed".into();
            runtime.state.error = Some(error);
            runtime.tokens = None;
        }
    }
    pub(crate) async fn logout_provider(&self) -> Result<()> {
        let runtime = self.identity.lock().await;
        if let (Some(provider), Some(tokens)) = (&runtime.provider, &runtime.tokens) {
            provider
                .request(
                    Method::POST,
                    "/logout?scope=local",
                    Some(&tokens.access_token),
                    None,
                )
                .await?;
        }
        Ok(())
    }
}

fn google_link_url(value: &str, issuer: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(value).map_err(|_| "auth_invalid_browser_url")?;
    let pairs: Vec<_> = url.query_pairs().collect();
    if value.len() > 8192
        || value.chars().any(char::is_control)
        || url.scheme() != "https"
        || url.host_str() != Some("accounts.google.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "/o/oauth2/auth" | "/o/oauth2/v2/auth")
        || pairs
            .iter()
            .filter(|(key, value)| key == "redirect_uri" && value == &format!("{issuer}/callback"))
            .count()
            != 1
        || pairs
            .iter()
            .filter(|(key, value)| key == "response_type" && value == "code")
            .count()
            != 1
        || !pairs
            .iter()
            .any(|(key, value)| key == "state" && !value.is_empty())
    {
        return Err("auth_invalid_browser_url".into());
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_linking_urls_cannot_dispatch_arbitrary_browser_targets() {
        let issuer = "https://abcdefghijklmnopqrst.supabase.co/auth/v1";
        let good=format!("https://accounts.google.com/o/oauth2/v2/auth?redirect_uri={issuer}/callback&response_type=code&state=fixture");
        assert!(google_link_url(&good, issuer).is_ok());
        for bad in [
            good.replace("accounts.google.com", "accounts.google.com.evil.invalid"),
            good.replace("https://accounts", "http://accounts"),
            good.replace("response_type=code", "response_type=token"),
            good.replace("/callback", "/wrong"),
            format!("{good}#access_token=bad"),
            "file:///C:/evil.exe".into(),
        ] {
            assert!(google_link_url(&bad, issuer).is_err());
        }
    }
}
