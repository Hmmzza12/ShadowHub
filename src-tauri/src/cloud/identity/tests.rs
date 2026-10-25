use super::{service::*, supabase::*};
use crate::{
    cloud::{model::*, service::CloudService},
    infrastructure::credentials::{CredentialStore, CredentialStoreError, StoredCredential},
    saves::service::SaveEngine,
};
use serde_json::json;
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Default)]
struct Keys(Mutex<BTreeMap<String, String>>);
impl CredentialStore for Keys {
    fn load(&self, key: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(key)
            .map(|value| StoredCredential::new("fixture", value)))
    }
    fn save(&self, key: &str, value: &StoredCredential) -> Result<(), CredentialStoreError> {
        self.0
            .lock()
            .unwrap()
            .insert(key.into(), value.secret().into());
        Ok(())
    }
    fn remove(&self, key: &str) -> Result<(), CredentialStoreError> {
        self.0.lock().unwrap().remove(key);
        Ok(())
    }
}
fn config() -> Config {
    Config {
        manual_linking: false,
        provider: "supabase".into(),
        url: "https://abcdefghijklmnopqrst.supabase.co".into(),
        issuer: "https://abcdefghijklmnopqrst.supabase.co/auth/v1".into(),
        audience: "authenticated".into(),
        publishable_key: "sb_publishable_fixture".into(),
        environment: "sandbox".into(),
    }
}
async fn fixture() -> (CloudService, AccountBinding, Arc<Keys>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    sqlx::query("CREATE TABLE cloud_account(singleton INTEGER PRIMARY KEY,endpoint TEXT,account_id TEXT,device_id TEXT,credential_ref TEXT,recovery_confirmed INTEGER,created_at INTEGER)").execute(&pool).await.unwrap();
    let keys = Arc::new(Keys::default());
    let saves = SaveEngine::new(pool.clone(), dir.path());
    let service = CloudService::new(pool, saves, dir.path(), keys.clone());
    let account = AccountBinding {
        endpoint: "https://cloud.example".into(),
        account_id: uuid::Uuid::new_v4().to_string(),
        device_id: uuid::Uuid::new_v4().to_string(),
        credential_ref: "fixture-cloud-key".into(),
        recovery_confirmed: true,
    };
    let credentials = Credentials {
        identity_managed: true,
        token: "identity-managed".into(),
        key: Some("existing-encryption-key".into()),
        pending_recovery: None,
        pending_wrapper: None,
    };
    service.store(&account, &credentials).unwrap();
    (service, account, keys, dir)
}
#[tokio::test]
async fn refresh_serializes_rotates_and_never_overwrites_cloud_encryption_keys() {
    let (service, mut account, keys, _dir) = fixture().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    account.endpoint = format!("http://{}", listener.local_addr().unwrap());
    let response=json!({"accountId":account.account_id,"deviceId":account.device_id,"token":"1".repeat(64),"expiresAt":crate::cloud::service::now()+3_600_000}).to_string();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = [0; 16384];
        let n = stream.read(&mut bytes).await.unwrap();
        assert!(std::str::from_utf8(&bytes[..n])
            .unwrap()
            .starts_with("POST /v1/login "));
        stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).as_bytes()).await.unwrap();
    });
    let mut provider = Provider::new(config()).unwrap();
    let responses = Arc::new(Mutex::new(VecDeque::from([(
        "/token?grant_type=refresh_token".into(),
        Ok(
            json!({"access_token":"fixture-access-token-not-real","refresh_token":"rotated-fixture-refresh","expires_in":3600}),
        ),
    )])));
    provider.responses = Some(responses.clone());
    service.identity.lock().await.provider = Some(provider);
    service
        .write_identity(
            &account,
            &StoredSession {
                config: config(),
                refresh_token: "old-fixture-refresh".into(),
                shadow_token: "0".repeat(64),
                expires_at: 0,
                device_name: None,
            },
        )
        .unwrap();
    let mut a = service.load(&account).unwrap();
    let mut b = service.load(&account).unwrap();
    let (first, second) = tokio::join!(
        service.identity_connection(&account, &mut a),
        service.identity_connection(&account, &mut b)
    );
    assert!(first.is_ok());
    assert!(second.is_ok());
    assert_eq!(a.token, b.token);
    service.store(&account, &a).unwrap();
    assert_eq!(service.load(&account).unwrap().token, "identity-managed");
    assert!(responses.lock().unwrap().is_empty());
    let stored = service.read_identity(&account).unwrap().unwrap();
    assert_eq!(stored.refresh_token, "rotated-fixture-refresh");
    assert_eq!(
        service.load(&account).unwrap().key.as_deref(),
        Some("existing-encryption-key")
    );
    assert!(!keys
        .0
        .lock()
        .unwrap()
        .get(&reference(&account))
        .unwrap()
        .contains("fixture-access-token"));
    let exported = serde_json::to_string(&account).unwrap();
    assert!(!exported.contains("credential_ref"));
    assert!(!exported.contains("refresh"));
    server.await.unwrap();
}
#[tokio::test]
async fn provider_outage_retains_credentials_and_bounds_retries_but_revocation_clears_auth_only() {
    let (service, account, _keys, _dir) = fixture().await;
    let mut provider = Provider::new(config()).unwrap();
    let responses = Arc::new(Mutex::new(VecDeque::from([
        (
            "/token?grant_type=refresh_token".into(),
            Err("auth_offline_or_timeout".into()),
        ),
        (
            "/token?grant_type=refresh_token".into(),
            Err("auth_session_revoked".into()),
        ),
    ])));
    provider.responses = Some(responses.clone());
    service.identity.lock().await.provider = Some(provider);
    service
        .write_identity(
            &account,
            &StoredSession {
                config: config(),
                refresh_token: "fixture".into(),
                shadow_token: "0".repeat(64),
                expires_at: 0,
                device_name: None,
            },
        )
        .unwrap();
    for _ in 0..5 {
        let mut credentials = service.load(&account).unwrap();
        assert!(service
            .identity_connection(&account, &mut credentials)
            .await
            .is_err());
    }
    assert_eq!(responses.lock().unwrap().len(), 1);
    assert!(service.read_identity(&account).unwrap().is_some());
    service.identity.lock().await.retry_after = 0;
    let mut credentials = service.load(&account).unwrap();
    assert!(service
        .identity_connection(&account, &mut credentials)
        .await
        .is_err());
    assert!(service.read_identity(&account).unwrap().is_none());
    assert!(service.load(&account).unwrap().key.is_some());
}

