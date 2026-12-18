//! Achievements everywhere, part A: migration 0051's tables, a PS3 game found twice becoming one game,
//! RPCS3's trophies read read-only from synthetic folders, and hand ticks kept when a game's list changes.
use std::{fs, path::Path, sync::Arc, time::Duration};

use shadow_hub_lib::{
    application::achievement_service::AchievementService,
    domain::*,
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{achievements::AchievementStore, Database, LibraryPageRequest, LibraryStore},
    plugins::{AchievementProvider, AchievementProviderRegistry},
    sources::ps3::provider::{set_trophy_match, Rpcs3TrophyProvider},
};
use tempfile::TempDir;

async fn database() -> (TempDir, Database) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("data");
    fs::create_dir_all(root.join("backups")).unwrap();
    let paths = StoragePaths {
        root: root.clone(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    (temp, db)
}

/// A PARAM.SFO with UTF-8 values.
fn sfo(pairs: &[(&str, &str)]) -> Vec<u8> {
    let (mut keys, mut data, mut index) = (Vec::new(), Vec::new(), Vec::new());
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
    let mut out = b"\0PSF".to_vec();
    out.extend_from_slice(&0x0101_u32.to_le_bytes());
    out.extend_from_slice(&key_start.to_le_bytes());
    out.extend_from_slice(&data_start.to_le_bytes());
    out.extend_from_slice(&(pairs.len() as u32).to_le_bytes());
    out.extend(index);
    out.extend(keys);
    out.extend(data);
    out
}

/// A TROPUSR.DAT holding (trophy id, unlocked, Unix ms).
fn tropusr(entries: &[(u32, bool, i64)]) -> Vec<u8> {
    const YEAR_ONE_TO_UNIX_US: u64 = 62_135_596_800_000_000;
    let mut out = vec![0_u8; 48];
    out[0..4].copy_from_slice(&0x818F_54AD_u32.to_be_bytes());
    out[8..12].copy_from_slice(&1_u32.to_be_bytes());
    let mut table = vec![0_u8; 32];
    table[0..4].copy_from_slice(&6_u32.to_be_bytes());
    table[4..8].copy_from_slice(&0x60_u32.to_be_bytes());
    table[12..16].copy_from_slice(&(entries.len() as u32).to_be_bytes());
    table[16..24].copy_from_slice(&80_u64.to_be_bytes());
    out.extend(table);
    for (id, unlocked, at) in entries {
        let mut entry = vec![0_u8; 16 + 0x60];
        entry[0..4].copy_from_slice(&6_u32.to_be_bytes());
        entry[16..20].copy_from_slice(&id.to_be_bytes());
        entry[20..24].copy_from_slice(&u32::from(*unlocked).to_be_bytes());
        let time = (*at as u64) * 1000 + YEAR_ONE_TO_UNIX_US;
        entry[32..40].copy_from_slice(&time.to_be_bytes());
        out.extend(entry);
    }
    out
}

const CONF: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<trophyconf version="1.0">
<npcommid>NPWR00450_00</npcommid>
<title-name>Synthetic Souls</title-name>
<trophy id="000" hidden="no" ttype="P" pid="000"><name>All of them</name><detail>Get every trophy.</detail></trophy>
<trophy id="001" hidden="no" ttype="B" pid="000"><name>First step</name><detail>Start.</detail></trophy>
<trophy id="002" hidden="yes" ttype="G" pid="000"><name>Secret</name><detail>Keep going.</detail></trophy>
</trophyconf>"#;

/// A tiny real PNG (1×1).
fn png() -> Vec<u8> {
    let mut bytes = Vec::new();
    image::ImageBuffer::<image::Rgba<u8>, _>::from_pixel(1, 1, image::Rgba([200, 160, 40, 255]))
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Png,
        )
        .unwrap();
    bytes
}

