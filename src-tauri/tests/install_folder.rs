use shadow_hub_lib::{
    application::launch_service::install_folder, infrastructure::storage::StoragePaths,
    persistence::Database,
};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

async fn database(temporary: &TempDir) -> Database {
    let root = temporary.path().join("data");
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    Database::initialize(&paths).await.unwrap()
}

async fn run(database: &Database, sql: String) {
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .execute(database.pool())
        .await
        .unwrap();
}

fn quoted(text: &str) -> String {
    text.replace('\'', "''")
}

/// A game with one source of the given type and, when given, its install row.
async fn game(database: &Database, id: &str, source: &str, external: &str, install: Option<&str>) {
    run(
        database,
        format!("INSERT OR IGNORE INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('{source}-inst','{source}','{source}',1,1,1)"),
    )
    .await;
    run(
        database,
        format!("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('{id}','{id}','{id}',1,1)"),
    )
    .await;
    run(
        database,
        format!("INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('gs-{id}','{id}','{source}-inst','{}','owned',1,1)", quoted(external)),
    )
    .await;
    if let Some(path) = install {
        run(
            database,
            format!("INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i-{id}','gs-{id}','default','installed','{}',1,1)", quoted(path)),
        )
        .await;
    }
}

fn folder(root: &Path, name: &str) -> PathBuf {
    let path = root.join(name);
    std::fs::create_dir_all(&path).unwrap();
    path
}

#[tokio::test]
async fn each_store_opens_its_own_install_folder_even_when_the_store_wrote_forward_slashes() {
    let temporary = TempDir::new().unwrap();
    let db = database(&temporary).await;
    let root = temporary.path();
    for (index, store) in [
        "steam",
        "epic",
        "gog",
        "ea",
        "ubisoft",
        "battle-net",
        "folder",
    ]
    .iter()
    .enumerate()
    {
        let dir = folder(root, &format!("{store} games/Game {index}"));
        // The way the owner's stores wrote them: mixed slashes.
        let written = dir.to_string_lossy().replace('\\', "/");
        let id = format!("g{index}");
        game(&db, &id, store, &index.to_string(), Some(&written)).await;
        let found = install_folder(db.pool(), &id).await.unwrap();
        assert_eq!(
            found,
            PathBuf::from(dir.to_string_lossy().replace('/', "\\"))
        );
        assert!(!found.to_string_lossy().contains('/'));
    }
}

#[tokio::test]
async fn a_game_added_by_you_opens_the_programs_folder_and_an_emulated_game_the_roms_folder() {
    let temporary = TempDir::new().unwrap();
    let db = database(&temporary).await;
    let root = temporary.path();
    let program_dir = folder(root, "My Game");
    let program = program_dir.join("start.exe");
    std::fs::write(&program, b"x").unwrap();
    // The program's identity in this source is its lowercase path.
    game(
        &db,
        "manual-game",
        "manual",
        &program.to_string_lossy().to_lowercase(),
        None,
    )
    .await;
    let found = install_folder(db.pool(), "manual-game").await.unwrap();
    assert_eq!(
        found.to_string_lossy().to_lowercase(),
        program_dir.to_string_lossy().to_lowercase()
    );

    let roms = folder(root, "ROMs/Super Nintendo");
    std::fs::write(roms.join("Chrono.sfc"), b"rom").unwrap();
    run(&db, "INSERT INTO emulator_profiles (id,name,platform,executable_path,argument_template,supported_extensions_json,created_at,updated_at) VALUES('p','P','snes','C:\\x.exe','{rom}','[]',1,1)".into()).await;
    run(
        &db,
        format!("INSERT INTO rom_sources (id,label,directory_path,directory_key,platform,emulator_profile_id,supported_extensions_json,recursive,enabled,created_at,updated_at) VALUES('rs','SNES','{0}','{0}','snes','p','[]',1,1,1,1)", quoted(&roms.to_string_lossy())),
    )
    .await;
    run(&db, "INSERT INTO rom_groups (id,rom_source_id,group_key,imported_title,created_at,updated_at) VALUES('grp','rs','chrono','Chrono',1,1)".into()).await;
    run(&db, "INSERT INTO rom_files (id,rom_source_id,rom_group_id,relative_path,normalized_relative_path,file_size,modified_at,available,last_seen_at) VALUES('f','rs','grp','Chrono.sfc','chrono.sfc',3,1,1,1)".into()).await;
    game(&db, "rom-game", "emulation", "grp", None).await;
    assert_eq!(install_folder(db.pool(), "rom-game").await.unwrap(), roms);
}

#[tokio::test]
async fn a_missing_relative_or_linked_folder_is_not_opened() {
    let temporary = TempDir::new().unwrap();
    let db = database(&temporary).await;
    let root = temporary.path();
    game(
        &db,
        "gone",
        "steam",
        "1",
        Some(&root.join("not there").to_string_lossy()),
    )
    .await;
    assert!(install_folder(db.pool(), "gone").await.is_err());
    game(&db, "relative", "epic", "2", Some("games\\relative")).await;
    assert!(install_folder(db.pool(), "relative").await.is_err());
    // No folder is on record at all.
    game(&db, "unknown", "gog", "3", None).await;
    assert!(install_folder(db.pool(), "unknown").await.is_err());
    // A junction to a real folder is refused (Windows).
    #[cfg(windows)]
    {
        let target = folder(root, "real");
        let link = root.join("link");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .output()
            .unwrap();
        assert!(made.status.success());
        game(&db, "linked", "ea", "4", Some(&link.to_string_lossy())).await;
        assert!(install_folder(db.pool(), "linked").await.is_err());
        // But the real folder itself is fine.
        game(&db, "real", "ubisoft", "5", Some(&target.to_string_lossy())).await;
        assert!(install_folder(db.pool(), "real").await.is_ok());
    }
}