#[tokio::test]
async fn shadow_revocation_signs_out_without_discarding_encryption_keys() {
    for code in ["identity_session_revoked", "device_revoked"] {
        let (service, mut account, _keys, _dir) = fixture().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        account.endpoint = format!("http://{}", listener.local_addr().unwrap());
        let response = json!({"error": code}).to_string();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = [0; 16384];
            let read = stream.read(&mut bytes).await.unwrap();
            assert!(std::str::from_utf8(&bytes[..read])
                .unwrap()
                .starts_with("POST /v1/login "));
            stream.write_all(format!("HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).as_bytes()).await.unwrap();
        });
        let mut provider = Provider::new(config()).unwrap();
        provider.responses = Some(Arc::new(Mutex::new(VecDeque::from([(
            "/token?grant_type=refresh_token".into(),
            Ok(
                json!({"access_token":"fixture-access-not-real","refresh_token":"rotated-fixture","expires_in":3600}),
            ),
        )]))));
        service.identity.lock().await.provider = Some(provider);
        service
            .write_identity(
                &account,
                &StoredSession {
                    config: config(),
                    refresh_token: "fixture".into(),
                    shadow_token: "0".repeat(64),
                    expires_at: 0,
                    device_name: None,
                },
            )
            .unwrap();
        let mut credentials = service.load(&account).unwrap();
        let error = service
            .identity_connection(&account, &mut credentials)
            .await
            .err()
            .unwrap();
        assert_eq!(error, code);
        assert!(service.read_identity(&account).unwrap().is_none());
        assert_eq!(service.auth_state().await.unwrap().status, "signed_out");
        assert_eq!(
            service.load(&account).unwrap().key.as_deref(),
            Some("existing-encryption-key")
        );
        assert_eq!(
            service
                .identity_connection(&account, &mut credentials)
                .await
                .err()
                .unwrap(),
            "auth_session_revoked"
        );
        server.await.unwrap();
    }
}

#[tokio::test]
async fn password_and_recovery_changes_require_confirmation_and_report_partial_revocation() {
    for (recovery, backend_fails, provider_fails) in [
        (false, false, false),
        (true, false, false),
        (false, true, false),
        (true, false, true),
    ] {
        let (service, mut account, keys, _dir) = fixture().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        account.endpoint = format!("http://{}", listener.local_addr().unwrap());
        sqlx::query("INSERT INTO cloud_account VALUES(1,?,?,?,?,1,1)")
            .bind(&account.endpoint)
            .bind(&account.account_id)
            .bind(&account.device_id)
            .bind(&account.credential_ref)
            .execute(&service.pool)
            .await
            .unwrap();
        let server = tokio::spawn(async move {
            for path in ["/v1/auth/security/check", "/v1/session/revoke-all"] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut bytes = [0; 16384];
                let read = stream.read(&mut bytes).await.unwrap();
                let request = std::str::from_utf8(&bytes[..read]).unwrap();
                assert!(request.starts_with(&format!("POST {path} ")));
                // A password change keeps this PC's binding, so its device stays.
                assert!(!request.contains("revokeDevice"));
                let status = if backend_fails && path.ends_with("revoke-all") {
                    "503 Unavailable"
                } else {
                    "200 OK"
                };
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}").as_bytes()).await.unwrap();
            }
        });
        let mut responses = VecDeque::from([("/user".into(), Ok(json!({})))]);
        if !backend_fails {
            responses.push_back((
                "/logout?scope=global".into(),
                if provider_fails {
                    Err("auth_provider_unavailable".into())
                } else {
                    Ok(json!({}))
                },
            ));
        }
        let responses = Arc::new(Mutex::new(responses));
        let mut provider = Provider::new(config()).unwrap();
        provider.responses = Some(responses.clone());
        {
            let mut runtime = service.identity.lock().await;
            runtime.provider = Some(provider);
            runtime.tokens = Some(Tokens::parse(json!({"access_token":"fixture-access-not-real","refresh_token":"fixture-refresh","expires_in":3600})).unwrap());
            runtime.state.recovery = recovery;
        }
        service
            .write_identity(
                &account,
                &StoredSession {
                    config: config(),
                    refresh_token: "fixture-refresh".into(),
                    shadow_token: "0".repeat(64),
                    expires_at: crate::cloud::service::now() + 3_600_000,
                    device_name: None,
                },
            )
            .unwrap();
        assert_eq!(
            service
                .auth_action(Action::Password {
                    password: "synthetic-password-only".into(),
                    confirmed: false
                })
                .await
                .unwrap_err(),
            "cloud_confirmation_required"
        );
        let result = service
            .auth_action(Action::Password {
                password: "synthetic-password-only".into(),
                confirmed: true,
            })
            .await;
        if backend_fails {
            assert_eq!(
                result.unwrap_err(),
                "auth_password_changed_revocation_pending"
            );
            assert!(service.read_identity(&account).unwrap().is_some());
        } else {
            if provider_fails {
                assert_eq!(
                    result.unwrap_err(),
                    "auth_password_changed_provider_logout_pending"
                );
            } else {
                assert!(result.is_ok());
            }
            assert!(service.read_identity(&account).unwrap().is_none());
            assert_eq!(
                service.auth_state().await.unwrap().status,
                "password_changed_sign_in"
            );
        }
        assert!(service.load(&account).unwrap().key.is_some());
        assert!(!format!("{:?}", keys.0.lock().unwrap()).contains("synthetic-password-only"));
        assert!(responses.lock().unwrap().is_empty());
        server.await.unwrap();
    }
}

