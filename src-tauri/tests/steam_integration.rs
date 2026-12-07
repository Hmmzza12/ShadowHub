#![cfg(windows)]

use std::{
    collections::VecDeque,
    fs,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::{LibraryService, ScanCoordinator, ScanCoordinatorConfig},
    domain::{
        InstallationState, OwnershipState, ScanObservation, ScanProgress, ScanRunId, ScanRunState,
        SourceGameRef, SourceInstanceId,
    },
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryPage, LibraryPageRequest},
    plugins::{LibrarySource, LibrarySourceRegistry},
    sources::steam::{
        LocalSteamScanner, SteamApiError, SteamCredentialProvider, SteamCredentialProviderError,
        SteamOwnershipProvider, SteamSource, SteamSourceCredentials,
    },
};
use tempfile::TempDir;
use tokio::sync::Notify;

const SOURCE_ID: &str = "steam-default";
const STEAM_ID: &str = "76561198000000000";

struct Credentials(Option<SteamSourceCredentials>);

impl Credentials {
    fn configured() -> Self {
        Self(Some(SteamSourceCredentials::new(STEAM_ID, "test-key")))
    }

    fn missing() -> Self {
        Self(None)
    }
}

impl SteamCredentialProvider for Credentials {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
        Ok(self
            .0
            .as_ref()
            .map(|value| SteamSourceCredentials::new(value.steam_id(), value.api_key())))
    }
}

struct FakeOwnership {
    outcomes: Mutex<VecDeque<Result<Vec<ScanObservation>, SteamApiError>>>,
}

impl FakeOwnership {
    fn new(outcomes: Vec<Result<Vec<ScanObservation>, SteamApiError>>) -> Self {
        Self {
            outcomes: Mutex::new(outcomes.into()),
        }
    }
}

#[async_trait]
impl SteamOwnershipProvider for FakeOwnership {
    async fn fetch(
        &self,
        _source_instance_id: &SourceInstanceId,
        _steam_id: &str,
        _api_key: &str,
    ) -> Result<Vec<ScanObservation>, SteamApiError> {
        self.outcomes
            .lock()
            .unwrap()
            .pop_front()
            .expect("a fake API outcome is configured")
    }
}

struct BlockingOwnership {
    started: Arc<Notify>,
    release: Arc<Notify>,
}

#[async_trait]
impl SteamOwnershipProvider for BlockingOwnership {
    async fn fetch(
        &self,
        _source_instance_id: &SourceInstanceId,
        _steam_id: &str,
        _api_key: &str,
    ) -> Result<Vec<ScanObservation>, SteamApiError> {
        self.started.notify_one();
        self.release.notified().await;
        Ok(vec![remote_game(9_999, "Late remote game")])
    }
}

struct Fixture {
    _temporary: TempDir,
    paths: StoragePaths,
    database: Database,
    library: LibraryService,
    coordinator: ScanCoordinator,
}

impl Fixture {
    async fn new(
        temporary: TempDir,
        local: LocalSteamScanner,
        credentials: Arc<dyn SteamCredentialProvider>,
        ownership: Arc<dyn SteamOwnershipProvider>,
    ) -> Self {
        let paths = storage_paths(&temporary.path().join("dataset"));
        let database = Database::initialize(&paths).await.unwrap();
        let library = LibraryService::new(&database);
        let source: Arc<dyn LibrarySource> = Arc::new(SteamSource::with_dependencies(
            local,
            credentials,
            ownership,
        ));
        let registry = Arc::new(LibrarySourceRegistry::new([source]).unwrap());
        let coordinator = ScanCoordinator::initialize(
            &database,
            registry,
            library.clone(),
            ScanCoordinatorConfig::default(),
        )
        .await
        .unwrap();
        Self {
            _temporary: temporary,
            paths,
            database,
            library,
            coordinator,
        }
    }

    async fn scan(&self) -> ScanProgress {
        let queued = self
            .coordinator
            .start_scan(&SourceInstanceId::new(SOURCE_ID))
            .await
            .unwrap();
        wait_for_terminal(&self.coordinator, &queued.run_id).await
    }