/// A synthetic RPCS3 folder: the program, a game list naming one disc copy (with its TROPDIR), and the
/// trophy set RPCS3 keeps for it with trophy 1 unlocked.
fn rpcs3_folder(root: &Path) -> std::path::PathBuf {
    let rpcs3 = root.join("RPCS3");
    fs::create_dir_all(rpcs3.join("config")).unwrap();
    fs::write(rpcs3.join("rpcs3.exe"), b"MZ").unwrap();
    let disc = root.join("PS3 Games").join("Synthetic Souls");
    let base = disc.join("PS3_GAME");
    fs::create_dir_all(base.join("USRDIR")).unwrap();
    fs::create_dir_all(base.join("TROPDIR").join("NPWR00450_00")).unwrap();
    fs::write(
        base.join("PARAM.SFO"),
        sfo(&[
            ("CATEGORY", "DG"),
            ("TITLE", "Synthetic Souls"),
            ("TITLE_ID", "BLUS30443"),
        ]),
    )
    .unwrap();
    fs::write(base.join("USRDIR").join("EBOOT.BIN"), b"SCE\0").unwrap();
    fs::write(
        rpcs3.join("config").join("games.yml"),
        format!(
            "BLUS30443: {}/\n",
            disc.display().to_string().replace('\\', "/")
        ),
    )
    .unwrap();
    let set = rpcs3
        .join("dev_hdd0")
        .join("home")
        .join("00000001")
        .join("trophy")
        .join("NPWR00450_00");
    fs::create_dir_all(&set).unwrap();
    fs::write(set.join("TROPCONF.SFM"), CONF).unwrap();
    fs::write(
        set.join("TROPUSR.DAT"),
        tropusr(&[(0, false, 0), (1, true, 1_765_000_000_000), (2, false, 0)]),
    )
    .unwrap();
    fs::write(set.join("TROP001.PNG"), png()).unwrap();
    rpcs3
}

/// A PS3 game RPCS3 lists, with its title id, and the RPCS3 folder saved.
async fn ps3_game(db: &Database, rpcs3: &Path) {
    sqlx::raw_sql(
        "INSERT INTO games VALUES('ps3','Synthetic Souls','synthetic souls',1,1); \
         INSERT INTO source_instances VALUES('rpcs3-local','rpcs3','RPCS3',1,1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
           VALUES('ps3-gs','ps3','rpcs3-local','BLUS30443','owned',1,1); \
         INSERT INTO source_identifiers VALUES('ps3-gs','ps3-title-id','BLUS30443');",
    )
    .execute(db.pool())
    .await
    .unwrap();
    shadow_hub_lib::sources::ps3::settings::save(db.pool(), rpcs3.to_str(), true, 1)
        .await
        .unwrap();
}

