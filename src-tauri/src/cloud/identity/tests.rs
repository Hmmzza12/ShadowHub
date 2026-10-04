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
                assert!(std::str::from_utf8(&bytes[..read])
                    .unwrap()
                    .starts_with(&format!("POST {path} ")));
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
            Ok(json!({"id":factor,"totp":{"secret":"SYNTHETIC-SEED","qr_code":"<svg/>"}})),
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