    async fn page(&self) -> LibraryPage {
        self.library
            .library_page(LibraryPageRequest::new(0, 200).unwrap())
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn installed_only_scan_works_without_api_credentials() {
    let temporary = TempDir::new().unwrap();
    let steam_root = temporary.path().join("Steam Local");
    prepare_local(&steam_root, &[(10, "Installed", true)]);
    let fixture = Fixture::new(
        temporary,
        LocalSteamScanner::new(Some(steam_root)),
        Arc::new(Credentials::missing()),
        Arc::new(FakeOwnership::new(vec![])),
    )
    .await;

    assert_eq!(fixture.scan().await.state, ScanRunState::Completed);
    let page = fixture.page().await;
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].sources[0].ownership, OwnershipState::Unknown);
    assert_eq!(
        page.items[0].installations[0].state,
        InstallationState::Installed
    );
}

#[tokio::test]
async fn local_and_remote_facts_merge_repeat_without_duplicates_and_survive_restart() {
    let temporary = TempDir::new().unwrap();
    let steam_root = temporary.path().join("Steam Combined");
    prepare_local(&steam_root, &[(10, "Local title", true)]);
    let remote = vec![
        remote_game(10, "Remote title"),
        remote_game(20, "Owned only"),
    ];
    let fixture = Fixture::new(
        temporary,
        LocalSteamScanner::new(Some(steam_root)),
        Arc::new(Credentials::configured()),
        Arc::new(FakeOwnership::new(vec![Ok(remote.clone()), Ok(remote)])),
    )
    .await;

    assert_eq!(fixture.scan().await.state, ScanRunState::Completed);
    assert_eq!(fixture.scan().await.state, ScanRunState::Completed);
    let page = fixture.page().await;
    assert_eq!(page.total, 2);
    let combined = page
        .items
        .iter()
        .find(|item| {
            item.sources[0].ownership == OwnershipState::Owned && !item.installations.is_empty()
        })
        .unwrap();
    assert_eq!(
        combined.installations[0].state,
        InstallationState::Installed
    );

    let paths = fixture.paths.clone();
    fixture.database.pool().close().await;
    let reopened = Database::initialize(&paths).await.unwrap();
    let restored = LibraryService::new(&reopened)
        .library_page(LibraryPageRequest::new(0, 200).unwrap())
        .await
        .unwrap();
    assert_eq!(restored.total, 2);
}

#[tokio::test]
async fn api_failure_is_partial_and_never_removes_existing_ownership() {
    let temporary = TempDir::new().unwrap();
    let steam_root = temporary.path().join("Steam API failure");
    prepare_local(&steam_root, &[(10, "Installed", true)]);
    let fixture = Fixture::new(
        temporary,
        LocalSteamScanner::new(Some(steam_root)),
        Arc::new(Credentials::configured()),
        Arc::new(FakeOwnership::new(vec![
            Ok(vec![remote_game(10, "Owned")]),
            Err(SteamApiError::Timeout),
        ])),
    )
    .await;

    assert_eq!(fixture.scan().await.state, ScanRunState::Completed);
    assert_eq!(fixture.scan().await.state, ScanRunState::Partial);
    assert_eq!(
        fixture.page().await.items[0].sources[0].ownership,
        OwnershipState::Owned
    );
}

#[tokio::test]
async fn api_only_ownership_survives_an_unavailable_local_library() {
    let temporary = TempDir::new().unwrap();
    let missing_root = temporary.path().join("Offline Steam");
    let fixture = Fixture::new(
        temporary,
        LocalSteamScanner::new(Some(missing_root)),
        Arc::new(Credentials::configured()),
        Arc::new(FakeOwnership::new(vec![Ok(vec![remote_game(
            20,
            "Owned only",
        )])])),
    )
    .await;

    assert_eq!(fixture.scan().await.state, ScanRunState::Partial);
    let page = fixture.page().await;
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].sources[0].ownership, OwnershipState::Owned);
    assert!(page.items[0].installations.is_empty());
}

