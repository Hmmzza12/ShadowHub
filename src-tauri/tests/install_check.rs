//! "I uninstalled it and it still says Play": every source's games are looked at again, a drive that is not
//! connected is not an uninstalled game, and nothing but the installed state ever changes.
use shadow_hub_lib::{
    application::{
        install_check::{CheckOutcome, InstallCheck, Scope},
        launch_service::LaunchService,
        manual_games::ManualGames,
        LibraryService, ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::{LaunchTarget, ScanRunState, SourceGameRef, SourceInstanceId},
    infrastructure::{
        artwork::ArtworkCache,
        launch::{DispatchEvidence, Launcher, ProcessEnumerator, ProcessSnapshot},
        storage::StoragePaths,
        volumes::{Volume, Volumes},
    },
    persistence::{Database, LibraryItem, LibraryPageRequest},
    plugins::{LibrarySource, LibrarySourceRegistry, StoreHandoff},
    sources::{
        epic::EpicSource,
        folder::FolderSource,
        local_support::{RegistryEntry, RegistryReader},
        manual::ManualSource,
        steam::{
            LocalSteamScanner, SteamCredentialProvider, SteamCredentialProviderError,
            SteamOwnedGamesClient, SteamSource, SteamSourceCredentials,
        },
        ubisoft::UbisoftSource,
    },
};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

struct NoKey;
impl SteamCredentialProvider for NoKey {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
        Ok(None)
    }
}

/// Every folder directly under the test's own folder is a "drive".
struct Drives {
    base: PathBuf,
    state: Mutex<BTreeMap<String, Volume>>,
}
impl Drives {
    fn set(&self, drive: &str, state: Volume) {
        self.state.lock().unwrap().insert(drive.into(), state);
    }
}
impl Volumes for Drives {
    fn root(&self, path: &Path) -> Option<PathBuf> {
        let base = self.base.to_string_lossy().to_lowercase();
        let text = path.to_string_lossy().to_lowercase();
        let drive = text.strip_prefix(&base)?.trim_start_matches('\\');
        Some(drive.split('\\').next()?.into())
    }
    fn state(&self, root: &Path) -> Volume {
        self.state
            .lock()
            .unwrap()
            .get(&*root.to_string_lossy())
            .copied()
            .unwrap_or(Volume::Connected(Some(1)))
    }
}

#[derive(Default)]
struct Registry(Mutex<Vec<RegistryEntry>>);
impl RegistryReader for Registry {
    fn children(
        &self,
        path: &str,
        _: &[&str],
    ) -> Result<Vec<RegistryEntry>, shadow_hub_lib::domain::SourceError> {
        Ok(if path.ends_with("Installs") {
            self.0.lock().unwrap().clone()
        } else {
            vec![]
        })
    }
}

struct Quiet;
impl Launcher for Quiet {
    fn validate(&self, _: &LaunchTarget) -> Result<(), String> {
        Ok(())
    }
    fn dispatch(&self, target: &LaunchTarget) -> Result<DispatchEvidence, String> {
        let LaunchTarget::Executable { program, .. } = target else {
            return Ok(DispatchEvidence::default());
        };
        Ok(DispatchEvidence {
            process_id: Some(4_000_000_000),
            image_path: Some(program.clone()),
        })
    }
}
impl ProcessEnumerator for Quiet {
    fn snapshot(&self) -> Result<ProcessSnapshot, String> {
        Ok(ProcessSnapshot::default())
    }
}

struct Pc {
    _temp: tempfile::TempDir,
    base: PathBuf,
    db: Database,
    library: LibraryService,
    scans: ScanCoordinator,
    check: InstallCheck,
    launches: LaunchService,
    manual: ManualGames,
    drives: Arc<Drives>,
    ubisoft: Arc<Registry>,
}