#[tokio::test]
async fn mfa_enrollment_needs_verification_supports_backup_and_removal_without_exposing_seeds_in_state(
) {
    let (service, mut account, _keys, _dir) = fixture().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    account.endpoint = format!("http://{}", listener.local_addr().unwrap());
    sqlx::query("INSERT INTO cloud_account VALUES(1,?,?,?,?,1,1)")
        .bind(&account.endpoint)
        .bind(&account.account_id)
        .bind(&account.device_id)
        .bind(&account.credential_ref)
        .execute(&service.pool)
        .await
        .unwrap();
    let login = json!({"accountId":account.account_id,"deviceId":account.device_id,"token":"2".repeat(64),"expiresAt":crate::cloud::service::now()+3_600_000});
    let server = tokio::spawn(async move {
        for (path, body) in [
            ("/v1/auth/security/check", json!({"verified":true})),
            ("/v1/login", login),
            ("/v1/auth/security/check", json!({"verified":true})),
            ("/v1/auth/security/refresh", json!({"verified":true})),
        ] {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = [0; 16384];
            let n = stream.read(&mut bytes).await.unwrap();
            assert!(std::str::from_utf8(&bytes[..n])
                .unwrap()
                .starts_with(&format!("POST {path} ")));
            let response = body.to_string();
            stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).as_bytes()).await.unwrap();
        }
    });
    let factor = uuid::Uuid::new_v4().to_string();
    let backup = uuid::Uuid::new_v4().to_string();
    let user = |verified: bool| json!({"email":"fixture@example.invalid","identities":[{"provider":"email"}],"factors":[{"id":factor,"friendly_name":"Primary","status":if verified {"verified"}else{"unverified"}},{"id":backup,"friendly_name":"Backup","status":"verified"}]});
    let new_tokens = json!({"access_token":"fixture-new-access-token-not-real","refresh_token":"fixture-new-refresh","expires_in":3600});
    let responses = Arc::new(Mutex::new(VecDeque::from([
        (
            "/factors".into(),
            Ok(
                json!({"id":factor,"totp":{"secret":"SYNTHETIC-SEED","qr_code":"<svg/>","uri":"otpauth://totp/SYNTHETIC-URI"}}),
            ),
        ),
        ("/user".into(), Ok(user(false))),
        (
            format!("/factors/{factor}/challenge"),
            Ok(json!({"id":"challenge-1"})),
        ),
        (
            format!("/factors/{factor}/verify"),
            Err("auth_code_invalid".into()),
        ),
        (
            format!("/factors/{factor}/challenge"),
            Ok(json!({"id":"challenge-2"})),
        ),
        (format!("/factors/{factor}/verify"), Ok(new_tokens)),
        ("/user".into(), Ok(user(true))),
        (format!("/factors/{factor}"), Ok(json!({}))),
        (
            "/user".into(),
            Ok(
                json!({"email":"fixture@example.invalid","identities":[{"provider":"email"}],"factors":[{"id":backup,"friendly_name":"Backup","status":"verified"}]}),
            ),
        ),
    ])));
    let mut provider = Provider::new(config()).unwrap();
    provider.responses = Some(responses.clone());
    {
        let mut runtime = service.identity.lock().await;
        runtime.provider = Some(provider);
        runtime.tokens=Some(Tokens::parse(json!({"access_token":"fixture-access-token-not-real","refresh_token":"fixture-refresh","expires_in":3600})).unwrap());
        runtime.endpoint = account.endpoint.clone();
        runtime.device_name = "Fixture PC".into();
    }
    service
        .write_identity(
            &account,
            &StoredSession {
                config: config(),
                refresh_token: "fixture-refresh".into(),
                shadow_token: "1".repeat(64),
                expires_at: crate::cloud::service::now() + 3_600_000,
                device_name: None,
            },
        )
        .unwrap();
    let enrollment = service
        .auth_action(Action::Enroll {
            name: "Primary".into(),
            confirmed: true,
        })
        .await
        .unwrap();
    assert_eq!(enrollment["totp"]["secret"], "SYNTHETIC-SEED");
    assert_eq!(enrollment["totp"]["qr_code"], "<svg/>");
    assert!(!enrollment.to_string().contains("otpauth"));
    let state = serde_json::to_string(&service.auth_state().await.unwrap()).unwrap();
    assert!(!state.contains("SYNTHETIC-SEED"));
    assert!(state.contains("unverified"));
    assert!(state.contains("Backup"));
    assert_eq!(
        service
            .auth_action(Action::Verify {
                factor: factor.clone(),
                code: "000000".into()
            })
            .await
            .unwrap_err(),
        "auth_code_invalid"
    );
    service
        .auth_action(Action::Verify {
            factor: factor.clone(),
            code: "123456".into(),
        })
        .await
        .unwrap();
    assert_eq!(service.auth_state().await.unwrap().status, "signed_in");
    // The name chosen at sign-in is kept with the stored session for later restarts.
    assert_eq!(
        service
            .read_identity(&account)
            .unwrap()
            .unwrap()
            .device_name
            .as_deref(),
        Some("Fixture PC")
    );
    service
        .auth_action(Action::RemoveFactor {
            factor,
            confirmed: true,
        })
        .await
        .unwrap();
    assert_eq!(service.auth_state().await.unwrap().factors.len(), 1);
    assert!(responses.lock().unwrap().is_empty());
    server.await.unwrap();
}

