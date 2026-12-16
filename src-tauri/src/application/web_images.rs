//! The artwork picker's Web source: an image search the person starts (opening the Web tab or pressing
//! Search), DuckDuckGo first and Google Images when DuckDuckGo gives nothing, with SafeSearch on. Neither has
//! an official image API, so both are read as a browser would and may stop answering when they change; the
//! picker then offers to open the search in the browser.
//!
//! - Searches are spaced at least two seconds apart, with a normal browser user agent.
//! - Only thumbnails are fetched for the list, from the providers' own thumbnail hosts, and never stored.
//! - The full picture is downloaded only when the person picks it, from the public internet only: https, the
//!   standard port, every redirect checked again, and an address that resolves to a private, loopback or
//!   link-local network is refused (the checked address is the one connected to).
//! - A web pick is kept on this PC only, like a file the person chose: it is never synced or uploaded.

use serde::Serialize;
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Semaphore};

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const SPACING: Duration = Duration::from_secs(2);
const MAX_RESULTS: usize = 80;
/// Largest thumbnail fetched for the list.
const MAX_THUMB: usize = 4 * 1024 * 1024;

/// One search result.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WebImage {
    /// The full picture (downloaded only when picked).
    pub image: String,
    /// The provider's thumbnail.
    pub thumb: String,
    /// The page the picture is on, when the provider says.
    pub page: Option<String>,
    /// The site's name, from the page (else the picture's own address).
    pub domain: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    /// "duckduckgo" or "google".
    pub provider: &'static str,
}

#[derive(Clone)]
pub struct WebImages {
    search: reqwest::Client,
    last: Arc<Mutex<Option<Instant>>>,
    thumbs: Arc<Semaphore>,
}

impl WebImages {
    pub fn new() -> Result<Self, String> {
        let search = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::limited(3))
            .user_agent(USER_AGENT)
            .build()
            .map_err(|_| "Web search could not be set up.".to_owned())?;
        Ok(Self {
            search,
            last: Arc::new(Mutex::new(None)),
            thumbs: Arc::new(Semaphore::new(4)),
        })
    }

    /// Searches for pictures: DuckDuckGo, else Google Images. `web_unavailable` when neither answers.
    pub async fn search(&self, query: &str) -> Result<Vec<WebImage>, String> {
        let query = query.trim();
        if query.is_empty() || query.chars().count() > 200 || query.chars().any(char::is_control) {
            return Err("web_bad_query".into());
        }
        self.wait_turn().await;
        if let Ok(found) = self.duckduckgo(query).await {
            if !found.is_empty() {
                return Ok(found);
            }
        }
        match self.google(query).await {
            Ok(found) if !found.is_empty() => Ok(found),
            _ => Err("web_unavailable".into()),
        }
    }

    /// At least two seconds between searches, however they are asked for.
    async fn wait_turn(&self) {
        let mut last = self.last.lock().await;
        if let Some(at) = *last {
            let since = at.elapsed();
            if since < SPACING {
                tokio::time::sleep(SPACING - since).await;
            }
        }
        *last = Some(Instant::now());
    }

    async fn duckduckgo(&self, query: &str) -> Result<Vec<WebImage>, String> {
        let page = self
            .search
            .get(address(
                "https://duckduckgo.com/",
                &[("q", query), ("iax", "images"), ("ia", "images")],
            )?)
            .send()
            .await
            .map_err(|_| "web_unavailable")?
            .text()
            .await
            .map_err(|_| "web_unavailable")?;
        let vqd = find_vqd(&page).ok_or("web_unavailable")?;
        let response: serde_json::Value = self
            .search
            .get(address(
                "https://duckduckgo.com/i.js",
                &[
                    ("l", "wt-wt"),
                    ("o", "json"),
                    ("q", query),
                    ("vqd", vqd.as_str()),
                    ("f", ",,,,,"),
                    // SafeSearch on.
                    ("p", "1"),
                ],
            )?)
            .header(reqwest::header::REFERER, "https://duckduckgo.com/")
            .send()
            .await
            .map_err(|_| "web_unavailable")?
            .json()
            .await
            .map_err(|_| "web_unavailable")?;
        let results = response
            .get("results")
            .and_then(|value| value.as_array())
            .ok_or("web_unavailable")?;
        let text = |value: &serde_json::Value, key: &str| {
            value
                .get(key)
                .and_then(|v| v.as_str())
                .map(str::to_owned)
                .unwrap_or_default()
        };
        let number = |value: &serde_json::Value, key: &str| {
            value
                .get(key)
                .and_then(|v| v.as_u64())
                .and_then(|n| u32::try_from(n).ok())
                .unwrap_or(0)
        };
        Ok(results
            .iter()
            .filter_map(|result| {
                let image = text(result, "image");
                let thumb = text(result, "thumbnail");
                let page = Some(text(result, "url")).filter(|page| page.starts_with("https://"));
                result_from(
                    image,
                    thumb,
                    page,
                    text(result, "title"),
                    number(result, "width"),
                    number(result, "height"),
                    "duckduckgo",
                )
            })
            .take(MAX_RESULTS)
            .collect())
    }

    async fn google(&self, query: &str) -> Result<Vec<WebImage>, String> {
        let html = self
            .search
            .get(address(
                "https://www.google.com/search",
                &[
                    ("q", query),
                    ("tbm", "isch"),
                    ("safe", "active"),
                    ("hl", "en"),
                ],
            )?)
            .send()
            .await
            .map_err(|_| "web_unavailable")?
            .text()
            .await
            .map_err(|_| "web_unavailable")?;
        Ok(google_results(&html))
    }

    /// A result's thumbnail, converted to PNG and not stored. Only the providers' thumbnail hosts.
    pub async fn thumbnail(&self, url: &str) -> Result<Vec<u8>, String> {
        let parsed = reqwest::Url::parse(url).map_err(|_| "web_bad_address")?;
        if !thumbnail_host(parsed.host_str().unwrap_or("")) {
            return Err("web_bad_address".into());
        }
        let _permit = self.thumbs.acquire().await.map_err(|_| "web_unavailable")?;
        let bytes = fetch_public(url, MAX_THUMB).await?;
        tokio::task::spawn_blocking(move || {
            crate::infrastructure::artwork::convert_pick(&bytes, (640, 640))
        })
        .await
        .map_err(|_| "This picture could not be opened.".to_owned())?
    }

    /// The full picture the person picked, from the public internet only (32 MB at most).
    pub async fn download(&self, url: &str) -> Result<Vec<u8>, String> {
        fetch_public(url, crate::infrastructure::artwork::MAX_PICK).await
    }
}

