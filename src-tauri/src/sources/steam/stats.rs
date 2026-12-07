//! Steam's own local achievement files, read only:
//! `appcache\stats\UserGameStatsSchema_<appid>.bin` (what the achievements are: names, descriptions,
//! icons, hidden flags, progress) and `UserGameStats_<account>_<appid>.bin` (which are unlocked, when,
//! and the stat values progress is measured by). Both are binary KeyValues: a tag byte per entry
//! (0 sub-object, 1 string, 2 int32, 3 float32, 4 pointer, 5 wide string, 6 colour, 7 uint64, 8 end of
//! object, 10 int64), a zero-ended key, then the value.

use std::collections::{BTreeMap, HashMap};

const MAX_DEPTH: usize = 24;
const MAX_ENTRIES: usize = 400_000;

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Kv {
    Str(String),
    Int(i64),
    Float(f64),
    Object(Vec<(String, Kv)>),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StatsError;

impl std::fmt::Display for StatsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Steam's achievement file could not be read")
    }
}

impl std::error::Error for StatsError {}

struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
    entries: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8], StatsError> {
        let end = self.cursor.checked_add(count).ok_or(StatsError)?;
        let slice = self.bytes.get(self.cursor..end).ok_or(StatsError)?;
        self.cursor = end;
        Ok(slice)
    }

    fn cstring(&mut self) -> Result<String, StatsError> {
        let rest = self.bytes.get(self.cursor..).ok_or(StatsError)?;
        let length = rest.iter().position(|b| *b == 0).ok_or(StatsError)?;
        let text = String::from_utf8_lossy(&rest[..length]).into_owned();
        self.cursor += length + 1;
        Ok(text)
    }

    fn wide(&mut self) -> Result<String, StatsError> {
        let mut units = Vec::new();
        loop {
            let pair = self.take(2)?;
            let unit = u16::from_le_bytes([pair[0], pair[1]]);
            if unit == 0 {
                return Ok(String::from_utf16_lossy(&units));
            }
            units.push(unit);
            if units.len() > 65_536 {
                return Err(StatsError);
            }
        }
    }

    /// The entries of one object, up to its end tag (or the end of the input at the top level).
    fn object(&mut self, depth: usize) -> Result<Vec<(String, Kv)>, StatsError> {
        if depth > MAX_DEPTH {
            return Err(StatsError);
        }
        let mut out = Vec::new();
        loop {
            let Some(tag) = self.bytes.get(self.cursor).copied() else {
                return if depth == 0 { Ok(out) } else { Err(StatsError) };
            };
            self.cursor += 1;
            if tag == 8 {
                return Ok(out);
            }
            self.entries += 1;
            if self.entries > MAX_ENTRIES {
                return Err(StatsError);
            }
            let key = self.cstring()?;
            let value = match tag {
                0 => Kv::Object(self.object(depth + 1)?),
                1 => Kv::Str(self.cstring()?),
                2 | 4 | 6 => {
                    let b = self.take(4)?;
                    Kv::Int(i64::from(i32::from_le_bytes([b[0], b[1], b[2], b[3]])))
                }
                3 => {
                    let b = self.take(4)?;
                    Kv::Float(f64::from(f32::from_le_bytes([b[0], b[1], b[2], b[3]])))
                }
                5 => Kv::Str(self.wide()?),
                7 => {
                    let b = self.take(8)?;
                    let value =
                        u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
                    Kv::Int(i64::try_from(value).map_err(|_| StatsError)?)
                }
                10 => {
                    let b = self.take(8)?;
                    Kv::Int(i64::from_le_bytes([
                        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
                    ]))
                }
                _ => return Err(StatsError),
            };
            out.push((key, value));
        }
    }
}

pub(super) fn parse_kv(bytes: &[u8]) -> Result<Vec<(String, Kv)>, StatsError> {
    Reader {
        bytes,
        cursor: 0,
        entries: 0,
    }
    .object(0)
}

fn field<'a>(object: &'a [(String, Kv)], name: &str) -> Option<&'a Kv> {
    object
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value)
}

fn object<'a>(object: &'a [(String, Kv)], name: &str) -> Option<&'a [(String, Kv)]> {
    match field(object, name)? {
        Kv::Object(inner) => Some(inner),
        _ => None,
    }
}

