//! D80: the folder scan ranks every program of a game's folder and keeps them; the person's pick is kept
//! and honoured. Everything here is synthetic: files are named like the real ones and never run.
use async_trait::async_trait;
use shadow_hub_lib::{
    application::executables::{chosen_program, ExecutableService},
    domain::{ScanBatch, ScanContext, ScanSinkError},
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryStore},
    plugins::{LibrarySource, ScanSink},
    sources::folder::{store_candidates, Candidate, FolderSource},
};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

#[derive(Default)]
struct Sink(Vec<ScanBatch>);
#[async_trait]
impl ScanSink for Sink {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        self.0.push(batch);
        Ok(())
    }
}

async fn database() -> (TempDir, Database) {
    let temporary = TempDir::new().unwrap();
    let root = temporary.path().to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    (temporary, database)
}

/// A file of `size` bytes without writing them (a sparse file is enough for ranking).
fn exe(root: &Path, relative: &str, size: u64) -> PathBuf {
    let path = root.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(size).unwrap();
    path
}

const MIB: u64 = 1024 * 1024;

/// Scans the folder source into the library, as the app does, and returns what it found.
async fn scan(db: &Database) -> usize {
    let source = FolderSource::with_database(db.pool().clone());
    let mut sink = Sink::default();
    source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    let library = LibraryStore::new(db.pool().clone());
    let mut games = 0;
    for batch in sink.0 {
        games += batch.len();
        library.ingest_batch(batch).await.unwrap();
    }
    games
}

async fn scanned() -> (TempDir, Database, TempDir) {
    let (data, db) = database().await;
    let games = TempDir::new().unwrap();
    // A game with its own name on a program, and every kind of helper beside it.
    for helper in [
        "Hades/UnityCrashHandler64.exe",
        "Hades/unins000.exe",
        "Hades/vc_redist.x64.exe",
        "Hades/dxsetup.exe",
        "Hades/Hades_BE.exe",
        "Hades/EasyAntiCheat_Setup.exe",
        "Hades/CrashReportClient.exe",
        "Hades/Tools/UE4PrereqSetup_x64.exe",
        "Hades/webhelper.exe",
    ] {
        exe(games.path(), helper, 3 * MIB);
    }
    exe(games.path(), "Hades/Hades.exe", MIB);
    exe(games.path(), "Hades/Launcher.exe", 80 * MIB);
    exe(games.path(), "Hades/Tools/modtool.exe", 40 * MIB);
    // An Unreal game: a stub at the top, the real program under Binaries\Win64, and its own crash client.
    exe(games.path(), "Skyline/Frontier.exe", MIB);
    exe(
        games.path(),
        "Skyline/Frontier/Binaries/Win64/Frontier-Win64-Shipping.exe",
        9 * MIB,
    );
    exe(
        games.path(),
        "Skyline/Frontier/Binaries/Win64/CrashReportClient.exe",
        9 * MIB,
    );
    // Nothing named like the folder, nothing Unreal: the biggest first.
    exe(games.path(), "Mystery/small.exe", MIB);
    exe(games.path(), "Mystery/big.exe", 30 * MIB);
    exe(games.path(), "Mystery/bin/medium.exe", 12 * MIB);
    // Only helpers: not a game.
    exe(games.path(), "Junk/setup.exe", MIB);
    exe(games.path(), "Junk/unins000.exe", MIB);

    LibraryStore::new(db.pool().clone())
        .register_source(&"folder-local".into(), &"folder".into(), "Game folders")
        .await
        .unwrap();
    sqlx::query("INSERT INTO source_scan_paths VALUES('folder-local',?)")
        .bind(games.path().to_str().unwrap())
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(
        scan(&db).await,
        3,
        "Hades, Skyline and Mystery are games; Junk is not"
    );
    (data, db, games)
}

fn identity(game: &Path) -> String {
    game.to_string_lossy().replace('/', "\\").to_lowercase()
}

async fn ranked(db: &Database, game: &Path) -> Vec<String> {
    sqlx::query_scalar::<_, String>(
        "SELECT path FROM folder_executables WHERE source_instance_id='folder-local' AND source_game_id=? ORDER BY rank",
    )
    .bind(identity(game))
    .fetch_all(db.pool())
    .await
    .unwrap()
    .into_iter()
    .map(|path| {
        PathBuf::from(path)
            .strip_prefix(game)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/")
    })
    .collect()
}

#[tokio::test]
async fn a_scan_keeps_every_program_best_first_and_leaves_the_helpers_out() {
    let (_data, db, games) = scanned().await;
    // The name of the folder first, then the biggest; no crash handler, uninstaller, redistributable,
    // anti-cheat or helper anywhere. The launcher is penalised, so the tool comes before it.
    assert_eq!(
        ranked(&db, &games.path().join("Hades")).await,
        ["Hades.exe", "Tools/modtool.exe", "Launcher.exe"]
    );
    // Unreal's real program, under Binaries\Win64, comes before the stub that has no name like the folder.
    assert_eq!(
        ranked(&db, &games.path().join("Skyline")).await,
        [
            "Frontier/Binaries/Win64/Frontier-Win64-Shipping.exe",
            "Frontier.exe"
        ]
    );
    // Nothing else to go by: the biggest, then the next.
    assert_eq!(
        ranked(&db, &games.path().join("Mystery")).await,
        ["big.exe", "bin/medium.exe", "small.exe"]
    );
    let stored: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM folder_executables")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(stored, 3 + 2 + 3);
}