async fn service(db: &Database, temp: &TempDir) -> AchievementService {
    let provider: Arc<dyn AchievementProvider> =
        Arc::new(Rpcs3TrophyProvider::new(db.pool().clone()));
    AchievementService::new(
        AchievementStore::new(db.pool().clone()),
        ArtworkCache::new(&temp.path().join("data")).unwrap(),
        Arc::new(AchievementProviderRegistry::new([provider]).unwrap()),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn the_new_tables_exist_and_hold_their_rules() {
    let (_temp, db) = database().await;
    sqlx::raw_sql("INSERT INTO games VALUES('g','Game','game',1,1);")
        .execute(db.pool())
        .await
        .unwrap();
    for table in [
        "rpcs3_settings",
        "rpcs3_trophy_matches",
        "retro_achievements_account",
        "retro_achievements_matches",
        "retro_achievements_game_lists",
        "retro_achievements_hashes",
        "achievement_item_extras",
    ] {
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name=?")
                .bind(table)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(count, 1, "{table}");
    }
    // "No trophies" has no set; any other match has one; a grade is one of the four.
    for refused in [
        "INSERT INTO rpcs3_trophy_matches VALUES('g','NPWR00450_00','none',1)",
        "INSERT INTO rpcs3_trophy_matches VALUES('g',NULL,'title_id',1)",
        "INSERT INTO rpcs3_trophy_matches VALUES('missing','NPWR00450_00','user',1)",
        "INSERT INTO achievement_item_extras VALUES('g','p','1','diamond',NULL,NULL,1)",
        "INSERT INTO retro_achievements_matches VALUES('g',NULL,NULL,1,'hash',1)",
    ] {
        assert!(
            sqlx::query(refused).execute(db.pool()).await.is_err(),
            "{refused}"
        );
    }
    sqlx::query("INSERT INTO rpcs3_trophy_matches VALUES('g',NULL,'none',1)")
        .execute(db.pool())
        .await
        .unwrap();
}

#[tokio::test]
async fn one_ps3_game_from_a_rom_folder_and_rpcs3s_list_is_one_game() {
    let (_temp, db) = database().await;
    let store = LibraryStore::new(db.pool().clone());
    for (id, kind) in [("emulation-local", "emulation"), ("rpcs3-local", "rpcs3")] {
        store
            .register_source(&id.into(), &kind.into(), kind)
            .await
            .unwrap();
    }
    let observation = |source: &str, id: &str, title: &str| ScanObservation {
        reported_playtime_ms: None,
        reported_last_played_at: None,
        game: SourceGameRef {
            source_instance_id: source.into(),
            source_game_id: id.into(),
        },
        title: Some(title.into()),
        identifiers: vec![ExternalIdentifier {
            namespace: "ps3-title-id".into(),
            value: "BLUS30443".into(),
        }],
        ownership: OwnershipState::Owned,
        installations: vec![],
    };
    store
        .ingest_batch(
            ScanContext::default()
                .batch(vec![
                    observation("emulation-local", "group-1", "SYNTHETIC SOULS"),
                    observation("rpcs3-local", "BLUS30443", "Synthetic Souls"),
                ])
                .unwrap(),
        )
        .await
        .unwrap();
    let games: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(games, 1);
}

#[tokio::test]
async fn the_sidebar_counts_emulator_games_by_system_and_filters_by_one() {
    let (_temp, db) = database().await;
    sqlx::raw_sql(
        "INSERT INTO emulator_profiles VALUES('p','Emu',NULL,'playstation-2','C:\\Emu\\emu.exe','\"{rom}\"',NULL,'[\"iso\"]',1,1); \
         INSERT INTO rom_sources VALUES('ps2','PS2','D:\\PS2','d:\\ps2','playstation-2','p','[\"iso\"]',1,1,1,1); \
         INSERT INTO rom_sources VALUES('ps3','PS3','D:\\PS3','d:\\ps3','playstation-3','p','[\"bin\"]',1,1,1,1); \
         INSERT INTO rom_groups VALUES('g2','ps2','k2','A',NULL,1,1); \
         INSERT INTO rom_groups VALUES('g3','ps3','k3','B',NULL,1,1); \
         INSERT INTO source_instances VALUES('emulation-local','emulation','Emulators',1,1,1); \
         INSERT INTO source_instances VALUES('rpcs3-local','rpcs3','RPCS3',1,1,1); \
         INSERT INTO source_instances VALUES('steam-local','steam','Steam',1,1,1); \
         INSERT INTO games VALUES('a','A','a',1,1); INSERT INTO games VALUES('b','B','b',1,1); \
         INSERT INTO games VALUES('c','C','c',1,1); INSERT INTO games VALUES('d','D','d',1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES \
           ('s1','a','emulation-local','g2','owned',1,1), ('s2','b','emulation-local','g3','owned',1,1), \
           ('s3','b','rpcs3-local','BLUS00001','owned',1,1), ('s4','c','rpcs3-local','BLUS00002','owned',1,1), \
           ('s5','d','steam-local','10','owned',1,1);",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let store = LibraryStore::new(db.pool().clone());
    let counts = store.counts().await.unwrap();
    // The PS3 game found in a ROM folder and in RPCS3's list counts once; Steam's game is no emulator game.
    assert_eq!(counts.emulators, 3);
    let systems: Vec<(&str, i64)> = counts
        .systems
        .iter()
        .map(|system| (system.platform.as_str(), system.count))
        .collect();
    assert_eq!(systems, [("playstation-2", 1), ("playstation-3", 2)]);
    let page = store
        .page(
            LibraryPageRequest::new(0, 20)
                .unwrap()
                .filtered("platform:playstation-3", "")
                .unwrap(),
        )
        .await
        .unwrap();
    let mut ids: Vec<String> = page
        .items
        .iter()
        .map(|item| item.id.as_str().to_owned())
        .collect();
    ids.sort();
    assert_eq!(ids, ["b", "c"]);
}

#[tokio::test]
async fn rpcs3_trophies_are_read_with_grades_times_and_their_picture() {
    let (temp, db) = database().await;
    let rpcs3 = rpcs3_folder(temp.path());
    ps3_game(&db, &rpcs3).await;
    let before =
        fs::read(rpcs3.join("dev_hdd0/home/00000001/trophy/NPWR00450_00/TROPUSR.DAT")).unwrap();
    let service = service(&db, &temp).await;
    let details = service.refresh("ps3", None).await.unwrap();
    assert_eq!(details.provider_id.as_deref(), Some("rpcs3-trophies"));
    assert_eq!(details.provider_badge.as_deref(), Some("RPCS3"));
    assert_eq!((details.total, details.unlocked), (3, 1));
    let first = details.items.iter().find(|item| item.id == "1").unwrap();
    assert_eq!(first.state, "unlocked");
    assert_eq!(first.unlocked_at, Some(1_765_000_000_000));
    assert_eq!(first.grade.as_deref(), Some("bronze"));
    let platinum = details.items.iter().find(|item| item.id == "0").unwrap();
    assert_eq!(platinum.grade.as_deref(), Some("platinum"));
    assert!(
        details
            .items
            .iter()
            .find(|item| item.id == "2")
            .unwrap()
            .hidden
    );
    let method: String =
        sqlx::query_scalar("SELECT method FROM rpcs3_trophy_matches WHERE game_id='ps3'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(method, "title_id");

    // The picture is copied into the app's cache, and a second read keeps it.
    let mut icon = None;
    for _ in 0..50 {
        let shown = service.details("ps3").await.unwrap();
        icon = shown
            .items
            .iter()
            .find(|item| item.id == "1")
            .and_then(|item| item.icon_path.clone());
        if icon.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(icon
        .as_deref()
        .is_some_and(|path| path.starts_with("images/")));
    let again = service.refresh("ps3", None).await.unwrap();
    let kept = again.items.iter().find(|item| item.id == "1").unwrap();
    assert_eq!(kept.icon_path, icon);
    // RPCS3's files are only read.
    assert_eq!(
        fs::read(rpcs3.join("dev_hdd0/home/00000001/trophy/NPWR00450_00/TROPUSR.DAT")).unwrap(),
        before
    );
}

#[tokio::test]
async fn ticks_work_on_the_trophy_list_and_steam_list_ticks_are_kept_apart() {
    let (temp, db) = database().await;
    let rpcs3 = rpcs3_folder(temp.path());
    ps3_game(&db, &rpcs3).await;
    // A tick made earlier on the game's Steam list.
    sqlx::query(
        "INSERT INTO achievement_manual_unlocks(game_id,source,achievement_id,unlocked_at,created_at,updated_at) VALUES('ps3','manual','ACH_FIRST',1000,1000,1000)",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let service = service(&db, &temp).await;
    let details = service.refresh("ps3", None).await.unwrap();
    assert!(details.can_tick);
    // Kept, shown as "You ticked 1 on the Steam list", and not counted on the trophy list.
    assert_eq!(details.unlocked, 1);
    assert_eq!(details.other_ticks.len(), 1);
    assert_eq!(
        (
            details.other_ticks[0].name.as_str(),
            details.other_ticks[0].count
        ),
        ("Steam", 1)
    );
    // A trophy RPCS3 already unlocked stays RPCS3's; another can be ticked.
    assert!(service.tick("ps3", "1", true, Some(2_000)).await.is_err());
    let ticked = service.tick("ps3", "2", true, Some(2_000)).await.unwrap();
    assert_eq!(ticked.unlocked, 2);
    let secret = ticked.items.iter().find(|item| item.id == "2").unwrap();
    assert_eq!(
        (secret.evidence_kind.as_str(), secret.unlocked_at),
        ("manual", Some(2_000))
    );
    let stored: Vec<String> = sqlx::query_scalar(
        "SELECT achievement_id FROM achievement_manual_unlocks WHERE game_id='ps3' ORDER BY achievement_id",
    )
    .fetch_all(db.pool())
    .await
    .unwrap();
    assert_eq!(stored, vec!["ACH_FIRST", "list:rpcs3-trophies:2"]);
    // The profile's "by hand" count is the tick on the trophy list only, not the one kept on the Steam list.
    let by_hand: i64 =
        sqlx::query_scalar("SELECT by_hand FROM achievement_game_summary WHERE game_id='ps3'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(by_hand, 1);
}

#[tokio::test]
async fn the_persons_trophy_list_pick_wins_and_none_means_none() {
    let (temp, db) = database().await;
    let rpcs3 = rpcs3_folder(temp.path());
    ps3_game(&db, &rpcs3).await;
    let service = service(&db, &temp).await;
    set_trophy_match(db.pool(), "ps3", None, false, 5)
        .await
        .unwrap();
    let none = service.refresh("ps3", None).await.unwrap();
    assert_eq!(none.total, 0);
    set_trophy_match(db.pool(), "ps3", Some("NPWR00450_00"), false, 6)
        .await
        .unwrap();
    let picked = service.refresh("ps3", None).await.unwrap();
    assert_eq!(picked.total, 3);
    let method: String =
        sqlx::query_scalar("SELECT method FROM rpcs3_trophy_matches WHERE game_id='ps3'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(method, "user");
    assert!(set_trophy_match(db.pool(), "ps3", Some("../x"), false, 7)
        .await
        .is_err());
}