/// Serves `count` synthetic `/v1/login` exchanges, echoing the requested device, and
/// returns the device name each exchange sent.
async fn login_server(
    listener: tokio::net::TcpListener,
    account_id: String,
    count: usize,
) -> tokio::task::JoinHandle<Vec<String>> {
    tokio::spawn(async move {
        let mut names = Vec::new();
        for _ in 0..count {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 4096];
            let body = loop {
                let n = stream.read(&mut chunk).await.unwrap();
                request.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&request).to_string();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let length = head
                        .lines()
                        .find_map(|line| {
                            let (name, value) = line.split_once(':')?;
                            name.eq_ignore_ascii_case("content-length")
                                .then(|| value.trim().parse::<usize>().ok())?
                        })
                        .unwrap_or(0);
                    if body.len() >= length {
                        assert!(head.starts_with("POST /v1/login "));
                        break body.to_string();
                    }
                }
            };
            let body = serde_json::from_str::<serde_json::Value>(&body).unwrap();
            let device = body["deviceId"].as_str().unwrap().to_string();
            names.push(body["deviceName"].as_str().unwrap_or_default().to_string());
            let response = json!({"accountId":account_id,"deviceId":device,"token":"2".repeat(64),"expiresAt":crate::cloud::service::now()+3_600_000}).to_string();
            stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).as_bytes()).await.unwrap();
        }
        names
    })
}
fn token(prefix: &str) -> serde_json::Value {
    json!({"access_token":format!("{prefix}-access-not-real"),"refresh_token":format!("{prefix}-refresh-not-real"),"expires_in":3600})
}
/// Prepares an expired stored session so the next Cloud call renews in the background.
async fn renewal_fixture(
    responses: Vec<(String, Result<serde_json::Value, String>)>,
    logins: usize,
) -> (
    CloudService,
    AccountBinding,
    FixtureResponses,
    tokio::task::JoinHandle<Vec<String>>,
    tempfile::TempDir,
) {
    let (service, mut account, _keys, dir) = fixture().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    account.endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = login_server(listener, account.account_id.clone(), logins).await;
    let mut provider = Provider::new(config()).unwrap();
    let queue: FixtureResponses = Arc::new(Mutex::new(VecDeque::from(responses)));
    provider.responses = Some(queue.clone());
    {
        let mut runtime = service.identity.lock().await;
        runtime.provider = Some(provider);
        runtime.endpoint = account.endpoint.clone();
    }
    service
        .write_identity(
            &account,
            &StoredSession {
                config: config(),
                refresh_token: "stored-fixture-refresh".into(),
                shadow_token: "0".repeat(64),
                expires_at: 0,
                device_name: None,
            },
        )
        .unwrap();
    (service, account, queue, server, dir)
}
#[tokio::test]
async fn background_renewal_keeps_a_pending_flow_status_and_otherwise_signs_in() {
    for (before, after) in [
        ("waiting_for_browser", "waiting_for_browser"),
        ("verification_pending", "verification_pending"),
        ("recovery_email_sent", "recovery_email_sent"),
        ("", "signed_in"),
        ("failed", "signed_in"),
        ("signed_out", "signed_in"),
    ] {
        let refresh = vec![(
            "/token?grant_type=refresh_token".into(),
            Ok(token("renewed")),
        )];
        let (service, account, queue, server, _dir) = renewal_fixture(refresh, 1).await;
        service.identity.lock().await.state.status = before.into();
        let mut credentials = service.load(&account).unwrap();
        service
            .identity_connection(&account, &mut credentials)
            .await
            .unwrap();
        assert_eq!(
            service.auth_state().await.unwrap().status,
            after,
            "{before}"
        );
        assert!(queue.lock().unwrap().is_empty());
        server.await.unwrap();
    }
}
#[tokio::test]
async fn pending_flow_still_ends_through_its_callback_failure_or_completion() {
    // Failure: a renewal keeps the pending status; the callback's failure then sets "failed".
    let refresh = vec![(
        "/token?grant_type=refresh_token".into(),
        Ok(token("renewed")),
    )];
    let (service, account, _queue, server, _dir) = renewal_fixture(refresh, 1).await;
    {
        let mut runtime = service.identity.lock().await;
        runtime.state.status = "recovery_email_sent".into();
        runtime.state.recovery = true;
    }
    let mut credentials = service.load(&account).unwrap();
    service
        .identity_connection(&account, &mut credentials)
        .await
        .unwrap();
    server.await.unwrap();
    let generation = service.identity.lock().await.generation;
    // A stale callback from an older flow changes nothing.
    service
        .settle_callback(
            generation + 1,
            Err("auth_callback_invalid".into()),
            "fixture-verifier",
        )
        .await;
    assert_eq!(
        service.auth_state().await.unwrap().status,
        "recovery_email_sent"
    );
    service
        .settle_callback(
            generation,
            Err("auth_callback_invalid".into()),
            "fixture-verifier",
        )
        .await;
    let state = service.auth_state().await.unwrap();
    assert_eq!(state.status, "failed");
    assert_eq!(state.error.as_deref(), Some("auth_callback_invalid"));
    assert!(service.identity.lock().await.tokens.is_none());

    // Completion: after a kept pending status, the callback completes as recovery.
    let responses = vec![
        (
            "/token?grant_type=refresh_token".into(),
            Ok(token("renewed")),
        ),
        ("/token?grant_type=pkce".into(), Ok(token("recovery"))),
        (
            "/user".into(),
            Ok(
                json!({"email":"fixture@example.invalid","identities":[{"provider":"email"}],"factors":[]}),
            ),
        ),
    ];
    let (service, account, queue, server, _dir) = renewal_fixture(responses, 2).await;
    {
        let mut runtime = service.identity.lock().await;
        runtime.state.status = "recovery_email_sent".into();
        runtime.state.recovery = true;
    }
    let mut credentials = service.load(&account).unwrap();
    service
        .identity_connection(&account, &mut credentials)
        .await
        .unwrap();
    assert_eq!(
        service.auth_state().await.unwrap().status,
        "recovery_email_sent"
    );
    let generation = service.identity.lock().await.generation;
    service
        .settle_callback(
            generation,
            Ok(zeroize::Zeroizing::new("fixture-code".into())),
            "fixture-verifier",
        )
        .await;
    let state = service.auth_state().await.unwrap();
    assert_eq!(state.status, "recovery_ready");
    assert!(state.error.is_none());
    assert!(queue.lock().unwrap().is_empty());
    server.await.unwrap();
}

