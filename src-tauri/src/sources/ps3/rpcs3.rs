//! RPCS3's own folders, read-only: where its `dev_hdd0` is (`config\vfs.yml` may move it), the games it
//! knows (`config\games.yml` for disc copies, `dev_hdd0\game` for installed games) and its trophy sets
//! (`dev_hdd0\home\<user>\trophy\NPWRxxxxx_00`).
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

use super::{game_folder, valid_trophy_set, Ps3Game};

const MAX_CONFIG_BYTES: u64 = 4 * 1024 * 1024;
const MAX_GAMES: usize = 4_000;
const MAX_TROPHY_SETS: usize = 4_000;

/// Whether a folder is an RPCS3 install: its program is there.
pub fn is_rpcs3_folder(folder: &Path) -> bool {
    folder.join("rpcs3.exe").is_file()
}

fn read_small(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CONFIG_BYTES {
        return None;
    }
    Some(String::from_utf8_lossy(&fs::read(path).ok()?).into_owned())
}

/// The value of a simple `key: value` YAML line, without quotes.
fn yaml_value(line: &str) -> Option<(&str, String)> {
    let (key, value) = line
        .split_once(':')
        .filter(|(key, _)| !key.trim().is_empty())?;
    // A Windows drive letter ("D:/…") is part of a value, never a key: keys here have no slash.
    let key = key.trim().trim_matches(|c| c == '"' || c == '\'');
    let value = value
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .to_owned();
    Some((key, value))
}

/// Turns an RPCS3 path ("$(EmulatorDir)dev_hdd0/", "D:/Games/") into a path on this PC.
fn expand(value: &str, emulator_dir: &Path) -> Option<PathBuf> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let path = if let Some(rest) = value.strip_prefix("$(EmulatorDir)") {
        emulator_dir.join(rest.trim_start_matches(['/', '\\']))
    } else {
        PathBuf::from(value)
    };
    path.is_absolute().then_some(path)
}

/// RPCS3's `dev_hdd0`: the folder next to the program unless `config\vfs.yml` moves it.
pub fn dev_hdd0(folder: &Path) -> PathBuf {
    let config = read_small(&folder.join("config").join("vfs.yml"))
        .or_else(|| read_small(&folder.join("vfs.yml")));
    let mut emulator_dir = folder.to_path_buf();
    let mut hdd0 = None;
    if let Some(text) = config {
        for line in text.lines() {
            let Some((key, value)) = yaml_value(line) else {
                continue;
            };
            match key {
                "$(EmulatorDir)" if !value.is_empty() => {
                    if let Some(path) = expand(&value, folder) {
                        emulator_dir = path;
                    }
                }
                "/dev_hdd0/" => hdd0 = Some(value),
                _ => {}
            }
        }
    }
    hdd0.and_then(|value| expand(&value, &emulator_dir))
        .unwrap_or_else(|| folder.join("dev_hdd0"))
}

/// The PS3 games RPCS3 knows: the disc copies in its game list, then the games installed in `dev_hdd0`.
/// One entry per title id.
pub fn games(folder: &Path) -> Vec<Ps3Game> {
    let mut found: BTreeMap<String, Ps3Game> = BTreeMap::new();
    if let Some(text) = read_small(&folder.join("config").join("games.yml"))
        .or_else(|| read_small(&folder.join("games.yml")))
    {
        for line in text.lines().take(MAX_GAMES) {
            let Some((key, value)) = yaml_value(line) else {
                continue;
            };
            if !super::valid_title_id(key) {
                continue;
            }
            let Some(path) = expand(&value, folder) else {
                continue;
            };
            if let Some(game) = game_folder(&path) {
                found.entry(game.title_id.clone()).or_insert(game);
            }
        }
    }
    if let Ok(entries) = fs::read_dir(dev_hdd0(folder).join("game")) {
        for entry in entries.flatten().take(MAX_GAMES) {
            let path = entry.path();
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            // Only installed games (HG): disc games' updates live here too, with no game of their own.
            let Some(sfo) = super::sfo::read(&path.join("PARAM.SFO")) else {
                continue;
            };
            if sfo.category.as_deref() != Some("HG") {
                continue;
            }
            if let Some(game) = game_folder(&path) {
                found.entry(game.title_id.clone()).or_insert(game);
            }
        }
    }
    found.into_values().collect()
}

