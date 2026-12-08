//! Games played on Steam but not installed (round 2, part 2): Steam's own files hold their play, the store
//! says which of them are games and what they are called, and the library lists them as "Not installed",
//! without anyone pressing refresh, never removes them, and hands Install to Steam.
#![cfg(windows)]

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        launch_service::LaunchService, steam_played::SteamPlayedGames, LibraryService,
        ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::{OwnershipState, ScanObservation, ScanRunState, SourceInstanceId},
    infrastructure::{
        launch::{NativeLauncher, NativeProcesses},
        storage::StoragePaths,
    },
    persistence::{Database, LibraryItem, LibraryPageRequest},
    plugins::{LibrarySource, LibrarySourceRegistry, StoreHandoff},
    sources::steam::{
        catalog::SteamCatalog, LocalPlay, LocalSteamScanner, SteamApiError,
        SteamCredentialProvider, SteamCredentialProviderError, SteamOwnershipProvider, SteamSource,
        SteamSourceCredentials,
    },
};
use tempfile::TempDir;

const SOURCE_ID: &str = "steam-default";
const ACCOUNT: u64 = 1000;

struct NoCredentials;
impl SteamCredentialProvider for NoCredentials {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
        Ok(None)
    }
}
struct NoOwnership;
#[async_trait]
impl SteamOwnershipProvider for NoOwnership {
    async fn fetch(
        &self,
        _: &SourceInstanceId,
        _: &str,
        _: &str,
    ) -> Result<Vec<ScanObservation>, SteamApiError> {
        Ok(vec![])
    }
}

