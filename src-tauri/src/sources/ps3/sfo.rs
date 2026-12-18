//! PARAM.SFO: the small key/value file every PS3 game carries (title, title id, category).
use std::{fs, path::Path};

const MAX_SFO_BYTES: u64 = 64 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sfo {
    pub title: Option<String>,
    pub title_id: Option<String>,
    pub category: Option<String>,
}

/// Reads a PARAM.SFO file; None when it is missing, too big or not one.
pub fn read(path: &Path) -> Option<Sfo> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SFO_BYTES {
        return None;
    }
    parse(&fs::read(path).ok()?)
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// The SFO layout: a 20-byte header (`\0PSF`, version, key table start, data table start, entry count),
/// then 16-byte index entries (key offset, format, length, maximum length, data offset).
pub fn parse(bytes: &[u8]) -> Option<Sfo> {
    if bytes.get(0..4)? != b"\0PSF" {
        return None;
    }
    let key_start = u32_at(bytes, 8)? as usize;
    let data_start = u32_at(bytes, 12)? as usize;
    let count = (u32_at(bytes, 16)? as usize).min(256);
    let mut sfo = Sfo::default();
    for index in 0..count {
        let entry = 20 + index * 16;
        let key_offset = u16_at(bytes, entry)? as usize;
        let format = u16_at(bytes, entry + 2)?;
        let length = u32_at(bytes, entry + 4)? as usize;
        let data_offset = u32_at(bytes, entry + 12)? as usize;
        let key_bytes = bytes.get(key_start + key_offset..)?;
        let key_end = key_bytes.iter().position(|b| *b == 0)?;
        let key = std::str::from_utf8(&key_bytes[..key_end]).ok()?;
        // 0x0204 is UTF-8 text with its terminating zero; other formats are not needed here.
        if format != 0x0204 && format != 0x0004 {
            continue;
        }
        let value =
            bytes.get(data_start + data_offset..data_start + data_offset + length.min(4096))?;
        let end = value.iter().position(|b| *b == 0).unwrap_or(value.len());
        let text = String::from_utf8_lossy(&value[..end]).trim().to_owned();
        if text.is_empty() {
            continue;
        }
        match key {
            "TITLE" => sfo.title = Some(text.replace(['\n', '\r'], " ")),
            "TITLE_ID" => sfo.title_id = Some(text),
            "CATEGORY" => sfo.category = Some(text),
            _ => {}
        }
    }
    Some(sfo)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_title_title_id_and_category() {
        let bytes = super::super::test_support::sfo_bytes(&[
            ("APP_VER", "01.00"),
            ("CATEGORY", "DG"),
            ("TITLE", "Demon's Souls"),
            ("TITLE_ID", "BLUS30443"),
        ]);
        let sfo = parse(&bytes).unwrap();
        assert_eq!(sfo.title.as_deref(), Some("Demon's Souls"));
        assert_eq!(sfo.title_id.as_deref(), Some("BLUS30443"));
        assert_eq!(sfo.category.as_deref(), Some("DG"));
        assert!(parse(b"nope").is_none());
    }
}