#[derive(Clone, Default)]
struct LogBuffer(Arc<Mutex<Vec<u8>>>);
impl std::io::Write for LogBuffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
#[tokio::test]
async fn password_stage_failures_log_only_the_stage_and_code() {
    // Each stage fails in turn; the stages after it are never reached.
    for stage in [
        "security_check",
        "password_update",
        "revoke_all",
        "provider_logout",
    ] {
        let logs = LogBuffer::default();
        let writer = logs.clone();
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_ansi(false)
            .with_writer(move || writer.clone())
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);
        // Other tests hit the shared callsite on threads without a subscriber. Refresh
        // its cached interest and hit it once here; the warm-up line is filtered below.
        tracing::callsite::rebuild_interest_cache();
        crate::infrastructure::diagnostics::identity_flow_failed("test_warmup", "warmup");
        let (service, mut account, _keys, _dir) = fixture().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        account.endpoint = format!("http://{}", listener.local_addr().unwrap());
        sqlx::query("INSERT INTO cloud_account VALUES(1,?,?,?,?,1,1)")
            .bind(&account.endpoint)
            .bind(&account.account_id)
            .bind(&account.device_id)
            .bind(&account.credential_ref)
            .execute(&service.pool)
            .await
            .unwrap();
        let worker_paths: &[&str] = match stage {
            "security_check" | "password_update" => &["/v1/auth/security/check"],
            _ => &["/v1/auth/security/check", "/v1/session/revoke-all"],
        };
        let failing_path = match stage {
            "security_check" => "/v1/auth/security/check",
            "revoke_all" => "/v1/session/revoke-all",
            _ => "",
        };
        let worker_paths: Vec<String> = worker_paths.iter().map(|p| p.to_string()).collect();
        let failing = failing_path.to_string();
        let server = tokio::spawn(async move {
            for path in worker_paths {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut bytes = [0; 16384];
                let read = stream.read(&mut bytes).await.unwrap();
                assert!(std::str::from_utf8(&bytes[..read])
                    .unwrap()
                    .starts_with(&format!("POST {path} ")));
                let (status, body) = if path == failing {
                    ("503 Unavailable", r#"{"error":"identity_unavailable"}"#)
                } else {
                    ("200 OK", "{}")
                };
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            }
        });
        let mut responses = VecDeque::new();
        if stage != "security_check" {
            responses.push_back((
                "/user".into(),
                if stage == "password_update" {
                    Err("auth_password_rules".into())
                } else {
                    Ok(json!({}))
                },
            ));
        }
        if stage == "provider_logout" {
            responses.push_back((
                "/logout?scope=global".into(),
                Err("auth_provider_unavailable".into()),
            ));
        }
        let responses = Arc::new(Mutex::new(responses));
        let mut provider = Provider::new(config()).unwrap();
        provider.responses = Some(responses.clone());
        {
            let mut runtime = service.identity.lock().await;
            runtime.provider = Some(provider);
            runtime.tokens = Some(Tokens::parse(json!({"access_token":"eyJfixture.access.not-real","refresh_token":"fixture-refresh","expires_in":3600})).unwrap());
            runtime.state.recovery = true;
        }
        service
            .write_identity(
                &account,
                &StoredSession {
                    config: config(),
                    refresh_token: "fixture-refresh".into(),
                    shadow_token: "0".repeat(64),
                    expires_at: crate::cloud::service::now() + 3_600_000,
                    device_name: None,
                },
            )
            .unwrap();
        let result = service
            .auth_action(Action::Password {
                password: "synthetic-password-only".into(),
                confirmed: true,
            })
            .await;
        let (expected_error, expected_code) = match stage {
            "security_check" => ("identity_unavailable", "identity_unavailable"),
            "password_update" => ("auth_password_rules", "auth_password_rules"),
            "revoke_all" => (
                "auth_password_changed_revocation_pending",
                "identity_unavailable",
            ),
            _ => (
                "auth_password_changed_provider_logout_pending",
                "auth_provider_unavailable",
            ),
        };
        assert_eq!(result.unwrap_err(), expected_error, "{stage}");
        assert!(responses.lock().unwrap().is_empty(), "{stage}");
        server.await.unwrap();
        let output = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
        for secret in [
            "synthetic-password-only",
            "eyJ",
            "fixture-refresh",
            "0000000000",
            "127.0.0.1",
            "http",
            "@",
        ] {
            assert!(!output.contains(secret), "{stage}: {secret} logged");
        }
        let events: Vec<serde_json::Value> = output
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .filter(|event: &serde_json::Value| {
                event["fields"]["event"] == "identity_flow_failed"
                    && event["fields"]["stage"] != "test_warmup"
            })
            .collect();
        assert_eq!(events.len(), 1, "{stage}: {output}");
        let fields = events[0]["fields"].as_object().unwrap();
        let mut keys: Vec<_> = fields.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["code", "event", "stage"], "{stage}");
        assert_eq!(fields["stage"], stage);
        assert_eq!(fields["code"], expected_code, "{stage}");
        assert_eq!(events[0]["level"], "WARN");
    }
}

