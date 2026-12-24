//! Which folder may be backed up. A save folder is read, and in a restore written to, so the places that hold
//! far more than one game's saves are refused, each with its own reason; an ordinary folder is not, wherever
//! it is. Everything here is made up, in temporary folders; nothing real is opened.
#![cfg(windows)]
use shadow_hub_lib::{
    infrastructure::storage::StoragePaths,
    persistence::Database,
    saves::{
        fs,
        model::*,
        service::{RootInput, SaveEngine},
    },
};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

async fn engine(temp: &TempDir) -> (Database, SaveEngine) {
    let data = temp.path().join("data");
    std::fs::create_dir_all(data.join("backups")).unwrap();
    let db = Database::initialize(&StoragePaths {
        root: data.clone(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    })
    .await
    .unwrap();
    sqlx::raw_sql(
        "INSERT INTO games VALUES('game','Synthetic Save Game','synthetic',1,1); \
         INSERT INTO games VALUES('other','Another Game','another',1,1); \
         INSERT INTO source_instances VALUES('src','folder','Folder',1,1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
           VALUES('other-gs','other','src','1','owned',1,1);",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let engine = SaveEngine::new(db.pool().clone(), &data);
    (db, engine)
}
fn input(path: &Path) -> RootInput {
    RootInput {
        path: path.into(),
        filters: Filters::default(),
    }
}
/// The reason a folder is refused, which must be the same when it is chosen and when it is saved.
async fn refusal(engine: &SaveEngine, path: &Path) -> String {
    let chosen = engine
        .check_folder("game", input(path), vec![])
        .await
        .unwrap_err();
    let saved = add(engine, path).await.unwrap_err();
    assert_eq!(chosen, saved, "{}", path.display());
    chosen
}
async fn add(engine: &SaveEngine, path: &Path) -> Result<String> {
    engine
        .create_profile("game".into(), None, "Saves".into(), vec![input(path)], true)
        .await
}
fn made(path: PathBuf) -> PathBuf {
    std::fs::create_dir_all(&path).unwrap();
    path
}
fn env(name: &str) -> PathBuf {
    std::env::var_os(name).unwrap().into()
}
/// A folder directly on the drive this is built on, removed again at the end of the test.
fn on_the_drive() -> TempDir {
    let drive = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .last()
        .unwrap();
    tempfile::Builder::new()
        .prefix("shadow-hub-test-")
        .tempdir_in(drive)
        .unwrap()
}
/// A file of any size that takes no room on the disk.
fn hollow(path: &Path, bytes: u64) {
    let file = std::fs::File::create(path).unwrap();
    assert!(std::process::Command::new("fsutil")
        .args(["sparse", "setflag"])
        .arg(path)
        .status()
        .unwrap()
        .success());
    file.set_len(bytes).unwrap();
}

#[tokio::test]
async fn a_whole_drive_windows_and_the_program_folders_are_refused() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    let windows = env("SystemRoot");
    let drive = windows.ancestors().last().unwrap();
    assert_eq!(refusal(&engine, drive).await, "save_root_drive");
    for path in [
        windows.clone(),
        windows.join("System32"),
        env("ProgramData"),
    ] {
        assert_eq!(refusal(&engine, &path).await, "save_root_windows");
    }
    for name in ["ProgramFiles", "ProgramFiles(x86)"] {
        assert_eq!(refusal(&engine, &env(name)).await, "save_root_programs");
    }
    // The same names on another drive, as an old or second Windows leaves them.
    let data = temp.path().join("data");
    let here = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .last()
        .unwrap();
    for (name, code) in [
        ("Windows", "save_root_windows"),
        ("ProgramData", "save_root_windows"),
        ("$Recycle.Bin", "save_root_windows"),
        ("System Volume Information", "save_root_windows"),
        ("Program Files", "save_root_programs"),
        ("Program Files (x86)", "save_root_programs"),
        ("Users", "save_root_personal"),
    ] {
        assert_eq!(fs::safe_root(&here.join(name), &data).unwrap_err(), code);
    }
}

#[tokio::test]
async fn the_home_folder_and_its_main_folders_are_refused_and_a_folder_in_them_is_not() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    let home = env("USERPROFILE");
    let mut checked = 0;
    for path in [
        home.parent().unwrap().to_path_buf(),
        home.clone(),
        home.join("Desktop"),
        home.join("Documents"),
        home.join("Downloads"),
        home.join("Saved Games"),
        home.join("AppData"),
        home.join("AppData").join("LocalLow"),
        env("APPDATA"),
        env("LOCALAPPDATA"),
    ] {
        // Documents and Desktop may have been moved to OneDrive.
        if path.is_dir() {
            checked += 1;
            assert_eq!(refusal(&engine, &path).await, "save_root_personal");
        }
    }
    assert!(checked >= 6);
    // The test's own temporary folder is inside AppData.
    let inside = made(temp.path().join("My Game"));
    assert!(engine
        .check_folder("game", input(&inside), vec![])
        .await
        .is_ok());
}

