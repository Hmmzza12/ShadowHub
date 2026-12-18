//! An RPCS3 trophy set, read-only: `TROPCONF.SFM` (the list: names, grades, hidden) and `TROPUSR.DAT`
//! (which are unlocked, and when). Format notes follow SuccessStory's RPCS3 reader (MIT), rewritten here.
use std::{collections::BTreeMap, fs, path::Path};

const MAX_CONF_BYTES: u64 = 2 * 1024 * 1024;
const MAX_USR_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TROPHIES: usize = 512;
/// Microseconds between 1 January of year 1 and the Unix epoch (TROPUSR.DAT counts from year 1).
const YEAR_ONE_TO_UNIX_US: u64 = 62_135_596_800_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Grade {
    Platinum,
    Gold,
    Silver,
    Bronze,
}

impl Grade {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Platinum => "platinum",
            Self::Gold => "gold",
            Self::Silver => "silver",
            Self::Bronze => "bronze",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Trophy {
    pub id: u32,
    pub name: String,
    pub detail: Option<String>,
    pub hidden: bool,
    pub grade: Option<Grade>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrophyList {
    pub np_comm_id: Option<String>,
    pub title: Option<String>,
    pub trophies: Vec<Trophy>,
}

/// One trophy's state from TROPUSR.DAT: unlocked, and when (Unix milliseconds) when RPCS3 kept a time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrophyState {
    pub unlocked: bool,
    pub unlocked_at: Option<i64>,
}

fn read_text(path: &Path, max: u64) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > max {
        return None;
    }
    Some(String::from_utf8_lossy(&fs::read(path).ok()?).into_owned())
}

/// The set's game title, from its TROPCONF.SFM.
pub fn set_title(folder: &Path) -> Option<String> {
    read_list(folder).and_then(|list| list.title)
}

/// The trophy list of a set folder.
pub fn read_list(folder: &Path) -> Option<TrophyList> {
    parse_conf(&read_text(&folder.join("TROPCONF.SFM"), MAX_CONF_BYTES)?)
}

/// The unlock states of a set folder, by trophy id. Empty when RPCS3 has not written TROPUSR.DAT yet.
pub fn read_states(folder: &Path) -> BTreeMap<u32, TrophyState> {
    let path = folder.join("TROPUSR.DAT");
    let Ok(metadata) = fs::metadata(&path) else {
        return BTreeMap::new();
    };
    if !metadata.is_file() || metadata.len() > MAX_USR_BYTES {
        return BTreeMap::new();
    }
    fs::read(path)
        .map(|bytes| parse_usr(&bytes))
        .unwrap_or_default()
}

fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let Some(end) = tail.find(';').filter(|end| *end <= 10) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let entity = &tail[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => entity
                .strip_prefix("#x")
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|dec| dec.parse().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(character) => {
                out.push(character);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The text inside the first `<tag>…</tag>` of a piece of XML.
fn element(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let start = xml.find(&open)?;
    let after = &xml[start + open.len()..];
    // `<name>` but not `<name-x>`.
    if !after.starts_with('>') && !after.starts_with(' ') {
        return None;
    }
    let body_start = after.find('>')? + 1;
    let close = format!("</{tag}>");
    let body_end = after[body_start..].find(&close)? + body_start;
    let text = unescape(after[body_start..body_end].trim());
    (!text.is_empty()).then(|| text.chars().take(1024).collect())
}

fn attribute(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let end = tag[start..].find('"')? + start;
    Some(unescape(&tag[start..end]))
}

/// TROPCONF.SFM: generated XML, sometimes after a short binary header. Each `<trophy id ttype hidden>`
/// has a `<name>` and a `<detail>`.
pub fn parse_conf(text: &str) -> Option<TrophyList> {
    let start = text.find("<trophyconf")?;
    let xml = &text[start..];
    let mut trophies = Vec::new();
    let mut rest = xml;
    while let Some(at) = rest.find("<trophy ") {
        let block = &rest[at..];
        let tag_end = block.find('>')?;
        let tag = &block[..tag_end];
        let body_end = block.find("</trophy>").unwrap_or(block.len());
        let body = &block[tag_end + 1..body_end];
        rest = &block[tag_end + 1..];
        let Some(id) = attribute(tag, "id").and_then(|id| id.trim().parse::<u32>().ok()) else {
            continue;
        };
        let Some(name) = element(body, "name") else {
            continue;
        };
        let grade = match attribute(tag, "ttype").as_deref() {
            Some("P") => Some(Grade::Platinum),
            Some("G") => Some(Grade::Gold),
            Some("S") => Some(Grade::Silver),
            Some("B") => Some(Grade::Bronze),
            _ => None,
        };
        trophies.push(Trophy {
            id,
            name,
            detail: element(body, "detail"),
            hidden: attribute(tag, "hidden").as_deref() == Some("yes"),
            grade,
        });
        if trophies.len() >= MAX_TROPHIES {
            break;
        }
    }
    trophies.sort_by_key(|trophy| trophy.id);
    trophies.dedup_by_key(|trophy| trophy.id);
    let header = &xml[..xml.find("<trophy ").unwrap_or(xml.len())];
    Some(TrophyList {
        np_comm_id: element(header, "npcommid"),
        title: element(header, "title-name"),
        trophies,
    })
}

fn be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn be_u64(bytes: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(bytes.get(at..at + 8)?.try_into().ok()?))
}

/// TROPUSR.DAT (big-endian): a 48-byte header (magic, ?, table count, ?, reserved), then 32-byte table
/// headers (type, entry size, ?, entry count, offset, reserved). Type 6 holds one entry per trophy:
/// a 16-byte entry header, then the trophy id, its state (non-zero: unlocked), two unknown words and the
/// unlock time in microseconds since year 1.
pub fn parse_usr(bytes: &[u8]) -> BTreeMap<u32, TrophyState> {
    let mut states = BTreeMap::new();
    let Some(tables) = be_u32(bytes, 8) else {
        return states;
    };
    for table in 0..(tables.min(16) as usize) {
        let header = 48 + table * 32;
        let (Some(kind), Some(entry_size), Some(count), Some(offset)) = (
            be_u32(bytes, header),
            be_u32(bytes, header + 4),
            be_u32(bytes, header + 12),
            be_u64(bytes, header + 16),
        ) else {
            break;
        };
        if kind != 6 {
            continue;
        }
        let stride = 16 + entry_size as usize;
        let Ok(offset) = usize::try_from(offset) else {
            continue;
        };
        for index in 0..(count.min(MAX_TROPHIES as u32) as usize) {
            let entry = offset + index * stride;
            let body = entry + 16;
            let (Some(id), Some(state), Some(time)) = (
                be_u32(bytes, body),
                be_u32(bytes, body + 4),
                be_u64(bytes, body + 16),
            ) else {
                break;
            };
            let unlocked = state != 0;
            let unlocked_at = (unlocked && time > YEAR_ONE_TO_UNIX_US)
                .then(|| (time - YEAR_ONE_TO_UNIX_US) / 1000)
                .and_then(|ms| i64::try_from(ms).ok());
            states.insert(
                id,
                TrophyState {
                    unlocked,
                    unlocked_at,
                },
            );
        }
    }
    states
}

#[cfg(test)]
pub(crate) mod test_support {
    /// A TROPUSR.DAT with one type-6 table: (trophy id, unlocked, Unix ms).
    pub fn usr_bytes(entries: &[(u32, bool, i64)]) -> Vec<u8> {
        let mut out = vec![0_u8; 48];
        out[0..4].copy_from_slice(&0x818F_54AD_u32.to_be_bytes());
        out[8..12].copy_from_slice(&2_u32.to_be_bytes());
        let entry_size = 0x60_u32;
        let table4_offset = 48 + 2 * 32;
        let table6_offset = table4_offset;
        // Table 4 (trophy grades): unused here, empty.
        let mut table4 = vec![0_u8; 32];
        table4[0..4].copy_from_slice(&4_u32.to_be_bytes());
        table4[4..8].copy_from_slice(&0x50_u32.to_be_bytes());
        table4[16..24].copy_from_slice(&(table4_offset as u64).to_be_bytes());
        let mut table6 = vec![0_u8; 32];
        table6[0..4].copy_from_slice(&6_u32.to_be_bytes());
        table6[4..8].copy_from_slice(&entry_size.to_be_bytes());
        table6[12..16].copy_from_slice(&(entries.len() as u32).to_be_bytes());
        table6[16..24].copy_from_slice(&(table6_offset as u64).to_be_bytes());
        out.extend_from_slice(&table4);
        out.extend_from_slice(&table6);
        for (id, unlocked, at) in entries {
            let mut entry = vec![0_u8; 16 + entry_size as usize];
            entry[0..4].copy_from_slice(&6_u32.to_be_bytes());
            entry[4..8].copy_from_slice(&entry_size.to_be_bytes());
            entry[8..12].copy_from_slice(&id.to_be_bytes());
            entry[16..20].copy_from_slice(&id.to_be_bytes());
            entry[20..24].copy_from_slice(&u32::from(*unlocked).to_be_bytes());
            let time = (*at as u64) * 1000 + super::YEAR_ONE_TO_UNIX_US;
            entry[32..40].copy_from_slice(&time.to_be_bytes());
            out.extend_from_slice(&entry);
        }
        out
    }

    pub const CONF: &str = r#"<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<trophyconf version="1.0">
<npcommid>NPWR00450_00</npcommid>
<title-name>Demon&apos;s Souls</title-name>
<trophy id="000" hidden="no" ttype="P" pid="000"><name>Demon&apos;s Souls</name><detail>Get all trophies.</detail></trophy>
<trophy id="001" hidden="no" ttype="B" pid="000"><name>Rookie</name><detail>Reach the Nexus.</detail></trophy>
<trophy id="002" hidden="yes" ttype="G" pid="000"><name>Secret</name><detail>Keep playing.</detail></trophy>
</trophyconf>"#;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_list_with_grades_and_hidden() {
        let list = parse_conf(&format!("\0\0garbage{}", test_support::CONF)).unwrap();
        assert_eq!(list.np_comm_id.as_deref(), Some("NPWR00450_00"));
        assert_eq!(list.title.as_deref(), Some("Demon's Souls"));
        assert_eq!(list.trophies.len(), 3);
        assert_eq!(list.trophies[0].grade, Some(Grade::Platinum));
        assert_eq!(list.trophies[1].name, "Rookie");
        assert_eq!(list.trophies[1].detail.as_deref(), Some("Reach the Nexus."));
        assert!(list.trophies[2].hidden);
        assert_eq!(list.trophies[2].grade, Some(Grade::Gold));
    }

    #[test]
    fn reads_unlocks_and_their_times() {
        let at = 1_765_000_000_000_i64;
        let states = parse_usr(&test_support::usr_bytes(&[
            (0, false, 0),
            (1, true, at),
            (2, false, 0),
        ]));
        assert_eq!(states.len(), 3);
        assert!(!states[&0].unlocked);
        assert_eq!(
            states[&1],
            TrophyState {
                unlocked: true,
                unlocked_at: Some(at)
            }
        );
        assert!(parse_usr(b"short").is_empty());
    }
}
