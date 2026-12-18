//! PlayStation 3 games and RPCS3 (Achievements everywhere, part A). Everything here only reads: PS3 game
//! folders (`PARAM.SFO`, `TROPDIR`), RPCS3's own game list and its trophy files. Nothing is ever written
//! to a game folder or to RPCS3's folders.
pub mod library;
pub mod provider;
pub mod rpcs3;
pub mod settings;
pub mod sfo;
pub mod trophies;

use std::{
    fs,
    path::{Path, PathBuf},
};

/// The identifier namespace a PS3 game's title id is reported under, so one game found both in a ROM
/// folder and in RPCS3's game list becomes one library entry.
pub const TITLE_ID_NAMESPACE: &str = "ps3-title-id";
/// The system id PS3 games use in Settings › Emulators and the library.
pub const PLATFORM: &str = "playstation-3";

/// A PS3 game folder: a disc copy (`PS3_GAME\PARAM.SFO`) or an installed game (`PARAM.SFO` + `USRDIR`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ps3Game {
    pub title: String,
    pub title_id: String,
    /// The folder the game is in (the one holding `PS3_GAME`, or the installed game's own folder).
    pub folder: PathBuf,
    /// What RPCS3 boots: `…\USRDIR\EBOOT.BIN`.
    pub eboot: PathBuf,
    /// The trophy sets the game carries (`TROPDIR\NPWRxxxxx_00`), best first.
    pub trophy_sets: Vec<String>,
}

/// Reads a folder as a PS3 game, or None when it is not one. Only small files are read.
pub fn game_folder(folder: &Path) -> Option<Ps3Game> {
    // A disc copy keeps everything under PS3_GAME; an installed game has it at the top.
    let (base, sfo_path) = if folder.join("PS3_GAME").join("PARAM.SFO").is_file() {
        let base = folder.join("PS3_GAME");
        let sfo = base.join("PARAM.SFO");
        (base, sfo)
    } else if folder.join("PARAM.SFO").is_file() {
        (folder.to_path_buf(), folder.join("PARAM.SFO"))
    } else {
        return None;
    };
    let eboot = base.join("USRDIR").join("EBOOT.BIN");
    if !eboot.is_file() {
        return None;
    }
    let sfo = sfo::read(&sfo_path)?;
    let title_id = sfo.title_id.filter(|id| valid_title_id(id))?;
    // Only games: a disc copy (DG) or an installed game (HG). Game data (GD: a disc game's update or
    // DLC) carries an EBOOT.BIN and the disc's title id too, but is not a game of its own.
    if sfo
        .category
        .as_deref()
        .is_some_and(|category| !matches!(category, "DG" | "HG"))
    {
        return None;
    }
    let title = sfo
        .title
        .map(|title| title.trim().to_owned())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| title_id.clone());
    Some(Ps3Game {
        title,
        title_id,
        folder: folder.to_path_buf(),
        eboot,
        trophy_sets: tropdir_sets(&base),
    })
}

/// `BLUS30443`, `NPEB00001`: four letters and five digits.
pub fn valid_title_id(value: &str) -> bool {
    value.len() == 9
        && value[..4].bytes().all(|b| b.is_ascii_uppercase())
        && value[4..].bytes().all(|b| b.is_ascii_digit())
}

/// `NPWR01234_00`: a trophy set id.
pub fn valid_trophy_set(value: &str) -> bool {
    let bytes = value.as_bytes();
    (9..=16).contains(&bytes.len())
        && bytes[..4].iter().all(u8::is_ascii_uppercase)
        && bytes[4..]
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
}

