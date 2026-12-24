//! "New version available": reads one small public file with the latest version number and a short line, at
//! most once a day. It downloads and installs nothing, sends nothing about the person or their games, and
//! says nothing when the file can't be read.
use semver::Version;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::{cmp::Ordering, sync::Arc, time::Duration};

/// The small file: `{"version": "0.10.0", "text": "One short line."}`. Https only. While it is empty, the
/// app checks nothing and Settings says so.
const LATEST_VERSION_FILE: &str = "https://shadowhub-launcher.pages.dev/version.json";
/// What Download and What's new open. Fixed here: the file can never choose a page. Both are needed, with
/// the address above, before the app checks anything.
const DOWNLOAD_PAGE: &str = "https://shadowhub-launcher.pages.dev/download";
const WHATS_NEW_PAGE: &str = "https://shadowhub-launcher.pages.dev/changelog";

/// Development builds only, with SHADOW_HUB_VERSION_TEST=1: the same three on this PC, for a test file.
#[cfg(debug_assertions)]
const TEST_ADDRESSES: [&str; 3] = [
    "http://127.0.0.1:8798/version.json",
    "http://127.0.0.1:8798/download",
    "http://127.0.0.1:8798/whats-new",
];

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES: usize = 4 * 1024;
const MAX_VERSION_CHARS: usize = 64;
/// The file's line is shown as plain text, cut to this many characters.
pub const MAX_TEXT_CHARS: usize = 140;

#[derive(Clone, Copy)]
pub struct Addresses {
    pub file: &'static str,
    pub download: &'static str,
    pub whats_new: &'static str,
}

impl Addresses {
    /// This build's own addresses, or none while they are empty.
    pub fn built_in() -> Option<Self> {
        #[cfg(debug_assertions)]
        if std::env::var("SHADOW_HUB_VERSION_TEST").is_ok_and(|on| on == "1") {
            let [file, download, whats_new] = TEST_ADDRESSES;
            return Some(Self {
                file,
                download,
                whats_new,
            });
        }
        let all = Self {
            file: LATEST_VERSION_FILE,
            download: DOWNLOAD_PAGE,
            whats_new: WHATS_NEW_PAGE,
        };
        [all.file, all.download, all.whats_new]
            .iter()
            .all(|address| allowed(address))
            .then_some(all)
    }
}

/// Https only. A development build may also read this PC's own test server.
fn allowed(address: &str) -> bool {
    reqwest::Url::parse(address).is_ok_and(|url| {
        url.scheme() == "https"
            || (cfg!(debug_assertions)
                && url.scheme() == "http"
                && url.host_str() == Some("127.0.0.1"))
    })
}

