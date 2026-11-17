use shadow_hub_lib::{
    application::{
        manual_games::{
            parameters, parse_uninstall, read_cover, working_folder, ManualEntry, ManualGames,
        },
        LibraryService, ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::{LaunchTarget, SourceGameRef, SourceInstanceId},
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{Database, LibraryPageRequest},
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

const PRODUCT: &str = "{12345678-1234-1234-1234-123456789ABC}";

#[test]
fn msiexec_only_ever_removes_one_product_by_its_code() {
    let system = Path::new(r"C:\Windows");
    let msiexec = system.join("System32").join("msiexec.exe");
    // However the product registered itself, what runs is System32\msiexec.exe /x {GUID}.
    for registered in [
        format!("MsiExec.exe /X{PRODUCT}"),
        format!("MsiExec.exe /I{PRODUCT}"),
        format!("msiexec.exe /x {PRODUCT}"),
        format!(r#""C:\Windows\System32\msiexec.exe" /X{PRODUCT}"#),
        // Even a copy of msiexec somewhere else is never the program that runs.
        format!(r#""D:\Games\Example\msiexec.exe" /X{PRODUCT}"#),
    ] {
        let command = parse_uninstall(&registered, system).expect(&registered);
        assert_eq!(command.program, msiexec, "{registered}");
        assert_eq!(command.arguments, ["/x", PRODUCT], "{registered}");
    }
    // Installing, packages, file paths, extra switches and bad product codes are all refused.
    for registered in [
        format!("MsiExec.exe /X{PRODUCT} /qn"),
        format!("MsiExec.exe /qn /X{PRODUCT}"),
        format!(r"MsiExec.exe /package C:\Games\setup.msi /X{PRODUCT}"),
        format!(r"MsiExec.exe /i C:\Games\setup.msi {PRODUCT}"),
        r"MsiExec.exe /i C:\Games\setup.msi".to_owned(),
        r"MsiExec.exe /x C:\Games\setup.msi".to_owned(),
        format!("MsiExec.exe /uninstall {PRODUCT}"),
        format!("MsiExec.exe {PRODUCT}"),
        format!("MsiExec.exe /X{PRODUCT}{PRODUCT}"),
        "MsiExec.exe /X{12345678-1234-1234-1234-123456789ABCD}".to_owned(),
        "MsiExec.exe /X{12345678x1234-1234-1234-123456789ABC}".to_owned(),
        "MsiExec.exe /X{1234567G-1234-1234-1234-123456789ABC}".to_owned(),
        "MsiExec.exe".to_owned(),
    ] {
        assert!(
            parse_uninstall(&registered, system).is_none(),
            "{registered}"
        );
    }
}

#[test]
fn a_shell_a_script_host_or_a_part_of_windows_is_never_run_as_an_uninstaller() {
    let temp = tempfile::tempdir().unwrap();
    let game = temp.path().join("Games").join("Example");
    // A stand-in Windows folder, so the test does not depend on this PC's.
    let system = temp.path().join("Windows");
    let system32 = system.join("System32");
    for dir in [&game, &system32] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let file = |path: PathBuf| {
        std::fs::write(&path, b"MZ").unwrap();
        path
    };
    // Shells and script hosts are refused by name, wherever they are.
    for shell in [
        "cmd.exe",
        "CMD.EXE",
        "powershell.exe",
        "pwsh.exe",
        "wscript.exe",
        "cscript.exe",
        "mshta.exe",
        "rundll32.exe",
        "regsvr32.exe",
        "bash.exe",
        "sh.exe",
        "wsl.exe",
        "conhost.exe",
    ] {
        for folder in [&game, &system32] {
            let program = file(folder.join(shell));
            for registered in [
                format!("\"{}\" /c del /s /q C:\\Games", program.display()),
                format!("{} /c del /s /q C:\\Games", program.display()),
                format!("\"{}\"", program.display()),
            ] {
                assert!(
                    parse_uninstall(&registered, &system).is_none(),
                    "{registered}"
                );
            }
        }
    }
    // Any other program inside Windows is refused too.
    let tool = file(system32.join("tool.exe"));
    assert!(parse_uninstall(&format!("\"{}\"", tool.display()), &system).is_none());
    // Also when the path gets there through "..".
    let around = game
        .join("..")
        .join("..")
        .join("Windows")
        .join("System32")
        .join("tool.exe");
    assert!(around.is_file());
    assert!(parse_uninstall(&format!("\"{}\"", around.display()), &system).is_none());
    // The real ones on this PC as well.
    if let Ok(root) = std::env::var("SystemRoot") {
        let real = Path::new(&root);
        for name in ["cmd.exe", "rundll32.exe"] {
            let registered = format!("\"{}\" /c echo", real.join("System32").join(name).display());
            assert!(parse_uninstall(&registered, real).is_none(), "{registered}");
        }
    }
    // Scripts are not programs.
    let script = file(game.join("uninstall.bat"));
    assert!(parse_uninstall(&format!("\"{}\"", script.display()), &system).is_none());
    // Unusual letters never break reading the line.
    assert!(parse_uninstall("İİİ İİ.exe /x", &system).is_none());
    // The game's own uninstaller still runs.
    let own = file(game.join("unins000.exe"));
    let command = parse_uninstall(&format!("\"{}\" /S", own.display()), &system).unwrap();
    assert_eq!(command.program, own);
    assert_eq!(command.arguments, ["/S"]);
}

#[test]
fn arguments_for_an_elevated_start_are_passed_one_by_one_never_as_a_command_line() {
    // When Windows asks for administrator rights (UAC), the uninstaller's arguments are handed
    // over as arguments: each one quoted so it stays one argument and means nothing more.
    let arguments =
        |list: &[&str]| parameters(&list.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>());
    assert_eq!(arguments(&["/x", PRODUCT]), format!("/x {PRODUCT}"));
    assert_eq!(
        arguments(&["/S", "_?=C:\\Games\\My Game"]),
        r#"/S "_?=C:\Games\My Game""#
    );
    assert_eq!(
        arguments(&[r"C:\Games\My Game\"]),
        r#""C:\Games\My Game\\""#
    );
    assert_eq!(arguments(&[r#"say "hi""#]), r#""say \"hi\"""#);
    assert_eq!(arguments(&["a&b", "|", ">out.txt"]), "a&b | >out.txt");
    assert_eq!(arguments(&[""]), r#""""#);
    assert_eq!(arguments(&[]), "");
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
    // Its Information card shows when it was added and its program folder.
    let facts = f.manual.added_facts(&id).await.unwrap().unwrap();
    assert!(facts.added_at > 1_700_000_000_000);
    // As Windows spells it, though paths are stored lower-cased for matching.
    let real = std::fs::canonicalize(exe.parent().unwrap()).unwrap();
    let real = real.to_string_lossy();
    assert_eq!(facts.folder.unwrap(), real.trim_start_matches(r"\\?\"));
    // Adding the same program again renames it instead of adding a second game.
    let again = f
        .manual
        .add("Renamed", exe.to_str().unwrap(), None)
        .await
        .unwrap();
    assert_eq!(again, id);
}

async fn listed(f: &Fixture) -> Vec<String> {
    LibraryService::new(&f.database)
        .library_page(LibraryPageRequest::new(0, 100).unwrap())
        .await
        .unwrap()
        .items
        .into_iter()
        .map(|item| item.id.to_string())
        .collect()
}

async fn hidden_list(f: &Fixture) -> (Vec<String>, i64) {
    let service = LibraryService::new(&f.database);
    let ids = service
        .library_page(
            LibraryPageRequest::new(0, 100)
                .unwrap()
                .filtered("hidden", "")
                .unwrap(),
        )
        .await
        .unwrap()
        .items
        .into_iter()
        .map(|item| item.id.to_string())
        .collect();
    (ids, service.counts().await.unwrap().hidden)
}

async fn entry_state(f: &Fixture, id: &str) -> (i64, Option<String>, i64) {
    sqlx::query_as("SELECT favorite,status,hidden FROM collection_entries WHERE game_id=?")
        .bind(id)
        .fetch_one(f.database.pool())
        .await
        .unwrap()
}

#[tokio::test]
async fn a_removed_game_stays_out_through_rescans_and_undo_puts_it_back() {
    let f = fixture(vec![]).await;
    let exe = program(&f, "My Game", "MyGame.exe");
    let key = exe.to_string_lossy().to_lowercase();
    let id = f
        .manual
        .add("My Game", exe.to_str().unwrap(), None)
        .await
        .unwrap();
    sqlx::query("INSERT INTO collection_entries VALUES(?,1,'playing',0,5)")
        .bind(&id)
        .execute(f.database.pool())
        .await
        .unwrap();
    assert_eq!(listed(&f).await, std::slice::from_ref(&id));

    // Remove from library: the entry is forgotten and the game leaves the library.
    let removed = f.manual.remove(&id).await.unwrap();
    assert_eq!(
        removed,
        [ManualEntry {
            program: key.clone(),
            title: "My Game".into()
        }]
    );
    let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM manual_games")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(left, 0);
    assert!(listed(&f).await.is_empty());
    // A rescan does not bring it back...
    f.manual.refresh().await.unwrap();
    assert!(listed(&f).await.is_empty());
    // ...not even one in which the source reports the game again.
    sqlx::query("INSERT INTO manual_games(program,title,created_at) VALUES(?,'My Game',1)")
        .bind(&key)
        .execute(f.database.pool())
        .await
        .unwrap();
    f.manual.refresh().await.unwrap();
    assert!(listed(&f).await.is_empty());
    sqlx::query("DELETE FROM manual_games")
        .execute(f.database.pool())
        .await
        .unwrap();
    // Favorite and status were left alone.
    assert_eq!(entry_state(&f, &id).await, (1, Some("playing".into()), 1));

    // Undo only takes back what belonged to this game.
    let other = program(&f, "Other", "Other.exe");
    let foreign = [ManualEntry {
        program: other.to_string_lossy().into_owned(),
        title: "Other".into(),
    }];
    assert!(f.manual.restore(&id, &foreign).await.is_err());
    assert!(f.manual.restore("no-such-game", &removed).await.is_err());
    assert!(listed(&f).await.is_empty());

    // Undo: the same game is back, as it was.
    f.manual.restore(&id, &removed).await.unwrap();
    assert_eq!(listed(&f).await, std::slice::from_ref(&id));
    assert_eq!(entry_state(&f, &id).await, (1, Some("playing".into()), 0));
    let (title,): (String,) = sqlx::query_as("SELECT title FROM manual_games WHERE program=?")
        .bind(&key)
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(title, "My Game");

    // Undo also takes it off the removed list.
    assert_eq!(hidden_list(&f).await, (vec![], 0));

    // Removed again and then added again with + Add: it is shown again, as the same game.
    f.manual.remove(&id).await.unwrap();
    assert!(listed(&f).await.is_empty());
    // A removed game is never in "Hidden games" (it was removed, not hidden).
    assert_eq!(hidden_list(&f).await, (vec![], 0));
    // A game the user hides is, with its count.
    let shown = program(&f, "Shown", "Shown.exe");
    let shown_id = f
        .manual
        .add("Shown", shown.to_str().unwrap(), None)
        .await
        .unwrap();
    sqlx::query("INSERT INTO collection_entries VALUES(?,0,NULL,1,7)")
        .bind(&shown_id)
        .execute(f.database.pool())
        .await
        .unwrap();
    assert_eq!(hidden_list(&f).await, (vec![shown_id.clone()], 1));
    let again = f
        .manual
        .add("My Game", exe.to_str().unwrap(), None)
        .await
        .unwrap();
    assert_eq!(again, id);
    assert_eq!(listed(&f).await, std::slice::from_ref(&id));
    let (marked,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM removed_games WHERE game_id=?")
        .bind(&id)
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(marked, 0);
    assert_eq!(hidden_list(&f).await, (vec![shown_id], 1));
}

#[tokio::test]
async fn a_store_game_is_never_removed_here() {
    let f = fixture(vec![]).await;
    for statement in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-store','Store Game','store game',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-store','g-store','steam-main','1','owned',1,1)",
    ] {
        sqlx::query(statement)
            .execute(f.database.pool())
            .await
            .unwrap();
    }
    assert!(f.manual.remove("g-store").await.is_err());
    assert!(f.manual.restore("g-store", &[]).await.is_err());
    assert_eq!(listed(&f).await, ["g-store"]);
    // Its Information comes from the store's metadata, not from what SHADOW HUB knows.
    assert!(f.manual.added_facts("g-store").await.unwrap().is_none());
}

/// A valid PNG of noise, which does not compress: about 9 MB.
fn large_png() -> Vec<u8> {
    use image::{codecs::png, ImageEncoder};
    let (width, height) = (2000u32, 1500u32);
    let mut state = 0x2545_F491u32;
    let pixels: Vec<u8> = (0..width * height * 3)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        })
        .collect();
    let mut bytes = Vec::new();
    png::PngEncoder::new_with_quality(
        &mut bytes,
        png::CompressionType::Fast,
        png::FilterType::NoFilter,
    )
    .write_image(&pixels, width, height, image::ExtendedColorType::Rgb8)
    .unwrap();
    bytes
}

#[tokio::test]
async fn a_cover_can_be_up_to_20_mb_and_a_bigger_one_is_refused_with_the_reason() {
    const MB: u64 = 1024 * 1024;
    let f = fixture(vec![]).await;
    let exe = program(&f, "Game", "Game.exe");

    // One byte over 20 MB: refused before it is even read, and nothing is added.
    let too_big = f.games.join("too-big.png");
    std::fs::File::create(&too_big)
        .unwrap()
        .set_len(20 * MB + 1)
        .unwrap();
    let reason = read_cover(&too_big).unwrap_err();
    assert_eq!(
        reason,
        "This image is larger than 20 MB. Choose a smaller one."
    );
    assert_eq!(
        f.manual
            .add(
                "Game",
                exe.to_str().unwrap(),
                too_big.to_str().unwrap().into()
            )
            .await
            .unwrap_err(),
        reason
    );
    let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM manual_games")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);

    // Not an image, and an image cut short: each says what is wrong.
    let text = f.games.join("notes.png");
    std::fs::write(&text, b"not an image").unwrap();
    assert_eq!(
        read_cover(&text).unwrap_err(),
        "Choose a PNG, JPEG or WebP image."
    );
    let cut = f.games.join("cut.png");
    std::fs::write(&cut, &png()[..40]).unwrap();
    assert!(read_cover(&cut).unwrap_err().contains("damaged"));

    // A real image between the old 8 MB store limit and 20 MB is accepted and becomes the cover.
    let large = large_png();
    assert!(large.len() as u64 > 8 * MB && (large.len() as u64) < 20 * MB);
    let cover = f.games.join("large.png");
    std::fs::write(&cover, &large).unwrap();
    let id = f
        .manual
        .add(
            "Game",
            exe.to_str().unwrap(),
            cover.to_str().unwrap().into(),
        )
        .await
        .unwrap();
    let (covers,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM artwork_assets WHERE game_id=? AND kind='cover' AND provider_id='user' AND selected=1",
    )
    .bind(&id)
    .fetch_one(f.database.pool())
    .await
    .unwrap();
    assert_eq!(covers, 1);
}

#[tokio::test]
async fn more_than_a_scan_batch_of_games_can_be_added_by_hand() {
    let f = fixture(vec![]).await;
    // The scanner takes at most 100 games per batch; the 101st used to fail every refresh.
    for i in 1..=120 {
        let exe = program(&f, &format!("Game {i:03}"), &format!("Game{i:03}.exe"));
        f.manual
            .add(&format!("Game {i:03}"), exe.to_str().unwrap(), None)
            .await
            .unwrap_or_else(|error| panic!("game {i}: {error}"));
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM game_sources WHERE source_instance_id='manual-local'",
    )
    .fetch_one(f.database.pool())
    .await
    .unwrap();
    assert_eq!(count, 120);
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

#[tokio::test]
async fn an_uninstaller_starts_in_the_games_folder_never_in_shadow_hubs() {
    let games = TempDir::new().unwrap();
    let game = games.path().join("Racer");
    let tools = game.join("tools");
    std::fs::create_dir_all(&tools).unwrap();
    let uninstaller = tools.join("uninstall.exe");
    std::fs::write(&uninstaller, b"MZ").unwrap();
    std::fs::write(game.join("Racer.exe"), b"MZ").unwrap();
    let registered = |location: &str| {
        vec![entry(
            "Racer",
            &[
                ("DisplayName", "Racer"),
                ("InstallLocation", location),
                ("UninstallString", &format!("\"{}\"", uninstaller.display())),
            ],
        )]
    };
    let ours = std::env::current_dir().unwrap();

    // The registered install folder, when it exists.
    let f = fixture(registered(&format!("{}\\", game.display()))).await;
    let id = f
        .manual
        .add("Racer", game.join("Racer.exe").to_str().unwrap(), None)
        .await
        .unwrap();
    let command = f.manual.uninstall_command(&id).await.unwrap().unwrap();
    assert_eq!(command.program, uninstaller);
    let folder = command.folder.unwrap();
    assert_eq!(
        folder.to_string_lossy().trim_end_matches('\\'),
        game.to_string_lossy()
    );
    assert_ne!(folder, ours);

    // Else the uninstaller's own folder (an install folder that is gone, or none at all).
    let gone = games.path().join("Gone");
    assert_eq!(
        working_folder(gone.to_str().unwrap(), &uninstaller),
        Some(tools.clone())
    );
    assert_eq!(working_folder("", &uninstaller), Some(tools.clone()));
    assert_eq!(working_folder("relative\\path", &uninstaller), Some(tools));
    // Windows Installer's own uninstall runs from System32's folder, not from ours.
    let msi = parse_uninstall(
        "MsiExec.exe /X{11111111-1111-1111-1111-111111111111}",
        Path::new(r"C:\Windows"),
    )
    .unwrap();
    assert_eq!(
        msi.folder.as_deref(),
        Some(Path::new(r"C:\Windows\System32"))
    );
}
