//! Steam's app info cache (`appcache/appinfo.vdf`), read only for each app's client icon: the hash
//! that names the app's high-resolution `.ico` (up to 256 px), kept by Steam in `steam/games/<hash>.ico`
//! and on its CDN. The file is binary VDF; versions 27, 28 and 29 (29 keeps its keys in a string
//! table at the end of the file) are understood, anything else is not read.

use std::{collections::HashMap, path::Path};

/// The file is a few MB for most people; a damaged or unexpected file is never read whole.
const MAX_FILE: u64 = 512 * 1024 * 1024;

const TYPE_MAP: u8 = 0x00;
const TYPE_STRING: u8 = 0x01;
const TYPE_INT32: u8 = 0x02;
const TYPE_FLOAT: u8 = 0x03;
const TYPE_POINTER: u8 = 0x04;
const TYPE_WIDE_STRING: u8 = 0x05;
const TYPE_COLOR: u8 = 0x06;
const TYPE_UINT64: u8 = 0x07;
const TYPE_END: u8 = 0x08;
const TYPE_INT64: u8 = 0x0A;
const TYPE_END_ALT: u8 = 0x0B;

/// Each app's client icon hash (40 lower-case hex characters), by app id. `None` when the file is
/// missing, too large, of an unknown version or damaged.
pub fn client_icons(steam_root: &Path) -> Option<HashMap<u32, String>> {
    let path = steam_root.join("appcache").join("appinfo.vdf");
    let metadata = std::fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_FILE {
        return None;
    }
    parse(&std::fs::read(&path).ok()?)
}

fn parse(bytes: &[u8]) -> Option<HashMap<u32, String>> {
    let mut reader = Reader { bytes, at: 0 };
    let magic = reader.u32()?;
    let version = match magic {
        0x0756_4427 => 27,
        0x0756_4428 => 28,
        0x0756_4429 => 29,
        _ => return None,
    };
    reader.u32()?; // universe
    let strings = if version >= 29 {
        let offset = usize::try_from(reader.u64()?).ok()?;
        Some(string_table(bytes.get(offset..)?)?)
    } else {
        None
    };
    // app id, size; then (inside `size`) state, last update, token, SHA-1, change number and,
    // from version 28, the binary SHA-1.
    let header = if version >= 28 { 60 } else { 40 };
    let mut icons = HashMap::new();
    loop {
        let app = reader.u32()?;
        if app == 0 {
            break;
        }
        let size = usize::try_from(reader.u32()?).ok()?;
        let entry = reader.take(size)?;
        let Some(data) = entry.get(header..) else {
            continue;
        };
        let mut kv = Reader { bytes: data, at: 0 };
        if let Some(hash) = find_client_icon(&mut kv, strings.as_deref()) {
            icons.insert(app, hash);
        }
    }
    Some(icons)
}

fn string_table(bytes: &[u8]) -> Option<Vec<String>> {
    let mut reader = Reader { bytes, at: 0 };
    let count = usize::try_from(reader.u32()?).ok()?;
    let mut strings = Vec::with_capacity(count.min(1 << 20));
    for _ in 0..count {
        strings.push(reader.cstring()?);
    }
    Some(strings)
}

/// Walks one app's key values for `appinfo/common/clienticon`; nothing else is kept.
fn find_client_icon(reader: &mut Reader, strings: Option<&[String]>) -> Option<String> {
    let mut path: Vec<String> = Vec::new();
    let mut found = None;
    while reader.at < reader.bytes.len() {
        let kind = reader.u8()?;
        if kind == TYPE_END || kind == TYPE_END_ALT {
            if path.pop().is_none() {
                break;
            }
            continue;
        }
        let key = match strings {
            Some(table) => table.get(usize::try_from(reader.u32()?).ok()?)?.clone(),
            None => reader.cstring()?,
        };
        match kind {
            TYPE_MAP => {
                path.push(key);
                if path.len() > 64 {
                    return found;
                }
            }
            TYPE_STRING => {
                let value = reader.cstring()?;
                let in_common = path.last().is_some_and(|last| last == "common") && path.len() <= 2;
                if in_common && key == "clienticon" {
                    let hash = value.to_ascii_lowercase();
                    if hash.len() == 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                        found = Some(hash);
                    }
                }
            }
            TYPE_WIDE_STRING => {
                // UTF-16, ended by two zero bytes.
                loop {
                    let pair = reader.take(2)?;
                    if pair == [0, 0] {
                        break;
                    }
                }
            }
            TYPE_INT32 | TYPE_FLOAT | TYPE_POINTER | TYPE_COLOR => {
                reader.take(4)?;
            }
            TYPE_UINT64 | TYPE_INT64 => {
                reader.take(8)?;
            }
            _ => return found,
        }
    }
    found
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(count)?;
        let slice = self.bytes.get(self.at..end)?;
        self.at = end;
        Some(slice)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn cstring(&mut self) -> Option<String> {
        let rest = self.bytes.get(self.at..)?;
        let end = rest.iter().position(|&b| b == 0)?;
        let text = String::from_utf8_lossy(&rest[..end]).into_owned();
        self.at += end + 1;
        Some(text)
    }
}
