use reqwest::{Client, Method, Url};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone)]
pub struct Remote {
    client: Client,
    endpoint: Url,
    cancel: Arc<AtomicBool>,
    identity_proof: Option<Arc<zeroize::Zeroizing<String>>>,
}
impl Remote {
    pub fn new(endpoint: &str, cancel: Arc<AtomicBool>) -> Result<Self> {
        let url = Url::parse(endpoint).map_err(|_| "cloud_invalid_endpoint")?;
        let loopback = matches!(url.host_str(), Some("127.0.0.1" | "[::1]"));
        if !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err("cloud_invalid_endpoint".into());
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .build()
            .map_err(|_| "cloud_http_unavailable")?;
        Ok(Self {
            client,
            endpoint: url,
            cancel,
            identity_proof: None,
        })
    }
    pub fn loopback(&self) -> bool {
        self.endpoint.scheme() == "http"
    }
    pub fn with_identity_proof(mut self, proof: &str) -> Self {
        self.identity_proof = Some(Arc::new(zeroize::Zeroizing::new(proof.to_owned())));
        self
    }
    pub fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            Err("cloud_cancelled".into())
        } else {
            Ok(())
        }
    }
    pub async fn json<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<&impl Serialize>,
    ) -> Result<T> {
        let payload = body
            .map(serde_json::to_vec)
            .transpose()
            .map_err(|_| "cloud_encoding_failed")?;
        let bytes = self
            .request(method, path, token, None, payload, 4_198_400)
            .await?;
        serde_json::from_slice(&bytes).map_err(|_| "cloud_invalid_response".into())
    }
    pub async fn request(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        grant: Option<&str>,
        payload: Option<Vec<u8>>,
        limit: usize,
    ) -> Result<Vec<u8>> {
        self.check()?;
        // Paths are built internally; never allow URL authority replacement.
        if !path.starts_with('/') || path.starts_with("//") || path.contains(['\\', '#']) {
            return Err("cloud_invalid_request".into());
        }
        let url = self
            .endpoint
            .join(path)
            .map_err(|_| "cloud_invalid_request")?;
        if url.origin() != self.endpoint.origin() {
            return Err("cloud_invalid_request".into());
        }
        let mut request = self.client.request(method, url);
        if path == "/v1/key"
            || path == "/v1/account/delete"
            || path == "/v1/session/revoke-all"
            || path.starts_with("/v1/auth/security/")
            || (path.starts_with("/v1/devices/") && path.ends_with("/revoke"))
        {
            if let Some(proof) = &self.identity_proof {
                request = request.header("x-identity-proof", proof.as_str());
            }
        }
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(grant) = grant {
            request = request.header("x-transfer-grant", grant);
        }
        if let Some(payload) = payload {
            request = request.body(payload);
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| "cloud_offline_or_timeout")?;
        let status = response.status();
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err("cloud_response_limit".into());
        }
        let mut bytes = vec![];
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "cloud_offline_or_timeout")?
        {
            self.check()?;
            if bytes.len().saturating_add(chunk.len()) > limit {
                return Err("cloud_response_limit".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            let code = serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| v.get("error")?.as_str().map(str::to_owned));
            return Err(error_code(status.as_u16(), code.as_deref()));
        }
        Ok(bytes)
    }
}