/// A provider's fixed address with these query words.
fn address(base: &str, pairs: &[(&str, &str)]) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(base).map_err(|_| "web_unavailable".to_owned())?;
    url.query_pairs_mut().extend_pairs(pairs.iter().copied());
    Ok(url)
}

/// The site's name from an address: its host without `www.`.
pub fn domain_of(url: &str) -> Option<String> {
    let host = reqwest::Url::parse(url)
        .ok()?
        .host_str()?
        .to_ascii_lowercase();
    Some(host.strip_prefix("www.").unwrap_or(&host).to_owned())
}

fn result_from(
    image: String,
    thumb: String,
    page: Option<String>,
    title: String,
    width: u32,
    height: u32,
    provider: &'static str,
) -> Option<WebImage> {
    if !image.starts_with("https://") || image.len() > 2048 || thumb.len() > 2048 {
        return None;
    }
    let thumb_ok = reqwest::Url::parse(&thumb)
        .ok()
        .is_some_and(|url| url.scheme() == "https" && thumbnail_host(url.host_str().unwrap_or("")));
    if !thumb_ok {
        return None;
    }
    let domain = page
        .as_deref()
        .and_then(domain_of)
        .or_else(|| domain_of(&image))?;
    Some(WebImage {
        image,
        thumb,
        page,
        domain,
        title: title.chars().take(160).collect(),
        width,
        height,
        provider,
    })
}

/// The providers' own thumbnail hosts: Bing's (DuckDuckGo's thumbnails), DuckDuckGo's proxy and Google's.
fn thumbnail_host(host: &str) -> bool {
    host.ends_with(".mm.bing.net")
        || host == "external-content.duckduckgo.com"
        || (host.starts_with("encrypted-tbn") && host.ends_with(".gstatic.com"))
}

/// DuckDuckGo's search token from its page (`vqd="4-…"`, `vqd='…'` or `vqd=4-…&`).
fn find_vqd(page: &str) -> Option<String> {
    let mut rest = page;
    while let Some(at) = rest.find("vqd") {
        rest = &rest[at + 3..];
        let value = rest.trim_start_matches(['=', ':', '"', '\'', ' ']);
        let token: String = value
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '-')
            .collect();
        if token.len() > 5 {
            return Some(token);
        }
    }
    None
}