/// The trophy sets a game folder carries, from `TROPDIR`'s folder names.
fn tropdir_sets(base: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(base.join("TROPDIR")) else {
        return Vec::new();
    };
    let mut sets: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.file_name().to_string_lossy().to_ascii_uppercase())
        .filter(|name| valid_trophy_set(name))
        .take(8)
        .collect();
    sets.sort();
    sets
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::{fs, path::Path};

    /// A minimal PARAM.SFO with the given keys (all strings).
    pub fn sfo_bytes(pairs: &[(&str, &str)]) -> Vec<u8> {
        let mut keys = Vec::new();
        let mut data = Vec::new();
        let mut index = Vec::new();
        for (key, value) in pairs {
            let key_offset = keys.len() as u16;
            keys.extend_from_slice(key.as_bytes());
            keys.push(0);
            let mut bytes = value.as_bytes().to_vec();
            bytes.push(0);
            let len = bytes.len() as u32;
            let max = (len + 3) & !3;
            let data_offset = data.len() as u32;
            data.extend_from_slice(&bytes);
            data.resize(data.len() + (max - len) as usize, 0);
            index.extend_from_slice(&key_offset.to_le_bytes());
            index.extend_from_slice(&0x0204_u16.to_le_bytes());
            index.extend_from_slice(&len.to_le_bytes());
            index.extend_from_slice(&max.to_le_bytes());
            index.extend_from_slice(&data_offset.to_le_bytes());
        }
        while keys.len() % 4 != 0 {
            keys.push(0);
        }
        let key_start = 20 + index.len() as u32;
        let data_start = key_start + keys.len() as u32;
        let mut out = Vec::new();
        out.extend_from_slice(b"\0PSF");
        out.extend_from_slice(&0x0101_u32.to_le_bytes());
        out.extend_from_slice(&key_start.to_le_bytes());
        out.extend_from_slice(&data_start.to_le_bytes());
        out.extend_from_slice(&(pairs.len() as u32).to_le_bytes());
        out.extend_from_slice(&index);
        out.extend_from_slice(&keys);
        out.extend_from_slice(&data);
        out
    }

    /// A disc-style PS3 game folder (PS3_GAME\PARAM.SFO, USRDIR\EBOOT.BIN, TROPDIR\<set>).
    pub fn disc_game(folder: &Path, title: &str, title_id: &str, set: Option<&str>) {
        let base = folder.join("PS3_GAME");
        fs::create_dir_all(base.join("USRDIR")).unwrap();
        fs::write(
            base.join("PARAM.SFO"),
            sfo_bytes(&[("CATEGORY", "DG"), ("TITLE", title), ("TITLE_ID", title_id)]),
        )
        .unwrap();
        fs::write(base.join("USRDIR").join("EBOOT.BIN"), b"SCE\0").unwrap();
        if let Some(set) = set {
            fs::create_dir_all(base.join("TROPDIR").join(set)).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_disc_and_installed_game_folders() {
        let temp = tempfile::tempdir().unwrap();
        let disc = temp.path().join("Demon's Souls");
        test_support::disc_game(&disc, "Demon's Souls", "BLUS30443", Some("NPWR00450_00"));
        let game = game_folder(&disc).unwrap();
        assert_eq!(game.title, "Demon's Souls");
        assert_eq!(game.title_id, "BLUS30443");
        assert_eq!(game.trophy_sets, vec!["NPWR00450_00"]);
        assert!(game.eboot.ends_with("PS3_GAME/USRDIR/EBOOT.BIN"));

        let installed = temp.path().join("NPUB30024");
        fs::create_dir_all(installed.join("USRDIR")).unwrap();
        fs::write(
            installed.join("PARAM.SFO"),
            test_support::sfo_bytes(&[
                ("CATEGORY", "HG"),
                ("TITLE", "flOw"),
                ("TITLE_ID", "NPUB30024"),
            ]),
        )
        .unwrap();
        fs::write(installed.join("USRDIR").join("EBOOT.BIN"), b"SCE\0").unwrap();
        assert_eq!(game_folder(&installed).unwrap().title, "flOw");

        // A folder without EBOOT, or with a bad title id, is not a game.
        let broken = temp.path().join("broken");
        fs::create_dir_all(broken.join("PS3_GAME")).unwrap();
        fs::write(
            broken.join("PS3_GAME").join("PARAM.SFO"),
            test_support::sfo_bytes(&[("TITLE", "x"), ("TITLE_ID", "BAD")]),
        )
        .unwrap();
        assert!(game_folder(&broken).is_none());
    }
}
