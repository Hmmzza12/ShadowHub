//! One bounded request gate per provider, shared by search and refresh. Dropping the
//! future cancels sleeps/HTTP, allowing the coordinator to cancel without detached tasks.
use super::failure;
use crate::domain::ProviderError;
use reqwest::{Client, RequestBuilder};
use serde::de::DeserializeOwned;
use std::time::Duration;
use tokio::{
    sync::{Mutex, Semaphore},
    time::{sleep, sleep_until, Instant},
};

pub struct ProviderHttp {
    pub client: Client,
    next: Mutex<Instant>,
    slots: Semaphore,
    /// Until when the server asked to be left alone (a 429 with a long Retry-After).
    busy_until: std::sync::Mutex<Option<Instant>>,
}

impl ProviderHttp {
    pub fn new() -> Result<Self, ProviderError> {
        Ok(Self {
            client: Client::builder()
                .timeout(Duration::from_secs(20))
                .connect_timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .user_agent("SHADOW-HUB/0.1 (personal-library)")
                .build()
                .map_err(|_| failure("http_setup"))?,
            next: Mutex::new(Instant::now()),
            slots: Semaphore::new(2),
            busy_until: std::sync::Mutex::new(None),
        })
    }
    /// Whether the server's last "too many requests" still holds. For callers that ask for many things.
    pub fn is_busy(&self) -> bool {
        self.busy_until
            .lock()
            .is_ok_and(|until| until.is_some_and(|until| Instant::now() < until))
    }
    pub async fn json<T: DeserializeOwned>(
        &self,
        request: RequestBuilder,
    ) -> Result<T, ProviderError> {
        let _slot = self
            .slots
            .acquire()
            .await
            .map_err(|_| failure("cancelled"))?;
        for attempt in 0..3 {
            {
                let mut next = self.next.lock().await;
                sleep_until(*next).await;
                *next = Instant::now() + Duration::from_millis(260);
            }
            let result = request
                .try_clone()
                .ok_or(failure("request_invalid"))?
                .send()
                .await;
            let mut response = match result {
                Ok(r) => r,
                Err(_) => {
                    if attempt < 2 {
                        sleep(Duration::from_secs(1 << attempt)).await;
                        continue;
                    }
                    return Err(failure("network_unavailable"));
                }
            };
            let status = response.status().as_u16();
            if matches!(status, 401 | 403) {
                return Err(failure("credentials_rejected"));
            }
            if status == 429 || status >= 500 {
                if attempt == 2 {
                    return Err(failure(if status == 429 {
                        "rate_limited"
                    } else {
                        "provider_unavailable"
                    }));
                }
                let retry = response
                    .headers()
                    .get("retry-after")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|h| h.parse::<u64>().ok());
                // Do not retry earlier than a long server cooldown; report it instead.
                if retry.is_some_and(|s| s > 30)
                    || (response.headers().contains_key("retry-after") && retry.is_none())
                {
                    if let (429, Some(seconds), Ok(mut until)) =
                        (status, retry, self.busy_until.lock())
                    {
                        // At most an hour, whatever the server says.
                        *until = Some(Instant::now() + Duration::from_secs(seconds.min(3_600)));
                    }
                    return Err(failure("rate_limited"));
                }
                sleep(Duration::from_secs(
                    retry.unwrap_or(1 << attempt).max(1 << attempt),
                ))
                .await;
                continue;
            }
            if status == 404 {
                return Err(failure("not_found"));
            }
            if !response.status().is_success() {
                return Err(failure("request_rejected"));
            }
            if response.content_length().is_some_and(|n| n > 2_097_152) {
                return Err(failure("response_too_large"));
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| failure("network_unavailable"))?
            {
                if bytes.len() + chunk.len() > 2_097_152 {
                    return Err(failure("response_too_large"));
                }
                bytes.extend_from_slice(&chunk);
            }
            return serde_json::from_slice(&bytes).map_err(|_| failure("invalid_response"));
        }
        Err(failure("provider_unavailable"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex as StdMutex},
    };

    fn server(
        responses: Vec<String>,
    ) -> (
        String,
        Arc<StdMutex<Vec<std::time::Instant>>>,
        std::thread::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/fixture", listener.local_addr().unwrap());
        let times = Arc::new(StdMutex::new(Vec::new()));
        let captured = times.clone();
        let handle = std::thread::spawn(move || {
            for response in responses {
                let deadline = std::time::Instant::now() + Duration::from_secs(8);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(e)
                            if e.kind() == std::io::ErrorKind::WouldBlock
                                && std::time::Instant::now() < deadline =>
                        {
                            std::thread::sleep(Duration::from_millis(5))
                        }
                        Err(e) => panic!("fixture server: {e}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut buffer = [0; 4096];
                assert!(stream.read(&mut buffer).unwrap() > 0);
                captured.lock().unwrap().push(std::time::Instant::now());
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        (url, times, handle)
    }
    fn reply(status: u16, headers: &str, body: &str) -> String {
        format!("HTTP/1.1 {status} Test\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n{body}", body.len())
    }

    #[tokio::test]
    async fn rate_limit_backoff_and_spacing_are_bounded() {
        let http = ProviderHttp::new().unwrap();
        let (url, times, server) = server(vec![
            reply(429, "Retry-After: 1\r\n", ""),
            reply(200, "", "{\"success\":true}"),
            reply(200, "", "[]"),
        ]);
        let value: serde_json::Value = http.json(http.client.get(&url)).await.unwrap();
        assert_eq!(value["success"], true);
        let _: Vec<String> = http.json(http.client.get(&url)).await.unwrap();
        server.join().unwrap();
        let times = times.lock().unwrap();
        assert!(times[1].duration_since(times[0]) >= Duration::from_millis(950));
        assert!(times[2].duration_since(times[1]) >= Duration::from_millis(245));
    }
    #[tokio::test]
    async fn credentials_long_cooldowns_malformed_and_oversized_responses_are_safe() {
        for (response, code) in [
            (
                reply(401, "", "secret-from-provider"),
                "credentials_rejected",
            ),
            (reply(429, "Retry-After: 3600\r\n", ""), "rate_limited"),
            (
                reply(429, "Retry-After: Wed, 30 Sep 2026 10:00:00 GMT\r\n", ""),
                "rate_limited",
            ),
            (reply(200, "", "not-json secret"), "invalid_response"),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 9999999\r\nConnection: close\r\n\r\n".into(),
                "response_too_large",
            ),
        ] {
            let http = ProviderHttp::new().unwrap();
            let (url, _, server) = server(vec![response]);
            let result = http.json::<serde_json::Value>(http.client.get(url)).await;
            assert!(matches!(result, Err(ProviderError::Safe{code:c}) if c==code));
            server.join().unwrap();
        }
    }
    #[tokio::test]
    async fn dropping_request_cancels_retry_wait() {
        let http = ProviderHttp::new().unwrap();
        let (url, times, server) = server(vec![reply(429, "Retry-After: 30\r\n", "")]);
        assert!(tokio::time::timeout(
            Duration::from_millis(150),
            http.json::<serde_json::Value>(http.client.get(url))
        )
        .await
        .is_err());
        server.join().unwrap();
        assert_eq!(times.lock().unwrap().len(), 1);
    }
}