#[tokio::test]
async fn authenticator_action_failures_log_only_the_stage_and_code() {
    let logs = LogBuffer::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    // Other tests hit the shared callsite on threads without a subscriber. Refresh
    // its cached interest and hit it once here; the warm-up line is filtered below.
    tracing::callsite::rebuild_interest_cache();
    crate::infrastructure::diagnostics::identity_flow_failed("test_warmup", "warmup");
    let (service, _account, _keys, _dir) = fixture().await;
    let factor = uuid::Uuid::new_v4().to_string();
    let cases = [
        (
            Action::Enroll {
                name: "SHADOW TEST primary".into(),
                confirmed: false,
            },
            "enroll",
            "cloud_confirmation_required",
        ),
        (
            Action::Verify {
                factor: factor.clone(),
                code: "12345a".into(),
            },
            "verify",
            "auth_code_invalid",
        ),
        (
            Action::RemoveFactor {
                factor: factor.clone(),
                confirmed: false,
            },
            "remove_factor",
            "cloud_confirmation_required",
        ),
    ];
    let expected: Vec<(&str, &str)> = cases.iter().map(|(_, s, c)| (*s, *c)).collect();
    for (action, _, code) in cases {
        assert_eq!(service.auth_action(action).await.unwrap_err(), code);
    }
    // A password change logs its own stages, so the wrapper adds nothing for it.
    assert!(service
        .auth_action(Action::Password {
            password: "synthetic-password-only".into(),
            confirmed: false,
        })
        .await
        .is_err());
    let output = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    for secret in [
        factor.as_str(),
        "12345a",
        "SHADOW TEST primary",
        "synthetic-password-only",
    ] {
        assert!(!output.contains(secret), "{secret} logged");
    }
    let events: Vec<serde_json::Value> = output
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .filter(|event: &serde_json::Value| {
            event["fields"]["event"] == "identity_flow_failed"
                && event["fields"]["stage"] != "test_warmup"
        })
        .collect();
    assert_eq!(events.len(), expected.len(), "{output}");
    for (event, (stage, code)) in events.iter().zip(expected.iter()) {
        let fields = event["fields"].as_object().unwrap();
        let mut keys: Vec<_> = fields.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["code", "event", "stage"]);
        assert_eq!(fields["stage"], *stage);
        assert_eq!(fields["code"], *code);
        assert_eq!(event["level"], "WARN");
    }
}

