//! D101: what Steam's public store page (`appdetails`, no key) says that the game page's Overview shows: trailers and
//! screenshots, the system requirements, the languages and controller support. Only the store's own words and its own
//! picture and video hosts are kept; a panel with nothing in it is simply left out by the page.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::steam_store::plain_text;

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trailer {
    pub name: String,
    pub poster: Option<String>,
    pub mp4: Option<String>,
    pub webm: Option<String>,
    /// A stream (HLS) for a trailer that has no plain file.
    pub hls: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screenshot {
    pub thumb: String,
    pub full: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Requirement {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Requirements {
    pub minimum: Vec<Requirement>,
    pub recommended: Vec<Requirement>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Language {
    pub name: String,
    pub text: bool,
    pub voice: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub trailers: Vec<Trailer>,
    pub screenshots: Vec<Screenshot>,
    pub requirements: Requirements,
    pub languages: Vec<Language>,
    /// "full" or "partial" when the store says so.
    pub controller: Option<String>,
    /// When Steam's US store was asked for trailers because the person's own store lists none (Unix ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub us_asked_at: Option<i64>,
}

impl Overview {
    pub fn is_empty(&self) -> bool {
        self.trailers.is_empty()
            && self.screenshots.is_empty()
            && self.requirements.minimum.is_empty()
            && self.requirements.recommended.is_empty()
            && self.languages.is_empty()
            && self.controller.is_none()
    }
}

/// An address on Steam's own picture and video hosts, without its cache-busting query; anything else is dropped.
fn steam_media(url: &str) -> Option<String> {
    let mut parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    if parsed.scheme() != "https"
        || parsed.port().is_some()
        || !(host.ends_with(".steamstatic.com") || host == "steamcdn-a.akamaihd.net")
    {
        return None;
    }
    parsed.set_query(None);
    parsed.set_fragment(None);
    Some(parsed.to_string())
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

fn trailers(data: &Value) -> Vec<Trailer> {
    data.get("movies")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|movie| {
            let pick = |key: &str| {
                let files = movie.get(key)?;
                text(files, "max")
                    .or_else(|| text(files, "480"))
                    .and_then(steam_media)
            };
            let trailer = Trailer {
                name: plain_text(text(movie, "name").unwrap_or("Trailer"), 120)
                    .unwrap_or_else(|| "Trailer".into()),
                poster: text(movie, "thumbnail").and_then(steam_media),
                mp4: pick("mp4"),
                webm: pick("webm"),
                hls: text(movie, "hls_h264").and_then(steam_media),
            };
            (trailer.mp4.is_some() || trailer.webm.is_some() || trailer.hls.is_some())
                .then_some(trailer)
        })
        .take(4)
        .collect()
}

fn screenshots(data: &Value) -> Vec<Screenshot> {
    data.get("screenshots")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|shot| {
            Some(Screenshot {
                thumb: steam_media(text(shot, "path_thumbnail")?)?,
                full: steam_media(text(shot, "path_full")?)?,
            })
        })
        .take(16)
        .collect()
}

/// "Minimum" or "Recommended" requirements, which Steam writes as a little HTML list: `<li><strong>OS:</strong>
/// Windows 10</li>`.
pub fn requirement_rows(html: &str) -> Vec<Requirement> {
    html.split("<li>")
        .skip(1)
        .filter_map(|item| {
            let line = plain_text(item, 200)?;
            let (label, value) = line.split_once(':')?;
            let (label, value) = (label.trim(), value.trim());
            (!label.is_empty() && label.chars().count() <= 28 && !value.is_empty()).then(|| {
                Requirement {
                    label: label.to_owned(),
                    value: value.to_owned(),
                }
            })
        })
        .take(8)
        .collect()
}

/// `English<strong>*</strong>, French, …<br>…`: a star after a language marks full audio support.
pub fn language_rows(html: &str) -> Vec<Language> {
    html.split("<br>")
        .next()
        .unwrap_or("")
        .split(',')
        .filter_map(|part| {
            let voice = part.contains('*');
            let name = plain_text(&part.replace('*', ""), 60)?;
            Some(Language {
                name,
                text: true,
                voice,
            })
        })
        .take(40)
        .collect()
}

/// The trailers alone, of an answer that may hold nothing else.
pub fn parse_trailers(value: &Value, app_id: &str) -> Vec<Trailer> {
    value
        .get(app_id)
        .filter(|entry| entry.get("success").and_then(Value::as_bool) == Some(true))
        .and_then(|entry| entry.get("data"))
        .map(trailers)
        .unwrap_or_default()
}

/// `appdetails` for one app: `{ "<id>": { "success": true, "data": { ... } } }`. None when Steam has no page for it
/// or it says nothing the Overview shows.
pub fn parse_overview(value: &Value, app_id: &str) -> Option<Overview> {
    let entry = value.get(app_id)?;
    if entry.get("success")?.as_bool() != Some(true) {
        return None;
    }
    let data = entry.get("data")?;
    let requirements = |key: &str| {
        data.get("pc_requirements")
            .and_then(|r| r.get(key))
            .and_then(Value::as_str)
            .map(requirement_rows)
            .unwrap_or_default()
    };
    let overview = Overview {
        trailers: trailers(data),
        screenshots: screenshots(data),
        requirements: Requirements {
            minimum: requirements("minimum"),
            recommended: requirements("recommended"),
        },
        languages: text(data, "supported_languages")
            .map(language_rows)
            .unwrap_or_default(),
        controller: text(data, "controller_support")
            .filter(|kind| matches!(*kind, "full" | "partial"))
            .map(str::to_owned),
        us_asked_at: None,
    };
    (!overview.is_empty()).then_some(overview)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requirements_and_languages_are_read_from_the_stores_html() {
        let rows = requirement_rows(
            "<strong>Minimum:</strong><br><ul class=\"bb_ul\"><li><strong>OS:</strong> Windows 10 64-bit<br></li>\
             <li><strong>Memory:</strong> 16 GB RAM<br></li></ul>",
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(
            (rows[0].label.as_str(), rows[0].value.as_str()),
            ("OS", "Windows 10 64-bit")
        );
        let languages = language_rows(
            "English<strong>*</strong>, French<strong>*</strong>, Arabic<br><strong>*</strong>languages with full audio support",
        );
        assert_eq!(languages.len(), 3);
        assert!(languages[0].voice && languages[1].voice && !languages[2].voice);
        assert_eq!(languages[2].name, "Arabic");
    }

    #[test]
    fn only_steams_own_hosts_are_kept_and_the_query_is_dropped() {
        assert_eq!(
            steam_media("https://shared.akamai.steamstatic.com/a/b.jpg?t=12").as_deref(),
            Some("https://shared.akamai.steamstatic.com/a/b.jpg")
        );
        assert!(steam_media("https://evil.example.com/a.jpg").is_none());
        assert!(steam_media("http://shared.akamai.steamstatic.com/a.jpg").is_none());
    }
}