/// One trophy set RPCS3 keeps for a game.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrophySet {
    pub id: String,
    pub title: Option<String>,
    pub folder: PathBuf,
}

/// Every trophy set in RPCS3's profiles. When two profiles have the same set, the one played last wins.
pub fn trophy_sets(folder: &Path) -> Vec<TrophySet> {
    let home = dev_hdd0(folder).join("home");
    let Ok(users) = fs::read_dir(home) else {
        return Vec::new();
    };
    let mut best: BTreeMap<String, (SystemTime, TrophySet)> = BTreeMap::new();
    for user in users.flatten().take(64) {
        let Ok(sets) = fs::read_dir(user.path().join("trophy")) else {
            continue;
        };
        for set in sets.flatten().take(MAX_TROPHY_SETS) {
            let id = set.file_name().to_string_lossy().to_ascii_uppercase();
            if !valid_trophy_set(&id) || !set.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let folder = set.path();
            let modified = fs::metadata(folder.join("TROPUSR.DAT"))
                .and_then(|metadata| metadata.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            let replace = best
                .get(&id)
                .is_none_or(|(previous, _)| modified > *previous);
            if replace {
                let title = super::trophies::set_title(&folder);
                best.insert(id.clone(), (modified, TrophySet { id, title, folder }));
            }
        }
    }
    best.into_values().map(|(_, set)| set).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_vfs_and_reads_the_game_list() {
        let temp = tempfile::tempdir().unwrap();
        let rpcs3 = temp.path().join("RPCS3");
        let elsewhere = temp.path().join("PS3 HDD");
        fs::create_dir_all(rpcs3.join("config")).unwrap();
        fs::write(rpcs3.join("rpcs3.exe"), b"MZ").unwrap();
        assert!(is_rpcs3_folder(&rpcs3));
        // Default dev_hdd0 next to the program.
        assert_eq!(dev_hdd0(&rpcs3), rpcs3.join("dev_hdd0"));
        // Moved in vfs.yml.
        fs::write(
            rpcs3.join("config").join("vfs.yml"),
            format!(
                "$(EmulatorDir): \"\"\n/dev_hdd0/: {}/\n/dev_hdd1/: $(EmulatorDir)dev_hdd1/\n",
                elsewhere.display().to_string().replace('\\', "/")
            ),
        )
        .unwrap();
        assert_eq!(
            dev_hdd0(&rpcs3),
            PathBuf::from(format!(
                "{}/",
                elsewhere.display().to_string().replace('\\', "/")
            ))
        );

        let disc = temp.path().join("Games").join("Demon's Souls");
        super::super::test_support::disc_game(&disc, "Demon's Souls", "BLUS30443", None);
        let installed = elsewhere.join("game").join("NPUB30024");
        fs::create_dir_all(installed.join("USRDIR")).unwrap();
        fs::write(
            installed.join("PARAM.SFO"),
            super::super::test_support::sfo_bytes(&[
                ("CATEGORY", "HG"),
                ("TITLE", "flOw"),
                ("TITLE_ID", "NPUB30024"),
            ]),
        )
        .unwrap();
        fs::write(installed.join("USRDIR").join("EBOOT.BIN"), b"SCE\0").unwrap();
        // An update for the disc game: game data, not a game.
        let update = elsewhere.join("game").join("BLUS30443");
        fs::create_dir_all(update.join("USRDIR")).unwrap();
        fs::write(
            update.join("PARAM.SFO"),
            super::super::test_support::sfo_bytes(&[
                ("CATEGORY", "GD"),
                ("TITLE", "Update"),
                ("TITLE_ID", "BLUS30443"),
            ]),
        )
        .unwrap();
        fs::write(
            rpcs3.join("config").join("games.yml"),
            format!(
                "BLUS30443: {}/\nnot-a-game: x\n",
                disc.display().to_string().replace('\\', "/")
            ),
        )
        .unwrap();
        let games = games(&rpcs3);
        let ids: Vec<_> = games.iter().map(|game| game.title_id.as_str()).collect();
        assert_eq!(ids, vec!["BLUS30443", "NPUB30024"]);
        assert_eq!(games[0].title, "Demon's Souls");
    }
}