/// The store, as the test scripts it: what it would say, what it was already asked, and what it was asked.
struct FakeCatalog {
    script: HashMap<u32, Option<&'static str>>,
    kept: Mutex<HashMap<u32, Option<String>>>,
    asked: Mutex<Vec<Vec<u32>>>,
    unreachable: AtomicBool,
}
impl FakeCatalog {
    fn new(script: &[(u32, Option<&'static str>)]) -> Arc<Self> {
        Arc::new(Self {
            script: script.iter().copied().collect(),
            kept: Mutex::default(),
            asked: Mutex::default(),
            unreachable: AtomicBool::new(false),
        })
    }
    fn already_asked(&self) {
        let mut kept = self.kept.lock().unwrap();
        for (id, name) in &self.script {
            kept.insert(*id, name.map(str::to_owned));
        }
    }
}
#[async_trait]
impl SteamCatalog for FakeCatalog {
    async fn games(&self, app_ids: &[u32]) -> HashMap<u32, String> {
        let kept = self.kept.lock().unwrap();
        app_ids
            .iter()
            .filter_map(|id| Some((*id, kept.get(id)?.clone()?)))
            .collect()
    }
    async fn unasked(&self, app_ids: &[u32]) -> Vec<u32> {
        let kept = self.kept.lock().unwrap();
        app_ids
            .iter()
            .copied()
            .filter(|id| !kept.contains_key(id))
            .collect()
    }
    async fn ask(&self, app_ids: &[u32]) -> Result<(), String> {
        if self.unreachable.load(Ordering::SeqCst) {
            return Err("Steam's store could not be reached.".into());
        }
        self.asked.lock().unwrap().push(app_ids.to_vec());
        let mut kept = self.kept.lock().unwrap();
        for id in app_ids {
            kept.insert(
                *id,
                self.script.get(id).copied().flatten().map(str::to_owned),
            );
        }
        Ok(())
    }
}

/// Played on the account: (app, minutes, last played in seconds).
type Plays = Vec<(u32, u64, Option<u64>)>;

fn write_steam(root: &Path, installed: &[(u32, &str)], plays: &Plays) {
    let steamapps = root.join("steamapps");
    fs::create_dir_all(steamapps.join("common")).unwrap();
    fs::write(
        steamapps.join("libraryfolders.vdf"),
        format!(
            "\"libraryfolders\" {{ \"0\" {{ \"path\" \"{}\" }} }}",
            root.to_string_lossy().replace('\\', "\\\\")
        ),
    )
    .unwrap();
    for (app, title) in installed {
        fs::create_dir_all(steamapps.join("common").join(format!("Game {app}"))).unwrap();
        fs::write(
            steamapps.join(format!("appmanifest_{app}.acf")),
            format!("\"AppState\" {{ \"appid\" \"{app}\" \"name\" \"{title}\" \"StateFlags\" \"4\" \"installdir\" \"Game {app}\" }}"),
        )
        .unwrap();
    }
    fs::create_dir_all(root.join("config")).unwrap();
    fs::write(
        root.join("config").join("loginusers.vdf"),
        format!(
            "\"users\" {{ \"{}\" {{ \"AccountName\" \"x\" \"Timestamp\" \"1700000000\" }} }}",
            76_561_197_960_265_728_u64 + ACCOUNT
        ),
    )
    .unwrap();
    let config = root
        .join("userdata")
        .join(ACCOUNT.to_string())
        .join("config");
    fs::create_dir_all(&config).unwrap();
    let apps: String = plays
        .iter()
        .map(|(app, minutes, last)| {
            format!(
                "\"{app}\" {{ \"Playtime\" \"{minutes}\" {} }}",
                last.map(|at| format!("\"LastPlayed\" \"{at}\""))
                    .unwrap_or_default()
            )
        })
        .collect();
    fs::write(
        config.join("localconfig.vdf"),
        format!("\"UserLocalConfigStore\" {{ \"Software\" {{ \"Valve\" {{ \"Steam\" {{ \"apps\" {{ {apps} }} }} }} }} }}"),
    )
    .unwrap();
}

struct Fixture {
    _temporary: TempDir,
    root: std::path::PathBuf,
    database: Database,
    library: LibraryService,
    coordinator: ScanCoordinator,
    catalog: Arc<FakeCatalog>,
    registry: Arc<LibrarySourceRegistry>,
}

async fn fixture(catalog: Arc<FakeCatalog>, installed: &[(u32, &str)], plays: &Plays) -> Fixture {
    let temporary = TempDir::new().unwrap();
    let root = temporary.path().join("Steam");
    write_steam(&root, installed, plays);
    let data = temporary.path().join("data");
    let paths = StoragePaths {
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
        root: data.clone(),
    };
    fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    let library = LibraryService::new(&database);
    let source: Arc<dyn LibrarySource> = Arc::new(
        SteamSource::with_dependencies(
            LocalSteamScanner::new(Some(root.clone())),
            Arc::new(NoCredentials),
            Arc::new(NoOwnership),
        )
        .with_catalog(catalog.clone()),
    );
    let registry = Arc::new(LibrarySourceRegistry::new([source]).unwrap());
    let coordinator = ScanCoordinator::initialize(
        &database,
        registry.clone(),
        library.clone(),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    Fixture {
        _temporary: temporary,
        root,
        database,
        library,
        coordinator,
        catalog,
        registry,
    }
}

impl Fixture {
    async fn scan(&self) {
        let queued = self
            .coordinator
            .start_scan(&SourceInstanceId::new(SOURCE_ID))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let state = self.coordinator.status(&queued.run_id).await.unwrap().state;
                if !matches!(state, ScanRunState::Queued | ScanRunState::Running) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the Steam scan did not finish");
    }

    async fn items(&self, filter: &str) -> Vec<LibraryItem> {
        self.library
            .library_page(
                LibraryPageRequest::new(0, 200)
                    .unwrap()
                    .filtered(filter, "")
                    .unwrap(),
            )
            .await
            .unwrap()
            .items
    }

    /// Waits until the library has this many games (a scan started by the worker runs on its own).
    async fn until_games(&self, total: usize) -> Vec<LibraryItem> {
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let items = self.items("all").await;
                if items.len() == total {
                    break items;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the library did not reach the expected number of games")
    }

    fn worker(&self, plays: &Plays) -> SteamPlayedGames {
        let table: HashMap<u32, LocalPlay> = plays
            .iter()
            .map(|(app, minutes, last)| {
                (
                    *app,
                    LocalPlay {
                        minutes: *minutes,
                        last_played: *last,
                    },
                )
            })
            .collect();
        SteamPlayedGames::with_reader(
            self.database.pool().clone(),
            Arc::new(move || table.clone()),
            self.catalog.clone(),
            self.coordinator.clone(),
            SourceInstanceId::new(SOURCE_ID),
            Arc::new(|| 5_000_000),
        )
    }
}

fn plays() -> Plays {
    vec![
        (10, 120, Some(1_700_000_000)), // installed
        (20, 300, Some(1_700_000_100)), // a game, not installed
        (30, 50, None),                 // a soundtrack
        (40, 90, Some(1_699_000_000)),  // not in the store (a runtime)
        (50, 0, Some(1_698_000_000)),   // a game opened for less than a minute: no play
        (60, 10, None),                 // a game, played ten minutes
    ]
}

fn catalog() -> Arc<FakeCatalog> {
    FakeCatalog::new(&[
        (10, Some("Installed One")),
        (20, Some("Far Away")),
        (30, None),
        (40, None),
        (50, Some("Never Played")),
        (60, Some("Tiny Game")),
    ])
}

#[tokio::test]
async fn played_games_that_are_not_installed_are_listed_with_their_hours_and_never_removed_by_a_scan(
) {
    let catalog = catalog();
    catalog.already_asked();
    let f = fixture(catalog, &[(10, "Installed One")], &plays()).await;
    f.scan().await;

    // The installed game, and the two played games that are not installed: not the soundtrack, the app
    // the store does not list, or the game that was never played.
    let all = f.items("all").await;
    let titles: Vec<&str> = all.iter().map(|item| item.title.as_str()).collect();
    assert_eq!(titles, ["Far Away", "Installed One", "Tiny Game"]);
    let away = all.iter().find(|i| i.title == "Far Away").unwrap();
    // Not installed (no installation at all), hours and last played from Steam's own file; ownership is
    // not claimed.
    assert!(away.installations.is_empty());
    assert_eq!(away.sources[0].ownership, OwnershipState::Unknown);
    assert_eq!(away.played_ms, 300 * 60_000);
    assert_eq!(away.last_played_at, Some(1_700_000_100_000));
    let not_installed: Vec<String> = f
        .items("not_installed")
        .await
        .into_iter()
        .map(|i| i.title)
        .collect();
    assert_eq!(not_installed, ["Far Away", "Tiny Game"]);

    // Steam stops listing the play (the file changes), and the games stay.
    write_steam(&f.root, &[(10, "Installed One")], &vec![(10, 120, None)]);
    f.scan().await;
    assert_eq!(f.items("all").await.len(), 3);
    // They can be hidden like any game, and stay hidden through a scan.
    sqlx::query(
        "INSERT INTO collection_entries(game_id,favorite,hidden,updated_at) VALUES(?,0,1,1)",
    )
    .bind(away.id.to_string())
    .execute(f.database.pool())
    .await
    .unwrap();
    f.scan().await;
    assert_eq!(f.items("all").await.len(), 2);
    assert_eq!(f.items("hidden").await.len(), 1);
}

#[tokio::test]
async fn a_game_appears_after_the_update_without_a_refresh_the_store_is_asked_once_and_install_goes_to_steam(
) {
    let catalog = catalog();
    let f = fixture(catalog.clone(), &[(10, "Installed One")], &plays()).await;
    let worker = f.worker(&plays());

    // Nothing is in the library and nobody pressed refresh: the worker asks the store and starts the scan.
    assert_eq!(worker.look().await.unwrap(), 3);
    let items = f.until_games(3).await;
    let asked: Vec<u32> = {
        let mut ids: Vec<u32> = catalog
            .asked
            .lock()
            .unwrap()
            .iter()
            .flatten()
            .copied()
            .collect();
        ids.sort_unstable();
        ids
    };
    // Every app with play, once; not the game that was never played.
    assert_eq!(asked, [10, 20, 30, 40, 60]);
    assert_eq!(catalog.asked.lock().unwrap().len(), 1);

    // A second look finds nothing new to ask or add.
    assert_eq!(worker.look().await.unwrap(), 0);
    assert_eq!(catalog.asked.lock().unwrap().len(), 1);
    assert_eq!(f.items("all").await.len(), 3);

    // Install is handed to Steam for a game that is not installed (no installation, only a Steam entry).
    let launches = LaunchService::new(
        f.database.pool().clone(),
        f.registry.clone(),
        Arc::new(NativeLauncher),
        Arc::new(NativeProcesses),
        f.coordinator.clone(),
    )
    .await
    .unwrap();
    let away = items.iter().find(|i| i.title == "Far Away").unwrap();
    let choices = launches
        .handoff_choices(&away.id.to_string(), StoreHandoff::Install)
        .await
        .unwrap();
    assert_eq!(choices.len(), 1);
    assert!(choices[0].available, "{}", choices[0].message);
    assert_eq!(choices[0].label, "Steam");
    // The same game is the one an install later joins: the identity is Steam plus the app number.
    let known: HashSet<String> =
        sqlx::query_scalar("SELECT external_id FROM game_sources WHERE game_id=?")
            .bind(away.id.to_string())
            .fetch_all(f.database.pool())
            .await
            .unwrap()
            .into_iter()
            .collect();
    assert_eq!(known, HashSet::from(["20".to_owned()]));
}

#[tokio::test]
async fn when_the_store_cannot_be_reached_nothing_is_added_and_the_next_look_tries_again() {
    let catalog = catalog();
    catalog.unreachable.store(true, Ordering::SeqCst);
    let f = fixture(catalog.clone(), &[(10, "Installed One")], &plays()).await;
    let worker = f.worker(&plays());
    assert!(worker.look().await.is_err());
    assert!(f.items("all").await.is_empty());
    // The installed games are still listed by a scan, which never waits for the store.
    f.scan().await;
    assert_eq!(f.items("all").await.len(), 1);

    catalog.unreachable.store(false, Ordering::SeqCst);
    assert_eq!(worker.look().await.unwrap(), 2);
    f.until_games(3).await;
}