#[tokio::test]
async fn sign_in_and_account_action_failures_log_only_the_stage_and_code() {
    let logs = LogBuffer::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    // Other tests hit the shared callsite on threads without a subscriber. Refresh
    // its cached interest and hit it once here; the warm-up line is filtered below.
    tracing::callsite::rebuild_interest_cache();
    crate::infrastructure::diagnostics::identity_flow_failed("test_warmup", "warmup");
    let (service, _account, _keys, _dir) = fixture().await;
    let endpoint = "https://cloud.example";
    let email = "synthetic-user@example.invalid";
    let password = "synthetic-password-only";
    let device = uuid::Uuid::new_v4().to_string();
    // Each fails before any network request: a blank PC name, no provider yet, or no confirmation.
    let cases = [
        (
            Action::SignIn {
                endpoint: endpoint.into(),
                email: email.into(),
                password: password.into(),
                device_name: "   ".into(),
            },
            "password_sign_in",
            "auth_device_name_invalid",
        ),
        (
            Action::SignUp {
                endpoint: endpoint.into(),
                email: email.into(),
                password: password.into(),
                device_name: " ".into(),
            },
            "sign_up",
            "auth_device_name_invalid",
        ),
        (
            Action::Google {
                endpoint: endpoint.into(),
                device_name: " ".into(),
            },
            "google_start",
            "auth_device_name_invalid",
        ),
        (
            Action::Recover {
                endpoint: endpoint.into(),
                email: email.into(),
                device_name: " ".into(),
            },
            "recover_request",
            "auth_device_name_invalid",
        ),
        (
            Action::Resend {
                email: email.into(),
            },
            "resend",
            "auth_sign_in_required",
        ),
        (
            Action::Security,
            "security_refresh",
            "auth_sign_in_required",
        ),
        (
            Action::LinkGoogle { confirmed: false },
            "link_google",
            "cloud_confirmation_required",
        ),
        (
            Action::UnlinkGoogle { confirmed: false },
            "unlink_google",
            "cloud_confirmation_required",
        ),
        (
            Action::LogoutAll { confirmed: false },
            "logout_all",
            "cloud_confirmation_required",
        ),
    ];
    let mut expected: Vec<(&str, &str)> = cases.iter().map(|(_, s, c)| (*s, *c)).collect();
    for (action, _, code) in cases {
        assert_eq!(service.auth_action(action).await.unwrap_err(), code);
    }
    // Cancelling cannot fail and logs nothing.
    assert!(service.auth_action(Action::Cancel).await.is_ok());
    assert_eq!(
        service.revoke_device(&device, false).await.unwrap_err(),
        "cloud_confirmation_required"
    );
    assert_eq!(
        service.sign_out(false).await.unwrap_err(),
        "cloud_confirmation_required"
    );
    expected.push(("revoke_device", "cloud_confirmation_required"));
    expected.push(("sign_out", "cloud_confirmation_required"));
    let output = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    for secret in [email, password, device.as_str(), "cloud.example", "@"] {
        assert!(!output.contains(secret), "{secret} logged");
    }
    let events: Vec<serde_json::Value> = output
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .filter(|event: &serde_json::Value| {
            event["fields"]["event"] == "identity_flow_failed"
                && event["fields"]["stage"] != "test_warmup"
        })
        .collect();
    assert_eq!(events.len(), expected.len(), "{output}");
    for (event, (stage, code)) in events.iter().zip(expected.iter()) {
        let fields = event["fields"].as_object().unwrap();
        let mut keys: Vec<_> = fields.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["code", "event", "stage"]);
        assert_eq!(fields["stage"], *stage);
        assert_eq!(fields["code"], *code);
        assert_eq!(event["level"], "WARN");
    }
}