/// Google Images' results from its page: each thumbnail `["https://encrypted-tbn…",h,w]` followed by the
/// original `["https://…",h,w]`. Anything else in the page is ignored.
fn google_results(html: &str) -> Vec<WebImage> {
    let mut found = Vec::new();
    let mut rest = html;
    let marker = "[\"https://encrypted-tbn";
    while let Some(at) = rest.find(marker) {
        rest = &rest[at + 1..];
        let Some((thumb, after)) = json_string_and_size(rest) else {
            continue;
        };
        let Some(next) = after.0.strip_prefix(",[") else {
            continue;
        };
        let Some((image, after_image)) = json_string_and_size(next) else {
            continue;
        };
        let (height, width) = after_image.1;
        if let Some(result) = result_from(
            image.clone(),
            thumb,
            None,
            String::new(),
            width,
            height,
            "google",
        ) {
            if !found
                .iter()
                .any(|known: &WebImage| known.image == result.image)
            {
                found.push(result);
            }
        }
        rest = after_image.0;
        if found.len() >= MAX_RESULTS {
            break;
        }
    }
    found
}

/// `"<string>",<height>,<width>]` at the start of `text`: the decoded string, what follows the `]`, and
/// the two numbers.
#[allow(clippy::type_complexity)]
fn json_string_and_size(text: &str) -> Option<(String, (&str, (u32, u32)))> {
    let body = text.strip_prefix('"')?;
    let mut end = None;
    let mut escaped = false;
    for (index, c) in body.char_indices() {
        if escaped {
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if c == '"' {
            end = Some(index);
            break;
        }
        if index > 4096 {
            return None;
        }
    }
    let end = end?;
    let decoded: String = serde_json::from_str(&format!("\"{}\"", &body[..end])).ok()?;
    let after = body[end + 1..].strip_prefix(',')?;
    let close = after.find(']')?;
    let mut numbers = after[..close].split(',').map(|n| n.trim().parse::<u32>());
    let height = numbers.next()?.ok()?;
    let width = numbers.next()?.ok()?;
    Some((decoded, (&after[close + 1..], (height, width))))
}

/// Downloads from the public internet only: https on the standard port with no user name, each host's
/// addresses checked (no private, loopback, link-local, shared or reserved network) and pinned for the
/// connection, at most three redirects, each checked again, and at most `max` bytes of a picture.
async fn fetch_public(url: &str, max: usize) -> Result<Vec<u8>, String> {
    let not_public = || "This picture's site is not on the public internet.".to_owned();
    let unreachable =
        || "The picture could not be downloaded. Check the connection and try again.".to_owned();
    let mut next =
        reqwest::Url::parse(url).map_err(|_| "This address is not a picture.".to_owned())?;
    for _ in 0..4 {
        if next.scheme() != "https"
            || !next.username().is_empty()
            || next.password().is_some()
            || next.port().is_some_and(|port| port != 443)
        {
            return Err("Only https pictures can be used.".into());
        }
        let host = next.host_str().ok_or_else(not_public)?.to_owned();
        let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 443))
            .await
            .map_err(|_| unreachable())?
            .collect();
        let Some(address) = addresses.first().copied() else {
            return Err(unreachable());
        };
        if addresses.iter().any(|a| !public(a.ip())) {
            return Err(not_public());
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(USER_AGENT)
            .resolve(&host, address)
            .build()
            .map_err(|_| unreachable())?;
        let mut response = client
            .get(next.clone())
            .send()
            .await
            .map_err(|_| unreachable())?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(unreachable)?;
            next = next.join(location).map_err(|_| unreachable())?;
            continue;
        }
        if !response.status().is_success() {
            return Err("The site did not send this picture.".into());
        }
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !(mime.is_empty()
            || mime.starts_with("image/")
            || matches!(
                mime.as_str(),
                "application/octet-stream" | "binary/octet-stream"
            ))
        {
            return Err("This address is a web page, not a picture.".into());
        }
        let too_big = || format!("This picture is larger than {} MB.", max / (1024 * 1024));
        if response.content_length().is_some_and(|n| n > max as u64) {
            return Err(too_big());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unreachable())? {
            if bytes.len() + chunk.len() > max {
                return Err(too_big());
            }
            bytes.extend_from_slice(&chunk);
        }
        return Ok(bytes);
    }
    Err("The picture's site redirected too many times.".into())
}

/// Whether an address is on the public internet.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || a == 0
                || a >= 240
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (18..20).contains(&b)))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return public(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || first == 0x2001 && v6.segments()[1] == 0x0db8
                || first == 0x0064 && v6.segments()[1] == 0xff9b)
        }
    }
}