/// A number the file stores as an integer, a float or a decimal string.
fn number(value: &Kv) -> Option<f64> {
    match value {
        Kv::Int(n) => Some(*n as f64),
        Kv::Float(f) if f.is_finite() => Some(*f),
        Kv::Str(s) => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        Kv::Float(_) | Kv::Object(_) => None,
    }
}

fn text(value: &Kv) -> Option<&str> {
    match value {
        Kv::Str(s) => Some(s.as_str()),
        _ => None,
    }
}

/// How far a stat-based achievement is: a stat's value against a target.
#[derive(Clone, Debug, PartialEq)]
pub struct ProgressSpec {
    pub stat_name: String,
    pub min: f64,
    pub max: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SchemaAchievement {
    /// The achievement's API name: its identity.
    pub api_name: String,
    pub display_name: String,
    pub description: Option<String>,
    pub hidden: bool,
    pub icon: Option<String>,
    pub icon_gray: Option<String>,
    /// The stat that holds this achievement's bit, and the bit's index (0 to 31).
    pub stat_id: u32,
    pub bit: u32,
    pub progress: Option<ProgressSpec>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct StatsSchema {
    pub achievements: Vec<SchemaAchievement>,
    /// Stat name to stat id, for the stats achievement progress is measured by.
    pub stat_ids: HashMap<String, u32>,
}

/// An icon file name as Steam stores it: a hash and an image extension, nothing that could be a path.
pub fn valid_icon_name(name: &str) -> bool {
    (5..=80).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
        && !name.starts_with('.')
        && !name.contains("..")
}

fn localized(object_value: Option<&Kv>, language: &str) -> Option<String> {
    match object_value? {
        Kv::Str(s) => Some(s.clone()),
        Kv::Object(entries) => {
            for wanted in [language, "english"] {
                if let Some(Kv::Str(s)) = field(entries, wanted) {
                    if !s.trim().is_empty() {
                        return Some(s.clone());
                    }
                }
            }
            entries
                .iter()
                .filter(|(key, _)| key != "token")
                .find_map(|(_, v)| text(v).filter(|s| !s.trim().is_empty()).map(str::to_owned))
        }
        _ => None,
    }
}

/// The achievements and stat names of a `UserGameStatsSchema_<appid>.bin`, in the given Steam language
/// (English when the file has no text in it).
pub fn parse_schema(bytes: &[u8], language: &str) -> Result<StatsSchema, StatsError> {
    let tree = parse_kv(bytes)?;
    let Some((_, Kv::Object(root))) = tree.first() else {
        return Err(StatsError);
    };
    let stats = object(root, "stats").unwrap_or(&[]);
    let mut schema = StatsSchema::default();
    for (stat_key, stat) in stats {
        let (Ok(stat_id), Kv::Object(stat)) = (stat_key.parse::<u32>(), stat) else {
            continue;
        };
        if let Some(name) = field(stat, "name").and_then(text) {
            schema.stat_ids.insert(name.to_owned(), stat_id);
        }
        let Some(bits) = object(stat, "bits") else {
            continue;
        };
        for (bit_key, bit) in bits {
            let (Ok(bit_index), Kv::Object(bit)) = (bit_key.parse::<u32>(), bit) else {
                continue;
            };
            if bit_index > 31 {
                continue;
            }
            let Some(api_name) = field(bit, "name")
                .and_then(text)
                .filter(|n| !n.trim().is_empty() && n.len() <= 512)
            else {
                continue;
            };
            let display = object(bit, "display").unwrap_or(&[]);
            let display_name = localized(field(display, "name"), language)
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| api_name.to_owned());
            let description = localized(field(display, "desc"), language)
                .map(|d| d.trim().to_owned())
                .filter(|d| !d.is_empty());
            let hidden = field(display, "hidden")
                .and_then(number)
                .is_some_and(|n| n >= 1.0);
            let icon_name = |key: &str| {
                field(display, key)
                    .and_then(text)
                    .filter(|n| valid_icon_name(n))
                    .map(str::to_owned)
            };
            let progress = object(bit, "progress").and_then(|p| {
                let value = object(p, "value")?;
                let stat_name = field(value, "operand1").and_then(text)?.to_owned();
                let max = field(p, "max_val").and_then(number)?;
                let min = field(p, "min_val").and_then(number).unwrap_or(0.0);
                (max > min).then_some(ProgressSpec {
                    stat_name,
                    min,
                    max,
                })
            });
            schema.achievements.push(SchemaAchievement {
                api_name: api_name.to_owned(),
                display_name,
                description,
                hidden,
                icon: icon_name("icon"),
                icon_gray: icon_name("icon_gray"),
                stat_id,
                bit: bit_index,
                progress,
            });
        }
    }
    schema
        .achievements
        .sort_by_key(|a| (a.stat_id, a.bit, a.api_name.clone()));
    Ok(schema)
}

/// What `UserGameStats_<account>_<appid>.bin` says: each stat's value (for an achievement stat, the
/// 32 unlock bits) and the unlock times by stat and bit.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UserStats {
    pub values: HashMap<u32, i64>,
    pub times: BTreeMap<(u32, u32), u32>,
}