#[tokio::test]
async fn malformed_local_manifest_is_partial_without_hiding_valid_or_remote_games() {
    let temporary = TempDir::new().unwrap();
    let steam_root = temporary.path().join("Steam Partial");
    prepare_local(&steam_root, &[(10, "Valid", true)]);
    fs::write(
        steam_root.join("steamapps").join("appmanifest_11.acf"),
        "\"AppState\" { \"appid\" \"11\"",
    )
    .unwrap();
    let fixture = Fixture::new(
        temporary,
        LocalSteamScanner::new(Some(steam_root)),
        Arc::new(Credentials::configured()),
        Arc::new(FakeOwnership::new(vec![Ok(vec![remote_game(20, "Owned")])])),
    )
    .await;

    assert_eq!(fixture.scan().await.state, ScanRunState::Partial);
    assert_eq!(fixture.page().await.total, 2);
}

#[tokio::test]
async fn cancellation_keeps_committed_local_batches() {
    let temporary = TempDir::new().unwrap();
    let steam_root = temporary.path().join("Steam Cancellation");
    let games = (1..=150)
        .map(|app_id| (app_id, format!("Game {app_id}"), true))
        .collect::<Vec<_>>();
    prepare_local_owned(&steam_root, &games);
    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let fixture = Fixture::new(
        temporary,
        LocalSteamScanner::new(Some(steam_root)),
        Arc::new(Credentials::configured()),
        Arc::new(BlockingOwnership {
            started: started.clone(),
            release: release.clone(),
        }),
    )
    .await;
    let queued = fixture
        .coordinator
        .start_scan(&SourceInstanceId::new(SOURCE_ID))
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), started.notified())
        .await
        .unwrap();
    assert!(fixture
        .coordinator
        .cancel_scan(&queued.run_id)
        .await
        .unwrap());
    release.notify_one();

    let cancelled = wait_for_terminal(&fixture.coordinator, &queued.run_id).await;
    assert_eq!(cancelled.state, ScanRunState::Cancelled);
    assert!(cancelled.committed_observations > 0);
    assert_eq!(fixture.page().await.total, cancelled.committed_observations);
}

fn storage_paths(root: &Path) -> StoragePaths {
    let root = root.to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    fs::create_dir_all(&paths.backups).unwrap();
    paths
}

fn prepare_local(root: &Path, games: &[(u32, &str, bool)]) {
    let owned = games
        .iter()
        .map(|(app_id, title, installed)| (*app_id, (*title).to_owned(), *installed))
        .collect::<Vec<_>>();
    prepare_local_owned(root, &owned);
}

fn prepare_local_owned(root: &Path, games: &[(u32, String, bool)]) {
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
    for (app_id, title, installed) in games {
        let install_dir = format!("Game {app_id}");
        if *installed {
            fs::create_dir_all(steamapps.join("common").join(&install_dir)).unwrap();
        }
        fs::write(
            steamapps.join(format!("appmanifest_{app_id}.acf")),
            format!(
                "\"AppState\" {{ \"appid\" \"{app_id}\" \"name\" \"{title}\" \"StateFlags\" \"4\" \"installdir\" \"{install_dir}\" }}"
            ),
        )
        .unwrap();
    }
}

fn remote_game(app_id: u32, title: &str) -> ScanObservation {
    ScanObservation {
        reported_playtime_ms: None,
        reported_last_played_at: None,
        identifiers: vec![],
        game: SourceGameRef {
            source_instance_id: SourceInstanceId::new(SOURCE_ID),
            source_game_id: app_id.to_string(),
        },
        title: Some(title.to_owned()),
        ownership: OwnershipState::Owned,
        installations: Vec::new(),
    }
}

fn terminal(state: ScanRunState) -> bool {
    matches!(
        state,
        ScanRunState::Completed
            | ScanRunState::Partial
            | ScanRunState::Cancelled
            | ScanRunState::Failed
            | ScanRunState::Interrupted
    )
}

async fn wait_for_terminal(coordinator: &ScanCoordinator, run_id: &ScanRunId) -> ScanProgress {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let progress = coordinator.status(run_id).await.unwrap();
            if terminal(progress.state) {
                break progress;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("Steam scan did not finish")
}
