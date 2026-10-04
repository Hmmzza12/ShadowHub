use crate::cloud::transport::Result;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::rand::{SecureRandom, SystemRandom};
use sha2::{Digest, Sha256};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use zeroize::Zeroizing;

pub struct Callback {
    listener: TcpListener,
    pub redirect: String,
    pub verifier: Zeroizing<String>,
    pub challenge: String,
    state: String,
}
fn random() -> Result<String> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "auth_random_unavailable")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
impl Callback {
    pub async fn bind() -> Result<Self> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| "auth_callback_unavailable")?;
        let port = listener
            .local_addr()
            .map_err(|_| "auth_callback_unavailable")?
            .port();
        let state = random()?;
        let verifier = Zeroizing::new(random()?);
        Ok(Self {
            listener,
            redirect: format!("http://127.0.0.1:{port}/auth/callback?state={state}"),
            challenge: URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
            verifier,
            state,
        })
    }
    pub async fn wait(&self, cancel: Arc<AtomicBool>) -> Result<Zeroizing<String>> {
        self.wait_for(cancel, Duration::from_secs(600)).await
    }
    async fn wait_for(
        &self,
        cancel: Arc<AtomicBool>,
        timeout: Duration,
    ) -> Result<Zeroizing<String>> {
        let deadline = tokio::time::Instant::now() + timeout;
        // Bounded socket lifetime, body size and number of requests. No token fragments accepted.
        for _ in 0..16 {
            let (mut socket, _) = loop {
                if cancel.load(Ordering::Acquire) {
                    return Err("auth_cancelled".into());
                }
                if tokio::time::Instant::now() >= deadline {
                    return Err("auth_callback_timeout".into());
                }
                match tokio::time::timeout(Duration::from_millis(250), self.listener.accept()).await
                {
                    Ok(result) => break result.map_err(|_| "auth_callback_unavailable")?,
                    Err(_) => continue,
                }
            };
            let mut bytes = Zeroizing::new(Vec::new());
            let received = tokio::time::timeout(Duration::from_secs(3), async {
                let mut part = [0; 1024];
                while !bytes.windows(4).any(|x| x == b"\r\n\r\n") {
                    let n = socket
                        .read(&mut part)
                        .await
                        .map_err(|_| "auth_callback_invalid")?;
                    if n == 0 || bytes.len() + n > 8192 {
                        return Err("auth_callback_invalid");
                    }
                    bytes.extend_from_slice(&part[..n]);
                }
                Ok(())
            })
            .await;
            if !matches!(received, Ok(Ok(()))) {
                continue;
            }
            let code = parse(&bytes, &self.redirect, &self.state);
            let content = if code.is_ok() {
                "Authentication received. Return to SHADOW HUB."
            } else {
                "This callback was rejected. Return to SHADOW HUB and retry."
            };
            let response=format!("HTTP/1.1 {}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{content}",if code.is_ok(){"200 OK"}else{"400 Bad Request"},content.len());
            let _ = tokio::time::timeout(
                Duration::from_secs(1),
                socket.write_all(response.as_bytes()),
            )
            .await;
            if cancel.load(Ordering::Acquire) {
                return Err("auth_cancelled".into());
            }
            return code;
        }
        Err("auth_callback_invalid".into())
    }
}
fn parse(bytes: &[u8], redirect: &str, state: &str) -> Result<Zeroizing<String>> {
    let raw = std::str::from_utf8(bytes).map_err(|_| "auth_callback_invalid")?;
    let mut lines = raw.split("\r\n");
    let parts: Vec<_> = lines.next().unwrap_or("").split(' ').collect();
    if parts.len() != 3
        || parts[0] != "GET"
        || parts[2] != "HTTP/1.1"
        || !parts[1].starts_with("/auth/callback?")
        || parts[1].contains(['#', '\\'])
    {
        return Err("auth_callback_invalid".into());
    }
    let expected = reqwest::Url::parse(redirect).map_err(|_| "auth_callback_invalid")?;
    let authority = format!(
        "127.0.0.1:{}",
        expected.port().ok_or("auth_callback_invalid")?
    );
    let hosts: Vec<_> = lines
        .filter_map(|line| line.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("host"))
        .collect();
    if hosts.len() != 1 || hosts[0].1.trim() != authority {
        return Err("auth_callback_invalid".into());
    }
    let url = expected
        .join(parts[1])
        .map_err(|_| "auth_callback_invalid")?;
    let pairs: Vec<_> = url.query_pairs().collect();
    if url.path() != "/auth/callback"
        || pairs.len() != 2
        || pairs
            .iter()
            .filter(|(k, v)| k == "state" && v == state)
            .count()
            != 1
    {
        return Err("auth_callback_invalid".into());
    }
    let code = pairs
        .iter()
        .find(|(k, _)| k == "code")
        .map(|(_, v)| v.as_ref())
        .ok_or("auth_callback_invalid")?;
    if code.is_empty()
        || code.len() > 2048
        || !code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("auth_callback_invalid".into());
    }
    Ok(Zeroizing::new(code.to_owned()))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn real_loopback_callback_is_single_use_and_timeout_is_bounded() {
        let callback = Callback::bind().await.unwrap();
        let port = reqwest::Url::parse(&callback.redirect)
            .unwrap()
            .port()
            .unwrap();
        let state = callback.state.clone();
        let task =
            tokio::spawn(async move { callback.wait(Arc::new(AtomicBool::new(false))).await });
        let mut socket = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        socket.write_all(format!("GET /auth/callback?state={state}&code=single-use HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).await.unwrap();
        assert_eq!(task.await.unwrap().unwrap().as_str(), "single-use");
        assert!(
            tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
                .await
                .is_err()
        );
        let expired = Callback::bind().await.unwrap();
        assert_eq!(
            expired
                .wait_for(Arc::new(AtomicBool::new(false)), Duration::ZERO)
                .await
                .unwrap_err(),
            "auth_callback_timeout"
        );
    }
    #[tokio::test]
    async fn pkce_uses_random_verifiers_and_callback_is_exact() {
        let a = Callback::bind().await.unwrap();
        let b = Callback::bind().await.unwrap();
        assert_ne!(a.verifier, b.verifier);
        assert_eq!(a.verifier.len(), 43);
        assert_eq!(a.challenge.len(), 43);
        let port = reqwest::Url::parse(&a.redirect).unwrap().port().unwrap();
        let good=format!("GET /auth/callback?state={}&code=provider-code HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n",a.state);
        assert_eq!(
            parse(good.as_bytes(), &a.redirect, &a.state)
                .unwrap()
                .as_str(),
            "provider-code"
        );
        for bad in [
            good.replace(&a.state, "wrong"),
            good.replace("/auth/callback?", "/wrong?"),
            good.replace("&code=", "&access_token="),
            good.replace("&code=provider-code", "&code=x&code=y"),
            good.replace("127.0.0.1:", "evil.test:"),
            good.replace("GET ", "POST "),
        ] {
            assert!(parse(bad.as_bytes(), &a.redirect, &a.state).is_err());
        }
        let cancel = Arc::new(AtomicBool::new(true));
        assert_eq!(a.wait(cancel).await.unwrap_err(), "auth_cancelled");
    }
}