impl Pc {
    async fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        // The long, real spelling: a temp folder can be written with a short name.
        let base = PathBuf::from(
            temp.path()
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .trim_start_matches(r"\\?\"),
        );
        let root = base.join("data");
        for folder in [
            "data/backups",
            "c/steam/steamapps/common",
            "c/epic",
            "d/games",
        ] {
            std::fs::create_dir_all(base.join(folder)).unwrap();
        }
        std::fs::write(
            base.join("c/steam/steamapps/libraryfolders.vdf"),
            format!(
                "\"libraryfolders\"\n{{\n\"0\" {{ \"path\" \"{}\" }}\n\"1\" {{ \"path\" \"{}\" }}\n}}\n",
                base.join(r"c\steam").display().to_string().replace('\\', r"\\"),
                base.join(r"d\library").display().to_string().replace('\\', r"\\"),
            ),
        )
        .unwrap();
        let db = Database::initialize(&StoragePaths {
            root: root.clone(),
            database: root.join("library.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
        })
        .await
        .unwrap();
        let ubisoft = Arc::new(Registry::default());
        let sources: Vec<Arc<dyn LibrarySource>> = vec![
            Arc::new(SteamSource::with_dependencies(
                LocalSteamScanner::new(Some(base.join(r"c\steam"))),
                Arc::new(NoKey),
                Arc::new(SteamOwnedGamesClient::default()),
            )),
            Arc::new(EpicSource::new(base.join(r"c\epic"))),
            Arc::new(FolderSource::with_database(db.pool().clone())),
            Arc::new(ManualSource::new(db.pool().clone())),
            Arc::new(UbisoftSource::new(ubisoft.clone())),
        ];
        let registry = Arc::new(LibrarySourceRegistry::new(sources).unwrap());
        let library = LibraryService::new(&db);
        let scans = ScanCoordinator::initialize(
            &db,
            registry.clone(),
            library.clone(),
            ScanCoordinatorConfig::default(),
        )
        .await
        .unwrap();
        let drives = Arc::new(Drives {
            base: base.clone(),
            state: Mutex::default(),
        });
        let check = InstallCheck::new(
            db.pool().clone(),
            registry.clone(),
            drives.clone(),
            Arc::new(|| 1_800_000_000_000),
        );
        scans.check_after_scans(check.clone());
        let launches = LaunchService::new(
            db.pool().clone(),
            registry,
            Arc::new(Quiet),
            Arc::new(Quiet),
            scans.clone(),
        )
        .await
        .unwrap()
        .with_install_check(check.clone());
        let manual = ManualGames::new(
            db.pool().clone(),
            ArtworkCache::new(&root.join("artwork")).unwrap(),
            scans.clone(),
            vec![],
            PathBuf::from(r"C:\Windows"),
            Arc::new(|| 1_800_000_000_000),
        );
        sqlx::query(
            "INSERT INTO source_scan_paths(source_instance_id,path) VALUES('folder-local',?)",
        )
        .bind(base.join(r"d\games").to_string_lossy().into_owned())
        .execute(db.pool())
        .await
        .unwrap();
        Self {
            _temp: temp,
            base,
            db,
            library,
            scans,
            check,
            launches,
            manual,
            drives,
            ubisoft,
        }
    }
    fn at(&self, path: &str) -> PathBuf {
        self.base.join(path.replace('/', "\\"))
    }
    fn program(&self, path: &str) -> PathBuf {
        let file = self.at(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"MZ").unwrap();
        file
    }
    fn steam_game(&self, library: &str, id: u32, title: &str) {
        self.program(&format!("{library}/steamapps/common/{title}/game.exe"));
        std::fs::write(
            self.at(&format!("{library}/steamapps/appmanifest_{id}.acf")),
            format!("\"AppState\"\n{{\n\"appid\" \"{id}\"\n\"name\" \"{title}\"\n\"installdir\" \"{title}\"\n\"StateFlags\" \"4\"\n}}\n"),
        )
        .unwrap();
    }
    /// As Steam does: the manifest goes, and a folder with the player's own files can stay.
    fn uninstall_steam(&self, library: &str, id: u32) {
        std::fs::remove_file(self.at(&format!("{library}/steamapps/appmanifest_{id}.acf")))
            .unwrap();
    }
    fn epic_game(&self, title: &str) {
        self.program(&format!("d/epic/{title}/game.exe"));
        let manifest = serde_json::json!({
            "AppName": title, "CatalogNamespace": "ns", "CatalogItemId": "item",
            "DisplayName": title, "InstallLocation": self.at(&format!("d/epic/{title}")),
        });
        std::fs::write(
            self.at(&format!("c/epic/{title}.item")),
            manifest.to_string(),
        )
        .unwrap();
    }
    async fn scan(&self, source: &str) {
        let run = self
            .scans
            .start_scan(&SourceInstanceId::new(source))
            .await
            .unwrap();
        for _ in 0..400 {
            let state = self.scans.status(&run.run_id).await.unwrap().state;
            if !matches!(state, ScanRunState::Queued | ScanRunState::Running) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        // The look after the scan ends a moment after the scan itself.
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    }
    async fn look(&self) -> CheckOutcome {
        self.check.check(Scope::All).await.unwrap()
    }
    async fn game(&self, title: &str) -> LibraryItem {
        self.library
            .library_page(LibraryPageRequest::new(0, 100).unwrap())
            .await
            .unwrap()
            .items
            .into_iter()
            .find(|item| item.title.eq_ignore_ascii_case(title))
            .unwrap_or_else(|| panic!("{title} is not in the library"))
    }
    /// "play", "gone" or "away": what the page makes of the game.
    async fn shows(&self, title: &str) -> &'static str {
        let game = self.game(title).await;
        let installed = |copy: &shadow_hub_lib::persistence::LibraryInstallation| {
            copy.state == shadow_hub_lib::domain::InstallationState::Installed
        };
        if game
            .installations
            .iter()
            .any(|copy| installed(copy) && !copy.drive_away)
        {
            "play"
        } else if game.installations.iter().any(|copy| copy.drive_away) {
            "away"
        } else {
            "gone"
        }
    }
}

#[tokio::test]
async fn an_uninstalled_steam_game_is_gone_and_comes_back_when_it_is_installed_again() {
    let pc = Pc::new().await;
    pc.steam_game("c/steam", 10, "Star");
    pc.steam_game("c/steam", 20, "Moon");
    pc.scan("steam-default").await;
    assert_eq!(pc.shows("Star").await, "play");
    let id = pc.game("Star").await.id.to_string();
    sqlx::query(
        "INSERT INTO play_sessions(id,game_id,started_at,ended_at,created_at) VALUES('s',?,1,2,1)",
    )
    .bind(&id)
    .execute(pc.db.pool())
    .await
    .unwrap();

    // The folder is still there, as it is with mods or saves in it.
    pc.uninstall_steam("c/steam", 10);
    assert!(pc.look().await.changed);
    assert_eq!(pc.shows("Star").await, "gone");
    assert_eq!(pc.shows("Moon").await, "play");
    assert!(!pc.look().await.changed, "nothing new, nothing to tell");
    // A scan does not bring it back either, and Play says why it cannot start.
    pc.scan("steam-default").await;
    assert_eq!(pc.shows("Star").await, "gone");
    let error = pc.launches.launch(&id, None).await.unwrap_err();
    assert!(error.contains("isn’t installed any more"), "{error}");
    let install = pc
        .launches
        .handoff_choices(&id, StoreHandoff::Install)
        .await
        .unwrap();
    assert!(install[0].available);

    // It is the same game, with its play time.
    pc.steam_game("c/steam", 10, "Star");
    assert!(pc.look().await.changed);
    assert_eq!(pc.shows("Star").await, "play");
    assert_eq!(pc.game("Star").await.id.to_string(), id);
    let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM play_sessions WHERE game_id=?")
        .bind(&id)
        .fetch_one(pc.db.pool())
        .await
        .unwrap();
    assert_eq!(sessions, 1);
}

#[tokio::test]
async fn a_steam_game_moved_to_another_library_is_scanned_for_not_lost() {
    let pc = Pc::new().await;
    pc.steam_game("c/steam", 10, "Star");
    pc.scan("steam-default").await;
    pc.uninstall_steam("c/steam", 10);
    pc.steam_game("d/library", 10, "Star");
    assert!(pc.look().await.rescan.contains("steam-default"));
    pc.scan("steam-default").await;
    assert_eq!(pc.shows("Star").await, "play");
    assert!(
        pc.look().await.rescan.is_empty(),
        "found: not scanned for again"
    );
}

#[tokio::test]
async fn an_unplugged_drive_is_not_an_uninstalled_game() {
    let pc = Pc::new().await;
    pc.steam_game("d/library", 10, "Star");
    pc.program("d/games/Folder Game/game.exe");
    pc.scan("steam-default").await;
    pc.scan("folder-local").await;
    let added = pc.program("d/mine/tool.exe");
    pc.manual
        .add("Added Game", &added.to_string_lossy(), None)
        .await
        .unwrap();
    pc.look().await;
    for title in ["Star", "Folder Game", "Added Game"] {
        assert_eq!(pc.shows(title).await, "play", "{title}");
    }

    // Unplugged: the drive and everything on it is gone from the PC.
    std::fs::rename(pc.at("d"), pc.at("unplugged")).unwrap();
    pc.drives.set("d", Volume::Away);
    assert!(pc.look().await.changed);
    for title in ["Star", "Folder Game", "Added Game"] {
        assert_eq!(pc.shows(title).await, "away", "{title}");
    }
    let id = pc.game("Added Game").await.id.to_string();
    let error = pc.launches.launch(&id, None).await.unwrap_err();
    assert!(error.contains("isn’t connected"), "{error}");
    // A scan while it is away changes nothing.
    pc.scan("manual-local").await;
    assert_eq!(pc.shows("Added Game").await, "away");

    // Another drive under the same letter is not this one.
    std::fs::create_dir_all(pc.at("d")).unwrap();
    pc.drives.set("d", Volume::Connected(Some(2)));
    pc.look().await;
    for title in ["Star", "Folder Game", "Added Game"] {
        assert_eq!(pc.shows(title).await, "away", "{title}");
    }

    std::fs::remove_dir_all(pc.at("d")).unwrap();
    std::fs::rename(pc.at("unplugged"), pc.at("d")).unwrap();
    pc.drives.set("d", Volume::Connected(Some(1)));
    assert!(pc.look().await.changed);
    for title in ["Star", "Folder Game", "Added Game"] {
        assert_eq!(pc.shows(title).await, "play", "{title}");
    }
}

#[tokio::test]
async fn a_game_that_was_already_gone_stays_gone_when_its_drive_is_unplugged() {
    let pc = Pc::new().await;
    pc.steam_game("d/library", 10, "Star");
    pc.scan("steam-default").await;
    pc.uninstall_steam("d/library", 10);
    pc.look().await;
    pc.drives.set("d", Volume::Away);
    assert!(!pc.look().await.changed);
    assert_eq!(pc.shows("Star").await, "gone");
}

#[tokio::test]
async fn an_uninstalled_epic_game_offers_the_launchers_own_install() {
    let pc = Pc::new().await;
    pc.epic_game("Quest");
    pc.epic_game("Other");
    pc.scan("epic-local").await;
    assert_eq!(pc.shows("Quest").await, "play");
    std::fs::remove_file(pc.at("c/epic/Quest.item")).unwrap();
    // One manifest that cannot be read: a missing game is not certain, while its folder is still there.
    std::fs::write(pc.at("c/epic/broken.item"), "{").unwrap();
    pc.look().await;
    assert_eq!(pc.shows("Quest").await, "play");
    std::fs::remove_file(pc.at("c/epic/broken.item")).unwrap();
    pc.look().await;
    assert_eq!(pc.shows("Quest").await, "gone");
    assert_eq!(pc.shows("Other").await, "play");
    let source = EpicSource::new(pc.at("c/epic"));
    let game = SourceGameRef {
        source_instance_id: "epic-local".into(),
        source_game_id: r#"["ns","item","Quest"]"#.into(),
    };
    assert_eq!(
        source.store_handoff(&game, StoreHandoff::Install).unwrap(),
        LaunchTarget::Uri("com.epicgames.launcher://apps/ns%3Aitem%3AQuest?action=install".into())
    );
    assert!(source
        .store_handoff(&game, StoreHandoff::Uninstall)
        .is_err());
}

#[tokio::test]
async fn a_store_that_keeps_its_list_in_the_registry_is_looked_at_too() {
    let pc = Pc::new().await;
    pc.program("d/ubi/Keep/game.exe");
    pc.program("d/ubi/Drop/game.exe");
    let entry = |id: &str, folder: PathBuf| RegistryEntry {
        key: id.into(),
        values: BTreeMap::from([("InstallDir".into(), folder.to_string_lossy().into_owned())]),
    };
    *pc.ubisoft.0.lock().unwrap() = vec![
        entry("1", pc.at("d/ubi/Keep")),
        entry("2", pc.at("d/ubi/Drop")),
    ];
    pc.scan("ubisoft-local").await;
    pc.ubisoft.0.lock().unwrap().pop();
    pc.look().await;
    assert_eq!(pc.shows("Keep").await, "play");
    assert_eq!(pc.shows("Drop").await, "gone");
}

#[tokio::test]
async fn a_game_folder_without_a_program_is_gone_and_a_moved_game_is_located() {
    let pc = Pc::new().await;
    let program = pc.program("d/games/Folder Game/game.exe");
    std::fs::write(pc.at("d/games/Folder Game/settings.ini"), "kept").unwrap();
    pc.scan("folder-local").await;
    assert_eq!(pc.shows("Folder Game").await, "play");
    let id = pc.game("Folder Game").await.id.to_string();
    std::fs::remove_file(&program).unwrap();
    pc.look().await;
    assert_eq!(pc.shows("Folder Game").await, "gone");

    let moved = pc.program("d/moved/Folder Game/game.exe");
    pc.manual
        .locate(&id, &moved.to_string_lossy())
        .await
        .unwrap();
    pc.look().await;
    assert_eq!(pc.shows("Folder Game").await, "play");
    let game = pc.game("Folder Game").await;
    assert_eq!(game.id.to_string(), id);
    assert_eq!(game.sources.len(), 2);
    let usable = pc.launches.choices(&id).await.unwrap();
    assert_eq!(usable.iter().filter(|choice| choice.available).count(), 1);
}

#[tokio::test]
async fn an_added_game_is_located_as_the_same_game_and_can_still_be_removed() {
    let pc = Pc::new().await;
    let old = pc.program("d/mine/tool.exe");
    let id = pc
        .manual
        .add("Added Game", &old.to_string_lossy(), None)
        .await
        .unwrap();
    let source = pc.game("Added Game").await.sources[0]
        .game_source_id
        .clone();
    pc.look().await;
    // Only the program is gone; the folder is still there with other files.
    std::fs::write(pc.at("d/mine/notes.txt"), "kept").unwrap();
    std::fs::remove_file(&old).unwrap();
    pc.look().await;
    assert_eq!(pc.shows("Added Game").await, "gone");
    pc.scan("manual-local").await;
    assert_eq!(
        pc.shows("Added Game").await,
        "gone",
        "a scan does not bring it back"
    );

    let other = pc.program("d/other/other.exe");
    pc.manual
        .add("Other Game", &other.to_string_lossy(), None)
        .await
        .unwrap();
    let taken = pc
        .manual
        .locate(&id, &other.to_string_lossy())
        .await
        .unwrap_err();
    assert!(taken.contains("Other Game"), "{taken}");
    assert!(pc.manual.locate(&id, &old.to_string_lossy()).await.is_err());

    let new = pc.program("d/new place/tool.exe");
    pc.manual.locate(&id, &new.to_string_lossy()).await.unwrap();
    pc.scan("manual-local").await;
    pc.look().await;
    let game = pc.game("Added Game").await;
    assert_eq!(pc.shows("Added Game").await, "play");
    assert_eq!((game.id.to_string(), game.sources.len()), (id.clone(), 1));
    assert_eq!(game.sources[0].game_source_id, source);
    let entries: Vec<String> =
        sqlx::query_scalar("SELECT program FROM manual_games ORDER BY program")
            .fetch_all(pc.db.pool())
            .await
            .unwrap();
    assert_eq!(
        entries.len(),
        2,
        "the old program is not kept as a second game"
    );
    let removed = pc.manual.remove(&id).await.unwrap();
    assert_eq!(removed.len(), 1);
    pc.manual.restore(&id, &removed).await.unwrap();
    assert_eq!(pc.shows("Added Game").await, "play");

    // A store's game is not located by hand.
    pc.steam_game("c/steam", 10, "Star");
    pc.scan("steam-default").await;
    let star = pc.game("Star").await.id.to_string();
    assert!(pc
        .manual
        .locate(&star, &new.to_string_lossy())
        .await
        .is_err());
}