pub fn parse_user_stats(bytes: &[u8]) -> Result<UserStats, StatsError> {
    let tree = parse_kv(bytes)?;
    let Some((_, Kv::Object(cache))) = tree.first() else {
        return Err(StatsError);
    };
    let mut out = UserStats::default();
    for (key, value) in cache {
        let (Ok(stat_id), Kv::Object(node)) = (key.parse::<u32>(), value) else {
            continue;
        };
        if let Some(data) = field(node, "data").and_then(number) {
            out.values.insert(stat_id, data as i64);
        }
        if let Some(times) = object(node, "AchievementTimes") {
            for (bit, time) in times {
                if let (Ok(bit), Some(time)) = (bit.parse::<u32>(), number(time)) {
                    if (0.0..=4_294_967_295.0).contains(&time) && bit <= 31 {
                        out.times.insert((stat_id, bit), time as u32);
                    }
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Builders for the binary form.
    fn obj(key: &str, inner: &[u8]) -> Vec<u8> {
        let mut out = vec![0];
        out.extend(key.as_bytes());
        out.push(0);
        out.extend(inner);
        out.push(8);
        out
    }
    fn string(key: &str, value: &str) -> Vec<u8> {
        let mut out = vec![1];
        out.extend(key.as_bytes());
        out.push(0);
        out.extend(value.as_bytes());
        out.push(0);
        out
    }
    fn int(key: &str, value: i32) -> Vec<u8> {
        let mut out = vec![2];
        out.extend(key.as_bytes());
        out.push(0);
        out.extend(value.to_le_bytes());
        out
    }
    fn join(parts: &[Vec<u8>]) -> Vec<u8> {
        parts.concat()
    }

    /// The layout of a real current schema: an app node holding `stats` (one ACHIEVEMENTS stat with
    /// bits, one INT stat), `version` and `gamename`.
    fn schema_fixture() -> Vec<u8> {
        let first = obj(
            "0",
            &join(&[
                string("name", "ACH_WIN"),
                obj(
                    "display",
                    &join(&[
                        obj(
                            "name",
                            &join(&[
                                string("english", "First win"),
                                string("german", "Erster Sieg"),
                            ]),
                        ),
                        obj("desc", &string("english", "Win a round.")),
                        int("hidden", 0),
                        string("icon", "0123456789abcdef0123456789abcdef01234567.jpg"),
                        string("icon_gray", "fedcba9876543210fedcba9876543210fedcba98.jpg"),
                    ]),
                ),
                obj(
                    "progress",
                    &join(&[
                        string("min_val", "0"),
                        string("max_val", "50"),
                        obj(
                            "value",
                            &join(&[string("operation", "statvalue"), string("operand1", "WINS")]),
                        ),
                    ]),
                ),
            ]),
        );
        let second = obj(
            "3",
            &join(&[
                string("name", "ACH_SECRET"),
                obj(
                    "display",
                    &join(&[
                        obj("name", &string("english", "Secret")),
                        obj("desc", &string("english", "  ")),
                        string("hidden", "1"),
                        string("icon", "../evil"),
                    ]),
                ),
            ]),
        );
        let achievements = obj(
            "1",
            &join(&[
                obj("bits", &join(&[first, second])),
                string("type", "ACHIEVEMENTS"),
            ]),
        );
        let wins = obj(
            "2",
            &join(&[
                string("name", "WINS"),
                string("type", "INT"),
                int("default", 0),
            ]),
        );
        obj(
            "1245620",
            &join(&[
                obj("stats", &join(&[achievements, wins])),
                int("version", 7),
                string("gamename", "Fixture"),
            ]),
        )
    }

    #[test]
    fn a_schema_gives_names_descriptions_hidden_icons_and_progress() {
        let schema = parse_schema(&schema_fixture(), "german").unwrap();
        assert_eq!(schema.achievements.len(), 2);
        let win = &schema.achievements[0];
        assert_eq!(win.api_name, "ACH_WIN");
        assert_eq!(win.display_name, "Erster Sieg");
        // No German text for the description: English is used.
        assert_eq!(win.description.as_deref(), Some("Win a round."));
        assert!(!win.hidden);
        assert_eq!(win.stat_id, 1);
        assert_eq!(win.bit, 0);
        assert_eq!(
            win.icon.as_deref(),
            Some("0123456789abcdef0123456789abcdef01234567.jpg")
        );
        assert_eq!(
            win.progress,
            Some(ProgressSpec {
                stat_name: "WINS".into(),
                min: 0.0,
                max: 50.0
            })
        );
        assert_eq!(schema.stat_ids["WINS"], 2);
        // A blank description is none, a hidden flag given as text counts, and an icon name that could
        // be a path is dropped.
        let secret = &schema.achievements[1];
        assert_eq!(secret.display_name, "Secret");
        assert_eq!(secret.description, None);
        assert!(secret.hidden);
        assert_eq!(secret.icon, None);
        assert_eq!(secret.bit, 3);
        // English is the fallback and the default.
        let english = parse_schema(&schema_fixture(), "english").unwrap();
        assert_eq!(english.achievements[0].display_name, "First win");
        assert_eq!(
            english.achievements[0].description.as_deref(),
            Some("Win a round.")
        );
    }

    #[test]
    fn user_stats_give_unlock_bits_times_and_stat_values() {
        let file = obj(
            "cache",
            &join(&[
                int("crc", 0),
                int("PendingChanges", 1),
                obj(
                    "1",
                    &join(&[
                        int("data", -2147483640),
                        int("state", 2),
                        obj(
                            "AchievementTimes",
                            &join(&[int("3", 1_788_816_083), int("0", 0)]),
                        ),
                    ]),
                ),
                obj("2", &join(&[int("data", 17), int("state", 2)])),
            ]),
        );
        let stats = parse_user_stats(&file).unwrap();
        assert_eq!(stats.values[&2], 17);
        // -2147483640 as 32 bits is 0x80000008: bits 3 and 31 are set.
        let bits = stats.values[&1] as i32 as u32;
        assert_eq!(bits & (1 << 3), 1 << 3);
        assert_eq!(bits & (1 << 0), 0);
        assert_eq!(stats.times[&(1, 3)], 1_788_816_083);
    }

    #[test]
    fn broken_files_are_errors_not_panics() {
        let good = schema_fixture();
        assert!(parse_schema(&good[..good.len() / 2], "english").is_err());
        assert!(parse_schema(&[], "english").is_err());
        assert!(parse_schema(&[9, b'x', 0], "english").is_err());
        assert!(parse_user_stats(&[1, 2, 3]).is_err());
        // A file nested far deeper than any real one is refused.
        let mut deep = Vec::new();
        for _ in 0..40 {
            deep.extend([0, b'a', 0]);
        }
        assert!(parse_kv(&deep).is_err());
    }

    #[test]
    fn icon_names_are_plain_file_names() {
        assert!(valid_icon_name(
            "0123456789abcdef0123456789abcdef01234567.jpg"
        ));
        assert!(!valid_icon_name("../x.jpg"));
        assert!(!valid_icon_name("a/b.jpg"));
        assert!(!valid_icon_name(".hidden"));
        assert!(!valid_icon_name(""));
    }
}