/// Simulates a restart: the runtime keeps only the fixture provider (no endpoint,
/// device name or tokens), and the stored session carries `name`; `None` is a session
/// saved by an earlier version.
async fn restart_with_stored_name(
    service: &CloudService,
    account: &AccountBinding,
    name: Option<&str>,
) {
    sqlx::query("INSERT INTO cloud_account VALUES(1,?,?,?,?,1,1)")
        .bind(&account.endpoint)
        .bind(&account.account_id)
        .bind(&account.device_id)
        .bind(&account.credential_ref)
        .execute(&service.pool)
        .await
        .unwrap();
    {
        let mut runtime = service.identity.lock().await;
        runtime.endpoint.clear();
        runtime.device_name.clear();
        runtime.tokens = None;
    }
    service
        .write_identity(
            account,
            &StoredSession {
                config: config(),
                refresh_token: "stored-fixture-refresh".into(),
                shadow_token: "0".repeat(64),
                expires_at: 0,
                device_name: name.map(str::to_owned),
            },
        )
        .unwrap();
}
/// A background refresh, then a step-up code on an already verified factor.
fn refresh_then_step_up(factor: &str) -> Vec<(String, Result<serde_json::Value, String>)> {
    let user = json!({"email":"fixture@example.invalid","identities":[{"provider":"email"}],"factors":[{"id":factor,"friendly_name":"Primary","status":"verified"}]});
    vec![
        (
            "/token?grant_type=refresh_token".into(),
            Ok(token("renewed")),
        ),
        (
            format!("/factors/{factor}/challenge"),
            Ok(json!({"id":"challenge-1"})),
        ),
        (format!("/factors/{factor}/verify"), Ok(token("stepped-up"))),
        ("/user".into(), Ok(user)),
    ]
}
#[tokio::test]
async fn after_a_restart_refresh_and_step_up_send_the_stored_device_name() {
    let factor = uuid::Uuid::new_v4().to_string();
    let (service, account, queue, server, _dir) =
        renewal_fixture(refresh_then_step_up(&factor), 2).await;
    restart_with_stored_name(&service, &account, Some("Living Room PC")).await;
    let mut credentials = service.load(&account).unwrap();
    service
        .identity_connection(&account, &mut credentials)
        .await
        .unwrap();
    service
        .auth_action(Action::Verify {
            factor,
            code: "123456".into(),
        })
        .await
        .unwrap();
    assert_eq!(service.auth_state().await.unwrap().status, "signed_in");
    assert_eq!(server.await.unwrap(), ["Living Room PC", "Living Room PC"]);
    assert!(queue.lock().unwrap().is_empty());
    assert_eq!(
        service
            .read_identity(&account)
            .unwrap()
            .unwrap()
            .device_name
            .as_deref(),
        Some("Living Room PC")
    );
}
#[tokio::test]
async fn an_older_session_without_a_device_name_falls_back_and_notes_it_in_the_log() {
    let logs = LogBuffer::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    // Other tests hit the shared callsite on threads without a subscriber. Refresh
    // its cached interest and hit it once here; the warm-up line is filtered below.
    tracing::callsite::rebuild_interest_cache();
    crate::infrastructure::diagnostics::identity_device_name_fallback("test_warmup");
    let factor = uuid::Uuid::new_v4().to_string();
    let (service, account, queue, server, _dir) =
        renewal_fixture(refresh_then_step_up(&factor), 2).await;
    restart_with_stored_name(&service, &account, None).await;
    let mut credentials = service.load(&account).unwrap();
    service
        .identity_connection(&account, &mut credentials)
        .await
        .unwrap();
    service
        .auth_action(Action::Verify {
            factor,
            code: "123456".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        server.await.unwrap(),
        [FALLBACK_DEVICE_NAME, FALLBACK_DEVICE_NAME]
    );
    assert!(queue.lock().unwrap().is_empty());
    // The fallback is not saved as if it were chosen; a later sign-in stores the real one.
    assert!(service
        .read_identity(&account)
        .unwrap()
        .unwrap()
        .device_name
        .is_none());
    let output = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(!output.contains(FALLBACK_DEVICE_NAME), "{output}");
    let stages: Vec<String> = output
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .filter(|event| {
            event["fields"]["event"] == "identity_device_name_fallback"
                && event["fields"]["stage"] != "test_warmup"
        })
        .map(|event| {
            let fields = event["fields"].as_object().unwrap();
            let mut keys: Vec<_> = fields.keys().map(String::as_str).collect();
            keys.sort_unstable();
            assert_eq!(keys, ["event", "stage"]);
            fields["stage"].as_str().unwrap().to_owned()
        })
        .collect();
    assert_eq!(stages, ["session_exchange", "sign_in_exchange"], "{output}");
}
#[test]
fn login_device_names_follow_the_worker_rules_and_fall_back_only_when_missing() {
    assert_eq!(login_device_name(Some("My PC"), "test").unwrap(), "My PC");
    assert_eq!(
        login_device_name(None, "test").unwrap(),
        FALLBACK_DEVICE_NAME
    );
    assert_eq!(
        login_device_name(Some(""), "test").unwrap(),
        FALLBACK_DEVICE_NAME
    );
    let long = "x".repeat(81);
    for bad in ["   ", "line\nbreak", long.as_str()] {
        assert_eq!(
            login_device_name(Some(bad), "test").unwrap_err(),
            "auth_device_name_invalid"
        );
    }
}

#[tokio::test]
async fn log_out_all_devices_asks_the_server_to_revoke_this_pc() {
    let (service, mut account, _keys, _dir) = fixture().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    account.endpoint = format!("http://{}", listener.local_addr().unwrap());
    sqlx::query("INSERT INTO cloud_account VALUES(1,?,?,?,?,1,1)")
        .bind(&account.endpoint)
        .bind(&account.account_id)
        .bind(&account.device_id)
        .bind(&account.credential_ref)
        .execute(&service.pool)
        .await
        .unwrap();
    let server = tokio::spawn(async move {
        let mut bodies = Vec::new();
        for path in ["/v1/auth/security/check", "/v1/session/revoke-all"] {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = [0; 16384];
            let read = stream.read(&mut bytes).await.unwrap();
            let request = std::str::from_utf8(&bytes[..read]).unwrap().to_owned();
            assert!(request.starts_with(&format!("POST {path} ")));
            bodies.push(request);
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").await.unwrap();
        }
        bodies
    });
    let responses = Arc::new(Mutex::new(VecDeque::from([(
        "/logout?scope=global".into(),
        Ok(json!({})),
    )])));
    let mut provider = Provider::new(config()).unwrap();
    provider.responses = Some(responses.clone());
    {
        let mut runtime = service.identity.lock().await;
        runtime.provider = Some(provider);
        runtime.tokens = Some(Tokens::parse(json!({"access_token":"fixture-access-not-real","refresh_token":"fixture-refresh","expires_in":3600})).unwrap());
    }
    service
        .write_identity(
            &account,
            &StoredSession {
                config: config(),
                refresh_token: "fixture-refresh".into(),
                shadow_token: "0".repeat(64),
                expires_at: crate::cloud::service::now() + 3_600_000,
                device_name: None,
            },
        )
        .unwrap();
    // The local disconnect afterwards needs tables this fixture does not create;
    // only the requests sent to the server matter here.
    let _ = service
        .auth_action(Action::LogoutAll { confirmed: true })
        .await;
    let bodies = server.await.unwrap();
    let revoke = bodies[1].split("\r\n\r\n").nth(1).unwrap();
    let body: serde_json::Value = serde_json::from_str(revoke).unwrap();
    assert_eq!(body, json!({"confirm": true, "revokeDevice": true}));
    assert!(responses.lock().unwrap().is_empty());
}