#[tokio::test]
async fn a_main_folder_that_was_moved_to_another_place_is_refused() {
    use shadow_hub_lib::saves::places::{plain, Places};
    let temp = tempfile::tempdir().unwrap();
    let moved = made(temp.path().join("Mine").join("Documents"));
    let places = Places {
        personal: vec![plain(&moved)],
        ..Places::default()
    };
    for path in [moved.clone(), temp.path().join("Mine")] {
        assert_eq!(places.check(&path).unwrap_err(), "save_root_personal");
    }
    assert!(places.check(&made(moved.join("My Game"))).is_ok());
    assert!(places.check(&made(temp.path().join("Mine too"))).is_ok());
}

#[tokio::test]
async fn a_store_or_game_library_is_refused_and_one_game_s_folder_is_not() {
    let temp = tempfile::tempdir().unwrap();
    let (db, engine) = engine(&temp).await;
    let steam = made(temp.path().join("Any name"));
    let common = made(steam.join("steamapps").join("common"));
    let account = made(steam.join("userdata").join("1234"));
    for path in [
        steam.clone(),
        steam.join("steamapps"),
        common.clone(),
        steam.join("userdata"),
        account.clone(),
    ] {
        assert_eq!(refusal(&engine, &path).await, "save_root_library");
    }
    for path in [common.join("One Game"), account.join("620").join("remote")] {
        let path = made(path);
        assert!(engine
            .check_folder("game", input(&path), vec![])
            .await
            .is_ok());
    }

    // Where a game is installed, where games are looked for, and where ROMs are.
    let games = made(temp.path().join("Games"));
    let game = made(games.join("Another Game"));
    let looked = made(temp.path().join("Looked in"));
    let roms = made(temp.path().join("Roms"));
    assert!(engine
        .check_folder("game", input(&games), vec![])
        .await
        .is_ok());
    sqlx::query(
        "INSERT INTO installations(id,game_source_id,location_key,state,install_path,discovered_at,updated_at) \
         VALUES('i','other-gs','k','installed',?,1,1)",
    )
    .bind(game.to_str())
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO source_scan_paths VALUES('src',?)")
        .bind(looked.to_str())
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::raw_sql(
        r#"INSERT INTO emulator_profiles VALUES('p','Emu',NULL,'snes','C:\\Emu\\emu.exe','"{rom}"',NULL,'["sfc"]',1,1)"#,
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO rom_sources(id,label,directory_path,directory_key,platform,emulator_profile_id,supported_extensions_json,created_at,updated_at) VALUES('r','Roms',?,'key','snes','p','["sfc"]',1,1)"#,
    )
    .bind(roms.to_str())
    .execute(db.pool())
    .await
    .unwrap();
    for path in [&games, &looked, &roms] {
        assert_eq!(refusal(&engine, path).await, "save_root_library");
    }
    for path in [
        game.clone(),
        made(looked.join("Saves")),
        made(roms.join("Saves")),
    ] {
        assert!(engine
            .check_folder("game", input(&path), vec![])
            .await
            .is_ok());
    }
}

#[tokio::test]
async fn shadow_hubs_own_folders_are_refused() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    let data = temp.path().join("data");
    let program = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    for path in [
        data.clone(),
        data.join("backups"),
        temp.path().to_path_buf(),
        program.clone(),
        program.parent().unwrap().to_path_buf(),
    ] {
        assert_eq!(refusal(&engine, &path).await, "save_root_overlaps_storage");
    }
}

#[tokio::test]
async fn an_empty_folder_directly_on_a_drive_is_used_and_restored_like_any_other() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    let folder = on_the_drive();
    let found = engine
        .check_folder("game", input(folder.path()), vec![])
        .await
        .unwrap();
    assert_eq!((found.file_count, found.bytes), (0, 0));
    let profile = add(&engine, folder.path()).await.unwrap();
    engine.backup(profile.clone(), "manual").await.unwrap();

    let slot = folder.path().join("slot1.sav");
    std::fs::write(&slot, b"first").unwrap();
    let first = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    std::fs::write(&slot, b"second").unwrap();
    engine.restore(first, true).await.unwrap();
    assert_eq!(std::fs::read(&slot).unwrap(), b"first");
    // The safety copy of what was there is kept.
    let kept = engine.view(Some("game")).await.unwrap().profiles[0]
        .history
        .iter()
        .filter(|copy| copy.reason == "pre_restore")
        .count();
    assert_eq!(kept, 1);

    // A single file there is refused: its folder is the drive.
    let file = folder.path().with_extension("sav");
    std::fs::write(&file, b"synthetic").unwrap();
    let refused = engine.check_folder("game", input(&file), vec![]).await;
    std::fs::remove_file(&file).unwrap();
    assert_eq!(refused.unwrap_err(), "save_root_file_on_drive");
}