#[tokio::test]
async fn the_pick_is_kept_across_scans_and_dropped_when_that_program_is_gone() {
    let (_data, db, games) = scanned().await;
    let hades = games.path().join("Hades");
    let id = identity(&hades);
    let service = ExecutableService::new(db.pool().clone());
    let (association, game): (String, String) = sqlx::query_as(
        "SELECT id, game_id FROM game_sources WHERE source_instance_id='folder-local' AND external_id=?",
    )
    .bind(&id)
    .fetch_one(db.pool())
    .await
    .unwrap();

    // Nothing picked yet: the best-ranked is what is recommended.
    let list = service.list(&game).await.unwrap();
    assert_eq!(list.len(), 3);
    assert!(list[0].recommended && !list.iter().any(|choice| choice.chosen));

    // Only a stored program can be picked; a refused pick changes nothing.
    let launcher = hades.join("Launcher.exe");
    assert!(service
        .choose(&association, Some(r"C:\Windows\System32\cmd.exe"))
        .await
        .is_err());
    service
        .choose(&association, Some(launcher.to_str().unwrap()))
        .await
        .unwrap();
    let picked = service.list(&game).await.unwrap();
    assert_eq!(picked.iter().filter(|choice| choice.chosen).count(), 1);
    assert_eq!(
        chosen_program(db.pool(), "folder-local", &id, std::slice::from_ref(&hades)).await,
        Some(launcher.clone())
    );

    // A scan again (the same programs): the pick stays, and the ranking is unchanged.
    scan(&db).await;
    assert!(service
        .list(&game)
        .await
        .unwrap()
        .iter()
        .any(|choice| choice.chosen && choice.path == launcher.to_string_lossy()));

    // The picked program is deleted: the next scan drops the pick, and the best guess starts the game.
    std::fs::remove_file(&launcher).unwrap();
    scan(&db).await;
    assert!(!service
        .list(&game)
        .await
        .unwrap()
        .iter()
        .any(|choice| choice.chosen));
    assert_eq!(
        chosen_program(db.pool(), "folder-local", &id, std::slice::from_ref(&hades)).await,
        None
    );

    // Back to automatic is always possible.
    service
        .choose(
            &association,
            Some(hades.join("Hades.exe").to_str().unwrap()),
        )
        .await
        .unwrap();
    service.choose(&association, None).await.unwrap();
    assert!(!service
        .list(&game)
        .await
        .unwrap()
        .iter()
        .any(|choice| choice.chosen));
}

#[tokio::test]
async fn a_complete_scan_forgets_a_game_whose_folder_has_gone() {
    let (_data, db, games) = scanned().await;
    std::fs::remove_dir_all(games.path().join("Mystery")).unwrap();
    scan(&db).await;
    assert!(ranked(&db, &games.path().join("Mystery")).await.is_empty());
    assert_eq!(ranked(&db, &games.path().join("Hades")).await.len(), 3);
    assert_eq!(ranked(&db, &games.path().join("Skyline")).await.len(), 2);
}

#[tokio::test]
async fn a_pick_is_only_honoured_for_a_file_inside_the_games_folder() {
    let (_data, db) = database().await;
    let folder = TempDir::new().unwrap();
    let game = folder.path().join("Game");
    let inside = exe(&game, "Game.exe", MIB);
    let outside = exe(folder.path(), "Other/Other.exe", MIB);
    let candidate = |path: &PathBuf, score: i64| Candidate {
        path: path.clone(),
        score,
        size: MIB,
        has_icon: false,
    };
    store_candidates(
        db.pool(),
        "folder-local",
        "game",
        &[candidate(&inside, 100), candidate(&outside, 99)],
        1,
    )
    .await
    .unwrap();
    sqlx::query("UPDATE folder_executables SET chosen=1 WHERE path=?")
        .bind(outside.to_string_lossy().into_owned())
        .execute(db.pool())
        .await
        .unwrap();
    // A pick that lies outside the folder is ignored (the source's own choice then starts the game).
    assert_eq!(
        chosen_program(
            db.pool(),
            "folder-local",
            "game",
            std::slice::from_ref(&game)
        )
        .await,
        None
    );
    sqlx::query("UPDATE folder_executables SET chosen=0")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE folder_executables SET chosen=1 WHERE path=?")
        .bind(inside.to_string_lossy().into_owned())
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(
        chosen_program(
            db.pool(),
            "folder-local",
            "game",
            std::slice::from_ref(&game)
        )
        .await,
        Some(inside)
    );
    // Only one program of a game can be picked at a time: the table itself says so.
    assert!(
        sqlx::query("UPDATE folder_executables SET chosen=1 WHERE path=?")
            .bind(outside.to_string_lossy().into_owned())
            .execute(db.pool())
            .await
            .is_err()
    );
}