#[derive(Deserialize)]
struct LatestFile {
    version: String,
    #[serde(default)]
    text: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct NewVersion {
    pub version: String,
    /// The file's own line: plain text, already cut to its limit.
    pub text: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct NoticeSettings {
    /// False while this build has no address to read.
    pub available: bool,
    pub enabled: bool,
}

/// What "Check now" found.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Checked {
    Newest,
    Newer(NewVersion),
    Failed,
}

#[derive(Clone, Copy)]
pub enum Page {
    Download,
    WhatsNew,
}

#[derive(Clone)]
pub struct VersionNotice {
    pool: SqlitePool,
    addresses: Option<Addresses>,
    current: Version,
    client: Option<reqwest::Client>,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl VersionNotice {
    pub fn new(
        pool: SqlitePool,
        current: &str,
        addresses: Option<Addresses>,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Result<Self, String> {
        let addresses = addresses.filter(|a| allowed(a.file));
        let client = addresses.map(|a| {
            reqwest::Client::builder()
                .https_only(a.file.starts_with("https:"))
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                // The same for everyone: no version, no PC, no person.
                .user_agent("SHADOW-HUB")
                .build()
        });
        Ok(Self {
            pool,
            addresses,
            current: Version::parse(current).map_err(|_| "This version has no number.")?,
            client: client
                .transpose()
                .map_err(|_| "The version check could not be prepared.")?,
            now,
        })
    }

    pub async fn settings(&self) -> Result<NoticeSettings, String> {
        Ok(NoticeSettings {
            available: self.addresses.is_some(),
            enabled: self.enabled().await?,
        })
    }

    pub async fn set_enabled(&self, on: bool) -> Result<(), String> {
        self.write(sqlx::query("UPDATE version_notice SET enabled=? WHERE singleton=1").bind(on))
            .await
    }

    /// The newer version to tell about, or nothing. Reads the file first when a day has passed.
    pub async fn notice(&self) -> Result<Option<NewVersion>, String> {
        if self.addresses.is_none() || !self.enabled().await? {
            return Ok(None);
        }
        let now = (self.now)();
        // The day starts when the app asks, whatever the answer. A clock set back never stops the checks.
        let due = sqlx::query(
            "UPDATE version_notice SET checked_at=?1 WHERE singleton=1 \
             AND (checked_at IS NULL OR checked_at>?1 OR checked_at<=?1-?2)",
        )
        .bind(now)
        .bind(DAY_MS)
        .execute(&self.pool)
        .await
        .map_err(unreadable)?
        .rows_affected()
            == 1;
        if due {
            if let Some(latest) = self.read().await {
                self.keep(&latest).await?;
            }
        }
        let (latest, text, hidden) =
            sqlx::query_as::<_, (Option<String>, String, Option<String>)>(
                "SELECT latest_version,latest_text,hidden_version FROM version_notice WHERE singleton=1",
            )
            .fetch_one(&self.pool)
            .await
            .map_err(unreadable)?;
        let parse = |version: Option<String>| version.and_then(|v| Version::parse(&v).ok());
        Ok(parse(latest)
            .filter(|latest| newer(latest, &self.current))
            .filter(|latest| parse(hidden).is_none_or(|hidden| newer(latest, &hidden)))
            .map(|latest| NewVersion {
                version: latest.to_string(),
                text,
            }))
    }

    /// "Check now": asked for by the person, so it doesn't wait for the day to pass.
    pub async fn check_now(&self) -> Result<Checked, String> {
        if self.addresses.is_none() {
            return Ok(Checked::Failed);
        }
        self.write(
            sqlx::query("UPDATE version_notice SET checked_at=? WHERE singleton=1")
                .bind((self.now)()),
        )
        .await?;
        let Some((version, text)) = self.read().await else {
            return Ok(Checked::Failed);
        };
        self.keep(&(version.clone(), text.clone())).await?;
        Ok(if newer(&version, &self.current) {
            Checked::Newer(NewVersion {
                version: version.to_string(),
                text,
            })
        } else {
            Checked::Newest
        })
    }

    /// "Not now": this version is not mentioned again; the next one is.
    pub async fn hide(&self, version: &str) -> Result<(), String> {
        let version = parse_version(version).ok_or("That is not a version.")?;
        self.write(
            sqlx::query("UPDATE version_notice SET hidden_version=? WHERE singleton=1")
                .bind(version.to_string()),
        )
        .await
    }

    /// The fixed page of this build.
    pub fn page(&self, page: Page) -> Option<&'static str> {
        self.addresses.map(|a| match page {
            Page::Download => a.download,
            Page::WhatsNew => a.whats_new,
        })
    }

    async fn enabled(&self) -> Result<bool, String> {
        sqlx::query_scalar("SELECT enabled FROM version_notice WHERE singleton=1")
            .fetch_one(&self.pool)
            .await
            .map_err(unreadable)
    }

    async fn keep(&self, (version, text): &(Version, String)) -> Result<(), String> {
        self.write(
            sqlx::query(
                "UPDATE version_notice SET latest_version=?,latest_text=? WHERE singleton=1",
            )
            .bind(version.to_string())
            .bind(text),
        )
        .await
    }

    async fn write(
        &self,
        query: sqlx::query::Query<'_, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
    ) -> Result<(), String> {
        query
            .execute(&self.pool)
            .await
            .map(|_| ())
            .map_err(|_| "That could not be saved.".to_owned())
    }

    /// The file, or nothing when it is offline, slow, too big or not what it should be.
    async fn read(&self) -> Option<(Version, String)> {
        let mut response = self
            .client
            .as_ref()?
            .get(self.addresses?.file)
            .send()
            .await
            .ok()?;
        if response.status() != reqwest::StatusCode::OK {
            return None;
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if body.len() + chunk.len() > MAX_FILE_BYTES {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        parse_file(&body)
    }
}

fn unreadable(_: sqlx::Error) -> String {
    "The version setting could not be read.".to_owned()
}

/// Newer by the rules of version numbers: 0.10.0 is after 0.9.0, and a beta comes before its final version.
/// What follows a "+" doesn't count.
fn newer(version: &Version, than: &Version) -> bool {
    version.cmp_precedence(than) == Ordering::Greater
}

fn parse_version(text: &str) -> Option<Version> {
    let text = text.trim();
    let text = text.strip_prefix(['v', 'V']).unwrap_or(text);
    if text.chars().count() > MAX_VERSION_CHARS {
        return None;
    }
    let mut version = Version::parse(text).ok()?;
    version.build = semver::BuildMetadata::EMPTY;
    Some(version)
}

fn parse_file(body: &[u8]) -> Option<(Version, String)> {
    // Some editors put a byte order mark at the start.
    let body = body.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(body);
    let file: LatestFile = serde_json::from_slice(body).ok()?;
    Some((parse_version(&file.version)?, plain_line(&file.text)))
}

/// One line of plain text: no line breaks, control or direction-changing characters, and never too long.
fn plain_line(text: &str) -> String {
    let clean: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}')
        })
        .collect();
    let line = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= MAX_TEXT_CHARS {
        return line;
    }
    let cut: String = line.chars().take(MAX_TEXT_CHARS - 1).collect();
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_compared_as_versions() {
        let after =
            |a: &str, b: &str| newer(&parse_version(a).unwrap(), &parse_version(b).unwrap());
        assert!(after("0.10.0", "0.9.0"));
        assert!(!after("0.9.0", "0.10.0"));
        assert!(after("0.10.0", "0.10.0-beta.1"));
        assert!(!after("0.10.0-beta.1", "0.10.0"));
        assert!(after("0.10.0-beta.10", "0.10.0-beta.9"));
        assert!(after("0.10.0-beta.1", "0.9.0"));
        assert!(!after("0.9.0", "0.9.0"));
        assert!(!after("0.9.0+build.7", "0.9.0"));
        assert!(after("v1.0.0", "0.99.99"));
    }

