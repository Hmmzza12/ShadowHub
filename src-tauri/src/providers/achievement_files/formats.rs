//! What one local achievement file says: which achievements are unlocked and, when the file has a usable
//! time, when. Files are only read, never written. Every reader is forgiving: a file it cannot make sense of
//! gives nothing rather than an error, so one damaged file never hides another.
//!
//! Two shapes are known:
//! - JSON saves of Steam emulators: an object keyed by achievement name with `earned` and `earned_time`
//!   (or a list of such objects with a `name`). A file without any `earned` key is a definition list, not a
//!   save, and is never read as unlocks.
//! - INI files in several layouts, told apart by what they hold (see [`parse_ini`]).
use std::collections::BTreeMap;
use std::path::Path;

/// Files bigger than this are not achievement files.
pub const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;

/// One unlocked achievement in a file: its name as the file spells it, and the unlock time in milliseconds
/// when the file has a believable one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileUnlock {
    pub name: String,
    pub unlocked_at: Option<i64>,
}

/// How a file is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Json,
    Ini,
}

/// Reads a file of the given shape, or says why it could not be read (missing, not a file, too large,
/// locked or unreadable). A file it reads but finds nothing unlocked in gives an empty list.
pub fn read_checked(path: &Path, format: Format) -> Result<Vec<FileUnlock>, &'static str> {
    let meta = std::fs::metadata(path).map_err(|_| "missing")?;
    if !meta.is_file() {
        return Err("not_a_file");
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err("too_large");
    }
    let bytes = std::fs::read(path).map_err(|_| "unreadable")?;
    let text = decode(&bytes);
    let now = now_ms();
    Ok(match format {
        Format::Json => parse_json(&text, now),
        Format::Ini => parse_ini(&text, now),
    })
}

/// Reads a file of the given shape. Missing, unreadable, oversized or unknown files give nothing.
pub fn read(path: &Path, format: Format) -> Vec<FileUnlock> {
    read_checked(path, format).unwrap_or_default()
}

/// Text from UTF-8 (with or without a byte-order mark) or UTF-16 with a byte-order mark.
pub fn decode(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    let utf16 = |rest: &[u8], little: bool| {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| {
                if little {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            })
            .collect();
        String::from_utf16_lossy(&units)
    };
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .unwrap_or(0)
}

/// 2001-01-01: no Steam achievement was unlocked before this. Smaller numbers are not times (a 7-digit
/// value some files write is cut short, so it is shown without a time).
const EARLIEST_MS: i64 = 978_307_200_000;

/// A time in seconds (or already in milliseconds) as milliseconds, when it is believable: after 2001 and
/// no later than a day from now.
pub fn believable(value: f64, now: i64) -> Option<i64> {
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    let ms = if value >= 100_000_000_000.0 {
        value
    } else {
        value * 1000.0
    };
    if ms > i64::MAX as f64 {
        return None;
    }
    let ms = ms as i64;
    (EARLIEST_MS..=now.saturating_add(86_400_000))
        .contains(&ms)
        .then_some(ms)
}

fn time_text(text: &str, now: i64) -> Option<i64> {
    believable(text.trim().trim_matches('"').parse::<f64>().ok()?, now)
}

// ---- JSON ------------------------------------------------------------------------------------------------

pub fn parse_json(text: &str, now: i64) -> Vec<FileUnlock> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let earned = |entry: &serde_json::Value| match entry.get("earned") {
        Some(serde_json::Value::Bool(flag)) => Some(*flag),
        Some(serde_json::Value::Number(number)) => Some(number.as_f64().is_some_and(|n| n != 0.0)),
        Some(serde_json::Value::String(text)) => Some(matches!(
            text.trim().to_ascii_lowercase().as_str(),
            "1" | "true"
        )),
        _ => None,
    };
    let time = |entry: &serde_json::Value| {
        entry
            .get("earned_time")
            .and_then(|value| {
                value
                    .as_f64()
                    .or_else(|| value.as_str().and_then(|s| s.trim().parse().ok()))
            })
            .and_then(|value| believable(value, now))
    };
    let mut out = Vec::new();
    match &value {
        serde_json::Value::Object(map) => {
            for (name, entry) in map {
                if earned(entry) == Some(true) && !name.trim().is_empty() {
                    out.push(FileUnlock {
                        name: name.clone(),
                        unlocked_at: time(entry),
                    });
                }
            }
        }
        serde_json::Value::Array(items) => {
            for entry in items {
                let Some(name) = entry.get("name").and_then(|v| v.as_str()) else {
                    continue;
                };
                if earned(entry) == Some(true) && !name.trim().is_empty() {
                    out.push(FileUnlock {
                        name: name.to_owned(),
                        unlocked_at: time(entry),
                    });
                }
            }
        }
        _ => {}
    }
    out
}

// ---- INI -------------------------------------------------------------------------------------------------

type Sections = Vec<(String, BTreeMap<String, String>)>;

/// Sections in file order, each with its keys in lower case (the first `=` splits, quotes around a key go).
fn sections(text: &str) -> Sections {
    let mut out: Sections = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
            out.push((line[1..line.len() - 1].trim().to_owned(), BTreeMap::new()));
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim().trim_matches('"').to_owned();
        if key.is_empty() {
            continue;
        }
        if out.is_empty() {
            out.push((String::new(), BTreeMap::new()));
        }
        if let Some((_, values)) = out.last_mut() {
            values.insert(key, value.trim().to_owned());
        }
    }
    out
}