#[tokio::test]
async fn a_folder_with_small_saves_is_allowed_and_says_what_it_holds() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    let folder = on_the_drive();
    std::fs::create_dir(folder.path().join("Profile 1")).unwrap();
    std::fs::write(folder.path().join("slot1.sav"), [7; 1000]).unwrap();
    std::fs::write(folder.path().join("Profile 1").join("slot.sav"), [7; 24]).unwrap();
    let found = engine
        .check_folder("game", input(folder.path()), vec![])
        .await
        .unwrap();
    assert_eq!((found.file_count, found.bytes), (2, 1024));
    let profile = add(&engine, folder.path()).await.unwrap();
    let copy = engine.backup(profile, "manual").await.unwrap();
    assert_eq!(copy.changed_files, 2);
    // Next to a folder that is used already it would be backed up twice.
    let beside = vec![folder.path().join("Profile 1")];
    assert_eq!(
        engine
            .check_folder("game", input(folder.path()), beside)
            .await
            .unwrap_err(),
        "save_overlapping_roots"
    );
}

#[tokio::test]
async fn a_folder_that_is_really_too_big_says_how_big() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    const MB: u64 = 1024 * 1024;
    let big = made(temp.path().join("Big"));
    for part in 0..9 {
        hollow(&big.join(format!("{part}.dat")), 250 * MB);
    }
    assert_eq!(
        refusal(&engine, &big).await,
        format!("save_folder_too_big:{}", 9 * 250 * MB)
    );
    let one = made(temp.path().join("One big file"));
    hollow(&one.join("world.dat"), 300 * MB);
    assert_eq!(
        refusal(&engine, &one).await,
        format!("save_folder_file_too_big:{}", 300 * MB)
    );
    // Two folders that fit one by one, but not together.
    let halves = ["Half 1", "Half 2"].map(|name| {
        let half = made(temp.path().join(name));
        for part in 0..5 {
            hollow(&half.join(format!("{part}.dat")), 250 * MB);
        }
        half
    });
    let together = engine
        .create_profile(
            "game".into(),
            None,
            "Saves".into(),
            halves.iter().map(|half| input(half)).collect(),
            true,
        )
        .await;
    assert_eq!(
        together.unwrap_err(),
        format!("save_folders_too_big:{}", 10 * 250 * MB)
    );
    let many = made(temp.path().join("Many"));
    for part in 0..=MAX_FILES {
        std::fs::write(many.join(format!("{part}.sav")), b"").unwrap();
    }
    assert_eq!(
        refusal(&engine, &many).await,
        format!("save_folder_too_many_files:{}", MAX_FILES + 1)
    );
    // Only the save files among them are counted when the choice says so.
    let only = RootInput {
        path: many.clone(),
        filters: Filters {
            include: vec!["1.sav".into()],
            ..Filters::default()
        },
    };
    assert_eq!(
        engine
            .check_folder("game", only, vec![])
            .await
            .unwrap()
            .file_count,
        1
    );
}

#[tokio::test]
async fn a_link_or_a_limit_the_person_set_is_said_before_the_approval_too() {
    let temp = tempfile::tempdir().unwrap();
    let (_db, engine) = engine(&temp).await;
    let folder = made(temp.path().join("Saves"));
    let elsewhere = made(temp.path().join("Elsewhere"));
    std::fs::write(elsewhere.join("private.txt"), b"not a save").unwrap();
    assert!(std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(folder.join("linked"))
        .arg(&elsewhere)
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(refusal(&engine, &folder).await, "save_folder_has_link");
    assert_eq!(
        refusal(&engine, &folder.join("linked")).await,
        "save_path_link"
    );
    assert_eq!(
        refusal(&engine, &temp.path().join("Not there")).await,
        "save_path_missing"
    );
    let saves = made(temp.path().join("Capped"));
    std::fs::write(saves.join("slot.sav"), vec![1; 3 * 1024 * 1024]).unwrap();
    let mut settings = engine.view(None).await.unwrap().settings;
    settings.game_cap_bytes = Some(2 * 1024 * 1024);
    engine.configure(settings).await.unwrap();
    assert_eq!(
        refusal(&engine, &saves).await,
        format!("save_folder_over_game_cap:{}", 3 * 1024 * 1024)
    );
}

#[tokio::test]
async fn a_folder_that_is_in_use_keeps_working_and_can_be_kept_when_another_changes() {
    let temp = tempfile::tempdir().unwrap();
    let (db, engine) = engine(&temp).await;
    // Approved before its folder became a place games are looked for in.
    let old = made(temp.path().join("Old"));
    std::fs::write(old.join("slot.sav"), b"synthetic").unwrap();
    let profile = add(&engine, &old).await.unwrap();
    sqlx::query("INSERT INTO source_scan_paths VALUES('src',?)")
        .bind(old.to_str())
        .execute(db.pool())
        .await
        .unwrap();
    let copy = engine.backup(profile.clone(), "manual").await.unwrap();
    assert!(copy.snapshot_id.is_some());
    engine
        .configure_profile(&profile, "Saves", true, false, true)
        .await
        .unwrap();
    add(&engine, &old).await.unwrap();
    // For another game it would be a new approval.
    assert_eq!(
        engine
            .check_folder("other", input(&old), vec![])
            .await
            .unwrap_err(),
        "save_root_library"
    );
}