    #[test]
    fn only_a_good_small_file_is_read() {
        let read = |text: &str| parse_file(text.as_bytes()).map(|(v, t)| (v.to_string(), t));
        assert_eq!(
            read("\u{FEFF}{\"version\":\"0.10.0\",\"text\":\"Faster  covers.\\nMore.\",\"url\":\"https://x.test\"}"),
            Some(("0.10.0".into(), "Faster covers. More.".into()))
        );
        assert_eq!(
            read("{\"version\":\"0.10.0\"}"),
            Some(("0.10.0".into(), String::new()))
        );
        for bad in [
            "",
            "<html>",
            "[]",
            "{\"text\":\"x\"}",
            "{\"version\":\"new\"}",
            "{\"version\":\"0.10\"}",
            "{\"version\":10}",
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_line_is_plain_and_never_too_long() {
        assert_eq!(plain_line("a\u{202E}b\u{0007}c\td"), "abc d");
        let long = plain_line(&"word ".repeat(100));
        assert!(long.chars().count() <= MAX_TEXT_CHARS && long.ends_with('…'));
    }

    #[test]
    fn only_https_or_this_pc_in_development() {
        assert!(allowed("https://example.com/version.json"));
        assert!(!allowed("http://example.com/version.json"));
        assert!(!allowed("http://127.0.0.1.example.com/version.json"));
        assert!(!allowed("file:///C:/version.json"));
        assert!(!allowed(""));
        // The addresses go in together: a half-filled set would show buttons that open nothing.
        let set = [LATEST_VERSION_FILE, DOWNLOAD_PAGE, WHATS_NEW_PAGE];
        assert!(
            set.iter().all(|a| a.is_empty()) || set.iter().all(|a| a.starts_with("https://")),
            "fill in all three addresses, https only"
        );
    }
}