fn find<'a>(sections: &'a Sections, name: &str) -> Option<&'a BTreeMap<String, String>> {
    sections
        .iter()
        .find(|(section, _)| section.eq_ignore_ascii_case(name))
        .map(|(_, values)| values)
}

fn get<'a>(values: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
    values
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.as_str())
}

fn truthy(value: Option<&str>) -> bool {
    value.is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
}

/// A little-endian 32-bit number written as hex text (8 hex digits or more).
fn hex_le(text: &str) -> Option<u32> {
    let text = text.trim();
    if text.len() < 8 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut bytes = [0u8; 4];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(u32::from_le_bytes(bytes))
}

/// Sections that hold no achievement of their own.
const NOT_ACHIEVEMENTS: [&str; 6] = [
    "steamachievements",
    "steam",
    "stats",
    "achievementsunlocktimes",
    "state",
    "time",
];

/// Reads every known INI layout:
/// - `[State]` with `0101` per unlocked achievement and `[Time]` as little-endian hex seconds;
/// - `[Achievements]` whose values are `{unlocked = true, time = …}`, `1@…@time`, or `1` with the times in
///   `[AchievementsUnlockTimes]`;
/// - one section per achievement, unlocked by `Achieved`/`achieved` (1 or true), `HaveAchieved`, a hex
///   `State` of 1, or progress at its target; the time from `UnlockTime`, `unlocktime`, `timestamp`,
///   `TimeUnlocked`, `HaveAchievedTime` or a hex `Time`.
pub fn parse_ini(text: &str, now: i64) -> Vec<FileUnlock> {
    let sections = sections(text);
    let mut out = Vec::new();

    if let (Some(state), Some(times)) = (find(&sections, "State"), find(&sections, "Time")) {
        for (name, value) in state {
            if value.trim() == "0101" {
                out.push(FileUnlock {
                    name: name.clone(),
                    unlocked_at: get(times, name)
                        .and_then(hex_le)
                        .and_then(|s| believable(f64::from(s), now)),
                });
            }
        }
        return out;
    }

    if let Some(list) = find(&sections, "Achievements") {
        let times = find(&sections, "AchievementsUnlockTimes");
        for (name, value) in list {
            let value = value.trim();
            if let Some(inner) = value.strip_prefix('{').and_then(|v| v.strip_suffix('}')) {
                let mut unlocked = false;
                let mut at = None;
                for part in inner.split(',') {
                    let Some((key, val)) = part.split_once('=') else {
                        continue;
                    };
                    match key.trim().to_ascii_lowercase().as_str() {
                        "unlocked" => unlocked = truthy(Some(val)),
                        "time" => at = time_text(val, now),
                        _ => {}
                    }
                }
                if unlocked {
                    out.push(FileUnlock {
                        name: name.clone(),
                        unlocked_at: at,
                    });
                }
            } else if value.contains('@') {
                let parts: Vec<&str> = value.split('@').collect();
                if parts.first().is_some_and(|first| first.trim() == "1") {
                    out.push(FileUnlock {
                        name: name.clone(),
                        unlocked_at: parts.last().and_then(|last| time_text(last, now)),
                    });
                }
            } else if truthy(Some(value)) {
                out.push(FileUnlock {
                    name: name.clone(),
                    unlocked_at: times
                        .and_then(|times| get(times, name))
                        .and_then(|t| time_text(t, now)),
                });
            }
        }
        // The same file can still hold one section per achievement too.
    }

    for (name, values) in &sections {
        if name.is_empty()
            || NOT_ACHIEVEMENTS.contains(&name.to_ascii_lowercase().as_str())
            || name.eq_ignore_ascii_case("Achievements")
        {
            continue;
        }
        let hex_state = get(values, "State").and_then(hex_le);
        let unlocked = if let Some(state) = hex_state {
            state == 1
        } else {
            truthy(get(values, "Achieved"))
                || truthy(get(values, "HaveAchieved"))
                || truthy(get(values, "Unlocked"))
                || progress_done(values)
        };
        if !unlocked {
            continue;
        }
        let at = if hex_state.is_some() {
            get(values, "Time")
                .and_then(hex_le)
                .and_then(|s| believable(f64::from(s), now))
        } else {
            [
                "UnlockTime",
                "timestamp",
                "TimeUnlocked",
                "HaveAchievedTime",
                "Time",
            ]
            .iter()
            .find_map(|key| get(values, key).and_then(|t| time_text(t, now)))
        };
        out.push(FileUnlock {
            name: name.clone(),
            unlocked_at: at,
        });
    }
    out
}

/// Progress at its target (a few files only write that, not an unlocked flag).
fn progress_done(values: &BTreeMap<String, String>) -> bool {
    let number = |key| get(values, key).and_then(|v| v.trim().parse::<f64>().ok());
    matches!(
        (number("CurProgress"), number("MaxProgress")),
        (Some(current), Some(target)) if target > 0.0 && current >= target
    )
}
