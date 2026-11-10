use shadow_hub_lib::{
    application::{
        manual_games::{parse_uninstall, ManualGames},
        LibraryService, ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::{LaunchTarget, SourceGameRef, SourceInstanceId},
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::Database,
    plugins::{LibrarySource, LibrarySourceRegistry},
    sources::{
        local_support::{RegistryEntry, RegistryReader},
        manual::ManualSource,
    },
};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::TempDir;

#[test]
fn only_an_existing_exe_or_msiexec_removing_one_product_is_ever_run() {
    let temp = tempfile::tempdir().unwrap();
    let game = temp.path().join("Games").join("Example");
    std::fs::create_dir_all(&game).unwrap();
    let uninstaller = game.join("unins000.exe");
    std::fs::write(&uninstaller, b"MZ").unwrap();
    let system = Path::new(r"C:\Windows");

    let quoted = format!("\"{}\" /SILENT", uninstaller.display());
    let command = parse_uninstall(&quoted, system).unwrap();
    assert_eq!(command.program, uninstaller);
    assert_eq!(command.arguments, ["/SILENT"]);

    let msi = parse_uninstall(
        "MsiExec.exe /I{12345678-1234-1234-1234-123456789ABC}",
        system,
    )
    .unwrap();
    assert_eq!(msi.program, system.join("System32").join("msiexec.exe"));
    assert_eq!(
        msi.arguments,
        ["/x", "{12345678-1234-1234-1234-123456789ABC}"]
    );

    // Anything else is refused: missing files, other programs, msiexec without a product code.
    assert!(parse_uninstall(r#""C:\nowhere\gone.exe""#, system).is_none());
    assert!(parse_uninstall("cmd.exe /c del everything", system).is_none());
    assert!(parse_uninstall("MsiExec.exe /X something", system).is_none());
}

/// A fake Uninstall list: one entry per (key, fields).
struct FakeRegistry(Vec<RegistryEntry>);
impl RegistryReader for FakeRegistry {
    fn children(
        &self,
        path: &str,
        _: &[&str],
    ) -> Result<Vec<RegistryEntry>, shadow_hub_lib::domain::SourceError> {
        // Only the 64-bit list holds entries, so nothing is found twice.
        Ok(if path.contains("WOW6432Node") {
            vec![]
        } else {
            self.0.clone()
        })
    }
}

fn entry(key: &str, values: &[(&str, &str)]) -> RegistryEntry {
    RegistryEntry {
        key: key.into(),
        values: values
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect::<BTreeMap<_, _>>(),
    }
}

fn png() -> Vec<u8> {
    let image = image::RgbImage::from_pixel(60, 90, image::Rgb([40, 90, 200]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

struct Fixture {
    _temporary: TempDir,
    database: Database,
    manual: ManualGames,
    source: Arc<ManualSource>,
    games: PathBuf,
}

async fn fixture(registry: Vec<RegistryEntry>) -> Fixture {
    let temporary = TempDir::new().unwrap();
    let root = temporary.path().join("data");
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root: root.clone(),
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    let source = Arc::new(ManualSource::new(database.pool().clone()));
    let registry_sources: Vec<Arc<dyn LibrarySource>> = vec![source.clone()];
    let scans = ScanCoordinator::initialize(
        &database,
        Arc::new(LibrarySourceRegistry::new(registry_sources).unwrap()),
        LibraryService::new(&database),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    let manual = ManualGames::new(
        database.pool().clone(),
        ArtworkCache::new(&root).unwrap(),
        scans,
        vec![Arc::new(FakeRegistry(registry))],
        PathBuf::from(r"C:\Windows"),
        Arc::new(|| 1_000),
    );
    let games = temporary.path().join("Games");
    Fixture {
        _temporary: temporary,
        database,
        manual,
        source,
        games,
    }
}

fn program(f: &Fixture, folder: &str, exe: &str) -> PathBuf {
    let dir = f.games.join(folder);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(exe);
    std::fs::write(&path, b"MZ").unwrap();
    path
}

#[tokio::test]
async fn a_game_added_by_hand_launches_its_program_and_keeps_the_picked_cover() {
    let f = fixture(vec![]).await;
    let exe = program(&f, "My Game", "MyGame.exe");
    let cover = f.games.join("cover.png");
    std::fs::write(&cover, png()).unwrap();

    let id = f
        .manual
        .add(
            "  My Game  ",
            exe.to_str().unwrap(),
            Some(cover.to_str().unwrap()),
        )
        .await
        .unwrap();
    let (title,): (String,) = sqlx::query_as("SELECT title FROM games WHERE id=?")
        .bind(&id)
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(title, "My Game");
    // The picked cover is the user's choice.
    let (provider, manual, selected): (String, i64, i64) = sqlx::query_as(
        "SELECT provider_id, manual, selected FROM artwork_assets WHERE game_id=? AND kind='cover'",
    )
    .bind(&id)
    .fetch_one(f.database.pool())
    .await
    .unwrap();
    assert_eq!((provider.as_str(), manual, selected), ("user", 1, 1));
    // Launching starts the program in its own folder.
    let target = f
        .source
        .launch_target(&SourceGameRef {
            source_instance_id: SourceInstanceId::new("manual-local"),
            source_game_id: exe.to_string_lossy().to_lowercase(),
        })
        .unwrap();
    match target {
        LaunchTarget::Executable {
            program,
            working_directory,
            ..
        } => {
            assert_eq!(
                program.to_string_lossy().to_lowercase(),
                exe.to_string_lossy().to_lowercase()
            );
            assert_eq!(
                working_directory.unwrap().to_string_lossy().to_lowercase(),
                exe.parent().unwrap().to_string_lossy().to_lowercase()
            );
        }
        other => panic!("unexpected launch target {other:?}"),
    }
    // Adding the same program again renames it instead of adding a second game.
    let again = f
        .manual
        .add("Renamed", exe.to_str().unwrap(), None)
        .await
        .unwrap();
    assert_eq!(again, id);

    // Forgetting removes the entry, so a refresh does not bring it back.
    f.manual.forget(&id).await.unwrap();
    let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM manual_games")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn bad_input_adds_nothing() {
    let f = fixture(vec![]).await;
    let exe = program(&f, "Game", "Game.exe");
    let not_an_image = f.games.join("cover.png");
    std::fs::write(&not_an_image, b"not an image").unwrap();
    assert!(f.manual.add("", exe.to_str().unwrap(), None).await.is_err());
    assert!(f
        .manual
        .add("Game", f.games.join("missing.exe").to_str().unwrap(), None)
        .await
        .is_err());
    let script = f.games.join("Game").join("run.bat");
    std::fs::write(&script, b"@echo off").unwrap();
    assert!(f
        .manual
        .add("Game", script.to_str().unwrap(), None)
        .await
        .is_err());
    assert!(f
        .manual
        .add(
            "Game",
            exe.to_str().unwrap(),
            Some(not_an_image.to_str().unwrap())
        )
        .await
        .is_err());
    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM manual_games")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn the_uninstaller_registered_for_the_games_folder_is_found() {
    let games = TempDir::new().unwrap();
    let shooter = games.path().join("Shooter");
    let plain = games.path().join("Plain");
    for dir in [&shooter, &plain] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let uninstaller = shooter.join("unins000.exe");
    for file in [
        &uninstaller,
        &shooter.join("Shooter.exe"),
        &plain.join("Plain.exe"),
    ] {
        std::fs::write(file, b"MZ").unwrap();
    }
    let registry = vec![
        // A broad entry (a drive root) never matches a game.
        entry(
            "Broad",
            &[
                ("DisplayName", "Too broad"),
                ("InstallLocation", "C:/"),
                (
                    "UninstallString",
                    "MsiExec.exe /X{11111111-1111-1111-1111-111111111111}",
                ),
            ],
        ),
        entry(
            "Shooter_is1",
            &[
                ("DisplayName", "Shooter"),
                ("InstallLocation", &format!("{}/", shooter.display())),
                (
                    "UninstallString",
                    &format!("\"{}\" /SILENT", uninstaller.display()),
                ),
            ],
        ),
    ];
    let f = fixture(registry).await;
    let id = f
        .manual
        .add(
            "Shooter",
            shooter.join("Shooter.exe").to_str().unwrap(),
            None,
        )
        .await
        .unwrap();
    assert_eq!(
        f.manual
            .uninstaller(&id)
            .await
            .unwrap()
            .unwrap()
            .display_name,
        "Shooter"
    );
    // A game with no registered uninstaller gets Remove from library / Open folder instead.
    let plain_id = f
        .manual
        .add("Plain", plain.join("Plain.exe").to_str().unwrap(), None)
        .await
        .unwrap();
    assert!(f.manual.uninstaller(&plain_id).await.unwrap().is_none());
    assert!(f.manual.run_uninstaller(&plain_id).await.is_err());
}