/// Maps a failed Cloud response to a stable desktop code. Only the fixed codes
/// below pass through; any other server text collapses to a generic code by status.
fn error_code(status: u16, code: Option<&str>) -> String {
    match code {
        Some(
            value @ ("identity_mfa_required"
            | "identity_reauthentication_required"
            | "identity_session_revoked"
            | "identity_email_unverified"
            | "identity_unavailable"
            | "identity_invalid"
            | "identity_environment_mismatch"
            | "identity_rate_limited"
            | "identity_deletion_not_configured"
            | "identity_account_mismatch"
            | "device_revoked"),
        ) => value,
        Some(
            value @ ("billing_checkout_uncertain"
            | "billing_checkout_rejected"
            | "billing_change_rejected"
            | "billing_activation_pending"
            | "billing_checkout_already_pending"
            | "billing_cancel_before_deletion"
            | "billing_reconcile_throttled"
            | "billing_preview_stale"
            | "billing_resume_unavailable"
            | "billing_switch_unavailable"
            | "billing_busy"
            | "billing_subscription_exists"
            | "billing_cancel_requires_portal"),
        ) => value,
        Some("head_changed") => "cloud_conflict",
        Some("cloud_rate_limited") => "cloud_rate_limited",
        Some("library_too_large") => "cloud_library_too_large",
        Some("library_unavailable") => "cloud_library_unavailable",
        Some("cloud_device_limit") => "cloud_device_limit",
        Some("quota_or_entitlement") => "cloud_quota_or_entitlement",
        Some("entitlement_inactive") => "cloud_entitlement_inactive",
        Some("key_already_initialized") => "cloud_key_already_initialized",
        // Restore points (Step 3B).
        Some(
            value @ ("cloud_pin_limit"
            | "cloud_pin_plus_only"
            | "cloud_pin_over_quota"
            | "cloud_restore_plus_only"
            | "cloud_restore_plan_outside_window"),
        ) => value,
        Some("pin_unavailable") => "cloud_pin_unavailable",
        Some("invalid_label") => "cloud_pin_label_invalid",
        Some("identity_not_configured" | "billing_not_configured") => {
            "cloud_provider_not_configured"
        }
        // A field the Worker refused (for example an empty device name).
        Some("invalid_request") if status == 400 => "cloud_request_invalid",
        _ if status == 401 || status == 403 => "cloud_authentication_required",
        _ if status == 404 => "cloud_remote_unavailable",
        _ if status == 409 => "cloud_remote_conflict",
        _ if (500..=599).contains(&status) => "cloud_service_unavailable",
        _ => "cloud_request_rejected",
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoints_disallow_plaintext_remote_credentials_and_hidden_authority() {
        for bad in [
            "file:///save",
            "http://example.com",
            "https://user:pass@example.com",
            "https://example.com/api",
            "https://example.com/?key=secret",
        ] {
            assert!(Remote::new(bad, Arc::new(AtomicBool::new(false))).is_err());
        }
        assert!(
            Remote::new("http://127.0.0.1:8787", Arc::new(AtomicBool::new(false)))
                .unwrap()
                .loopback()
        );
        assert!(Remote::new("https://cloud.example", Arc::new(AtomicBool::new(false))).is_ok());
    }

    #[test]
    fn identity_failures_pass_through_with_their_own_codes() {
        for (status, code) in [
            (503, "identity_unavailable"),
            (401, "identity_invalid"),
            (403, "identity_email_unverified"),
            (503, "identity_environment_mismatch"),
            (401, "identity_session_revoked"),
            (403, "identity_account_mismatch"),
            (403, "device_revoked"),
        ] {
            assert_eq!(error_code(status, Some(code)), code);
        }
    }

    #[test]
    fn checkout_outcomes_keep_their_own_codes() {
        assert_eq!(
            error_code(502, Some("billing_checkout_rejected")),
            "billing_checkout_rejected"
        );
        assert_eq!(
            error_code(503, Some("billing_checkout_uncertain")),
            "billing_checkout_uncertain"
        );
        assert_eq!(
            error_code(502, Some("billing_change_rejected")),
            "billing_change_rejected"
        );
    }

    #[test]
    fn unknown_server_codes_collapse_to_generic_status_codes() {
        assert_eq!(
            error_code(401, Some("identity_unknown_detail")),
            "cloud_authentication_required"
        );
        assert_eq!(error_code(403, None), "cloud_authentication_required");
        assert_eq!(
            error_code(404, Some("anything")),
            "cloud_remote_unavailable"
        );
        assert_eq!(error_code(409, None), "cloud_remote_conflict");
        assert_eq!(
            error_code(409, Some("cloud_device_limit")),
            "cloud_device_limit"
        );
        assert_eq!(
            error_code(503, Some("service_unavailable")),
            "cloud_service_unavailable"
        );
        assert_eq!(
            error_code(400, Some("invalid_json")),
            "cloud_request_rejected"
        );
        assert_eq!(
            error_code(400, Some("invalid_request")),
            "cloud_request_invalid"
        );
        assert_eq!(
            error_code(429, Some("invalid_request")),
            "cloud_request_rejected"
        );
        assert_eq!(
            error_code(429, Some("cloud_rate_limited")),
            "cloud_rate_limited"
        );
        assert_eq!(
            error_code(413, Some("library_too_large")),
            "cloud_library_too_large"
        );
        assert_eq!(
            error_code(409, Some("library_unavailable")),
            "cloud_library_unavailable"
        );
        assert_eq!(
            error_code(503, Some("identity_not_configured")),
            "cloud_provider_not_configured"
        );
        assert_eq!(error_code(409, Some("head_changed")), "cloud_conflict");
        for code in [
            "cloud_pin_limit",
            "cloud_pin_plus_only",
            "cloud_pin_over_quota",
            "cloud_restore_plus_only",
            "cloud_restore_plan_outside_window",
        ] {
            assert_eq!(error_code(409, Some(code)), code);
        }
        assert_eq!(
            error_code(404, Some("pin_unavailable")),
            "cloud_pin_unavailable"
        );
        assert_eq!(
            error_code(400, Some("invalid_label")),
            "cloud_pin_label_invalid"
        );
    }
}
