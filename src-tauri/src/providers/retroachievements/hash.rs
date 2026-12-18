//! Which RetroAchievements system each of the app's systems is, and how RetroAchievements identifies a
//! ROM of it ("Game Identification Methods by Console", RetroAchievements/docs). Cartridge systems whose
//! rule is simple are matched by hash; disc systems and the rest are matched by name and system.
use std::{fs::File, io::Read, path::Path};

use md5::{Digest, Md5};

/// The largest ROM hashed (a Nintendo 64 cartridge is 64 MB at most).
pub const MAX_HASH_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    /// MD5 of the whole file.
    Whole,
    /// SNES: a 512-byte copier header is skipped when the size is 512 more than a multiple of 8 KB.
    SnesHeader,
    /// Nintendo 64: MD5 of the big-endian (.z64) byte order.
    N64,
    /// Matched by name and system (discs, and systems whose rule is not a plain file hash).
    Name,
}

/// An app system's RetroAchievements console ids and how its ROMs are identified. The ids are
/// RetroAchievements' own, as listed in rcheevos' `rc_consoles.h` (checked December 2026).
pub fn system(platform: &str) -> Option<(&'static [i64], Method)> {
    Some(match platform {
        "mega-drive" => (&[1], Method::Whole),
        "nintendo-64" => (&[2], Method::N64),
        "snes" => (&[3], Method::SnesHeader),
        // The app's Game Boy folders hold Game Boy and Game Boy Color games.
        "game-boy" => (&[4, 6], Method::Whole),
        "game-boy-advance" => (&[5], Method::Whole),
        // The docs call the NES rule a custom hash: matched by name until it is confirmed.
        "nes" => (&[7], Method::Name),
        "playstation" => (&[12], Method::Name),
        "gamecube" => (&[16], Method::Name),
        "nintendo-ds" => (&[18], Method::Name),
        "playstation-2" => (&[21], Method::Name),
        "psp" => (&[41], Method::Name),
        _ => return None,
    })
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The ROM's RetroAchievements hash, or None when the system is matched by name or the file is too big.
pub fn hash_file(path: &Path, method: Method) -> Option<String> {
    if method == Method::Name {
        return None;
    }
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_HASH_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(path)
        .ok()?
        .take(MAX_HASH_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    hash_bytes(&bytes, method)
}

pub fn hash_bytes(bytes: &[u8], method: Method) -> Option<String> {
    let body: std::borrow::Cow<'_, [u8]> = match method {
        Method::Name => return None,
        Method::Whole => bytes.into(),
        Method::SnesHeader => {
            if bytes.len() % 8192 == 512 {
                bytes[512..].into()
            } else {
                bytes.into()
            }
        }
        Method::N64 => match bytes.get(0..4)? {
            [0x80, 0x37, 0x12, 0x40] => bytes.into(),
            // .v64: bytes swapped in pairs.
            [0x37, 0x80, 0x40, 0x12] => bytes
                .chunks(2)
                .flat_map(|pair| pair.iter().rev().copied())
                .collect::<Vec<_>>()
                .into(),
            // .n64: little-endian words.
            [0x40, 0x12, 0x37, 0x80] => bytes
                .chunks(4)
                .flat_map(|word| word.iter().rev().copied())
                .collect::<Vec<_>>()
                .into(),
            _ => return None,
        },
    };
    let mut md5 = Md5::new();
    md5.update(&body);
    Some(to_hex(&md5.finalize()))
}

/// A title for comparing: lower case letters and digits only, without region, disc and revision tags in
/// brackets, and with a leading article moved back ("Legend of Zelda, The").
pub fn compare_title(title: &str) -> String {
    let mut out = String::new();
    let mut depth = 0_i32;
    for c in title.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = (depth - 1).max(0),
            _ if depth == 0 && c.is_alphanumeric() => out.extend(c.to_lowercase()),
            _ => {}
        }
    }
    for article in ["the", "a", "an"] {
        if let Some(rest) = out.strip_suffix(article) {
            if title
                .to_lowercase()
                .trim_end()
                .ends_with(&format!(", {article}"))
            {
                return format!("{article}{rest}");
            }
        }
    }
    out
}

/// RetroAchievements lists hacks, homebrew, prototypes and subsets beside the games: never matched by name.
pub fn special_entry(title: &str) -> bool {
    title.contains('~') || title.contains("[Subset")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_follow_each_systems_rule() {
        let rom: Vec<u8> = (0..8192_u32).map(|i| (i % 251) as u8).collect();
        let plain = hash_bytes(&rom, Method::Whole).unwrap();
        assert_eq!(plain.len(), 32);
        // A copier header is skipped.
        let mut headed = vec![0xAA; 512];
        headed.extend_from_slice(&rom);
        assert_eq!(hash_bytes(&headed, Method::SnesHeader).unwrap(), plain);
        // Every N64 byte order hashes as the big-endian one.
        let mut z64 = vec![0x80, 0x37, 0x12, 0x40];
        z64.extend((0..60_u8).collect::<Vec<_>>());
        let v64: Vec<u8> = z64.chunks(2).flat_map(|p| [p[1], p[0]]).collect();
        let n64: Vec<u8> = z64
            .chunks(4)
            .flat_map(|w| [w[3], w[2], w[1], w[0]])
            .collect();
        let big = hash_bytes(&z64, Method::N64).unwrap();
        assert_eq!(hash_bytes(&v64, Method::N64).unwrap(), big);
        assert_eq!(hash_bytes(&n64, Method::N64).unwrap(), big);
        assert_eq!(
            hash_bytes(b"", Method::Whole).unwrap(),
            "d41d8cd98f00b204e9800998ecf8427e"
        );
    }

    #[test]
    fn titles_compare_without_tags() {
        assert_eq!(
            compare_title("Kingdom Hearts (USA) [Disc 1]"),
            "kingdomhearts"
        );
        assert_eq!(compare_title("Legend of Zelda, The"), "thelegendofzelda");
        assert!(special_entry("~Hack~ Something"));
        assert!(!special_entry("Kingdom Hearts"));
    }
}
