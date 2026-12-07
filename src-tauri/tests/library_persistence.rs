use std::{num::NonZeroUsize, path::PathBuf};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::{LibraryService, LibraryServiceError},
    domain::{
        Availability, InstallationObservation, InstallationState, OwnershipState, ScanBatch,
        ScanCompletion, ScanContext, ScanObservation, ScanSummary, SourceError, SourceGameRef,
        SourceInstanceId, SourceTypeId,
    },
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryPageRequest, LibraryPersistenceError, PageRequestError},
    plugins::{LibrarySource, ScanSink, SourceCapabilities, SourceDescriptor},
};
use sqlx::Executor;
use tempfile::TempDir;

struct FakeSource {
    instance_id: SourceInstanceId,
    descriptor: SourceDescriptor,
}

impl FakeSource {
    fn new(instance_id: &str) -> Self {
        Self::of_type(instance_id, "fake")
    }

    fn of_type(instance_id: &str, source_type: &str) -> Self {
        Self {
            instance_id: SourceInstanceId::new(instance_id),
            descriptor: SourceDescriptor {
                source_type_id: SourceTypeId::new(source_type),
                display_name: format!("Source {instance_id}"),
                capabilities: SourceCapabilities {
                    library_scan: true,
                    launch_target: false,
                },
                required_configuration: Vec::new(),
            },
        }
    }
}

#[async_trait]
impl LibrarySource for FakeSource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.instance_id
    }

    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }

    async fn availability(&self) -> Result<Availability, SourceError> {
        Ok(Availability::Available)
    }

    async fn scan(
        &self,
        _context: &ScanContext,
        _sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        Ok(ScanSummary {
            observations: 0,
            batches: 0,
            completion: ScanCompletion::Complete,
        })
    }
}

struct Fixture {
    _temporary: TempDir,
    paths: StoragePaths,
    database: Database,
    service: LibraryService,
}

impl Fixture {
    async fn new() -> Self {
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
        let service = LibraryService::new(&database);
        Self {
            _temporary: temporary,
            paths,
            database,
            service,
        }
    }

    async fn register(&self, source: &FakeSource) {
        assert!(self.service.register_source(source).await.unwrap());
    }
}

fn observation(source: &str, external_id: &str, title: Option<&str>) -> ScanObservation {
    ScanObservation {
        reported_playtime_ms: None,
        reported_last_played_at: None,
        identifiers: vec![],
        game: SourceGameRef {
            source_instance_id: SourceInstanceId::new(source),
            source_game_id: external_id.into(),
        },
        title: title.map(str::to_owned),
        ownership: OwnershipState::Unknown,
        installations: Vec::new(),
    }
}

fn installed(location: &str, path: &str) -> InstallationObservation {
    InstallationObservation {
        location_key: location.into(),
        state: InstallationState::Installed,
        install_path: Some(PathBuf::from(path)),
    }
}

fn batch(observations: Vec<ScanObservation>) -> ScanBatch {
    ScanContext::new(NonZeroUsize::new(32).unwrap())
        .batch(observations)
        .unwrap()
}

#[tokio::test(flavor = "current_thread")]
async fn new_observation_creates_stable_canonical_identity_and_is_idempotent() {
    let fixture = Fixture::new().await;
    let source = FakeSource::new("source-a");
    fixture.register(&source).await;
    let before = fixture.service.revision().await.unwrap();
    let observation = observation("source-a", "external-1", Some("First Game"));

    let first = fixture
        .service
        .ingest_batch(batch(vec![observation.clone()]))
        .await
        .unwrap();
    assert_eq!(first.observations, 1);
    assert_eq!(first.changed_observations, 1);
    assert_eq!(first.revision, before + 1);
    let first_page = fixture
        .service
        .library_page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(first_page.total, 1);
    assert_eq!(first_page.items[0].title, "First Game");
    assert_eq!(first_page.items[0].sources.len(), 1);
    let canonical_id = first_page.items[0].id.clone();

    let second = fixture
        .service
        .ingest_batch(batch(vec![observation]))
        .await
        .unwrap();
    assert_eq!(second.changed_observations, 0);
    assert_eq!(second.revision, first.revision);
    let second_page = fixture
        .service
        .library_page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(second_page.total, 1);
    assert_eq!(second_page.items[0].id, canonical_id);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM game_sources")
            .fetch_one(fixture.database.pool())
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT provenance_kind FROM field_provenance WHERE field_name = 'title'",
        )
        .fetch_one(fixture.database.pool())
        .await
        .unwrap(),
        "source"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn automated_title_updates_but_missing_title_does_not_erase_it() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Original"),
        )]))
        .await
        .unwrap();

    let update = fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Updated"),
        )]))
        .await
        .unwrap();
    assert_eq!(update.changed_observations, 1);
    let missing = fixture
        .service
        .ingest_batch(batch(vec![observation("source-a", "external-1", None)]))
        .await
        .unwrap();
    assert_eq!(missing.changed_observations, 0);

    let page = fixture
        .service
        .library_page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(page.items[0].title, "Updated");
}

#[tokio::test(flavor = "current_thread")]
async fn user_title_provenance_blocks_automated_overwrite() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Source title"),
        )]))
        .await
        .unwrap();
    fixture
        .database
        .pool()
        .execute("UPDATE games SET title = 'User title', title_sort = 'user title'")
        .await
        .unwrap();
    fixture
        .database
        .pool()
        .execute(
            "UPDATE field_provenance \
             SET provenance_kind = 'user', game_source_id = NULL, provider_id = NULL \
             WHERE field_name = 'title'",
        )
        .await
        .unwrap();
    let revision = fixture.service.revision().await.unwrap();

    let result = fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Replacement"),
        )]))
        .await
        .unwrap();
    // The source-reported title changes as matching evidence, not the user's value.
    assert_eq!(result.changed_observations, 1);
    assert_eq!(result.revision, revision + 1);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games")
            .fetch_one(fixture.database.pool())
            .await
            .unwrap(),
        "User title"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT provenance_kind FROM field_provenance WHERE field_name = 'title'",
        )
        .fetch_one(fixture.database.pool())
        .await
        .unwrap(),
        "user"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn title_value_and_provenance_update_roll_back_together() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Original"),
        )]))
        .await
        .unwrap();
    let revision = fixture.service.revision().await.unwrap();
    fixture
        .database
        .pool()
        .execute(
            "CREATE TRIGGER reject_title_provenance \
             BEFORE UPDATE ON field_provenance \
             WHEN NEW.field_name = 'title' \
             BEGIN SELECT RAISE(ABORT, 'test provenance failure'); END",
        )
        .await
        .unwrap();

    let error = fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Must roll back"),
        )]))
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        LibraryServiceError::Persistence(LibraryPersistenceError::Database(_))
    ));
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT title FROM games")
            .fetch_one(fixture.database.pool())
            .await
            .unwrap(),
        "Original"
    );
    assert_eq!(fixture.service.revision().await.unwrap(), revision);
}

#[tokio::test(flavor = "current_thread")]
async fn ownership_and_multiple_installations_are_independent_and_idempotent() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    let mut owned = observation("source-a", "external-1", Some("Installed Game"));
    owned.ownership = OwnershipState::Owned;
    fixture
        .service
        .ingest_batch(batch(vec![owned]))
        .await
        .unwrap();

    let mut first_location = observation("source-a", "external-1", None);
    first_location.installations = vec![installed("library-a", r"C:\Games\One")];
    let first = fixture
        .service
        .ingest_batch(batch(vec![first_location.clone()]))
        .await
        .unwrap();
    let repeated = fixture
        .service
        .ingest_batch(batch(vec![first_location]))
        .await
        .unwrap();
    assert_eq!(repeated.changed_observations, 0);
    assert_eq!(repeated.revision, first.revision);

    let mut second_location = observation("source-a", "external-1", None);
    second_location.installations = vec![installed("library-b", r"D:\Games\One")];
    fixture
        .service
        .ingest_batch(batch(vec![second_location]))
        .await
        .unwrap();
    let mut state_update = observation("source-a", "external-1", None);
    state_update.installations = vec![InstallationObservation {
        location_key: "library-a".into(),
        state: InstallationState::NotInstalled,
        install_path: None,
    }];
    fixture
        .service
        .ingest_batch(batch(vec![state_update.clone()]))
        .await
        .unwrap();
    assert_eq!(
        fixture
            .service
            .ingest_batch(batch(vec![state_update]))
            .await
            .unwrap()
            .changed_observations,
        0
    );
    let page = fixture
        .service
        .library_page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(page.items[0].sources[0].ownership, OwnershipState::Owned);
    assert_eq!(page.items[0].installations.len(), 2);
    assert_eq!(
        page.items[0].installations[0].state,
        InstallationState::NotInstalled
    );
    assert_eq!(
        page.items[0]
            .installations
            .iter()
            .map(|installation| installation.location_key.as_str())
            .collect::<Vec<_>>(),
        vec!["library-a", "library-b"]
    );
}

#[tokio::test(flavor = "current_thread")]
async fn failed_batch_rolls_back_all_prior_observations() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    let revision = fixture.service.revision().await.unwrap();
    let error = fixture
        .service
        .ingest_batch(batch(vec![
            observation("source-a", "external-1", Some("Would be inserted")),
            observation("unregistered", "external-2", Some("Fails batch")),
        ]))
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        LibraryServiceError::Persistence(LibraryPersistenceError::UnknownSourceInstance(_))
    ));
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(fixture.database.pool())
            .await
            .unwrap(),
        0
    );
    assert_eq!(fixture.service.revision().await.unwrap(), revision);
}

#[tokio::test(flavor = "current_thread")]
async fn paging_is_bounded_stable_and_reports_total_count() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    fixture
        .service
        .ingest_batch(batch(vec![
            observation("source-a", "1", Some("Delta")),
            observation("source-a", "2", Some("alpha")),
            observation("source-a", "3", Some("Charlie")),
            observation("source-a", "4", Some("bravo")),
        ]))
        .await
        .unwrap();

    let first = fixture
        .service
        .library_page(LibraryPageRequest::new(0, 2).unwrap())
        .await
        .unwrap();
    let second = fixture
        .service
        .library_page(LibraryPageRequest::new(2, 2).unwrap())
        .await
        .unwrap();
    assert_eq!(first.total, 4);
    assert_eq!(second.total, 4);
    assert_eq!(
        first
            .items
            .iter()
            .chain(&second.items)
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>(),
        vec!["alpha", "bravo", "Charlie", "Delta"]
    );
    assert_eq!(first.revision, second.revision);
    assert_eq!(
        LibraryPageRequest::new(0, 0).unwrap_err(),
        PageRequestError::InvalidLimit {
            requested: 0,
            maximum: 200
        }
    );
    assert!(LibraryPageRequest::new(0, 201).is_err());
}

#[tokio::test(flavor = "current_thread")]
async fn library_data_persists_after_database_reopen() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    fixture
        .service
        .ingest_batch(batch(vec![observation(
            "source-a",
            "external-1",
            Some("Persistent Game"),
        )]))
        .await
        .unwrap();
    let revision = fixture.service.revision().await.unwrap();
    let paths = fixture.paths.clone();
    fixture.database.pool().close().await;

    let reopened = Database::initialize(&paths).await.unwrap();
    let service = LibraryService::new(&reopened);
    let page = service
        .library_page(LibraryPageRequest::new(0, 10).unwrap())
        .await
        .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].title, "Persistent Game");
    assert_eq!(page.revision, revision);
}

#[tokio::test(flavor = "current_thread")]
async fn source_registration_is_idempotent_and_rejects_type_changes() {
    let fixture = Fixture::new().await;
    let source = FakeSource::new("source-a");
    assert!(fixture.service.register_source(&source).await.unwrap());
    let revision = fixture.service.revision().await.unwrap();
    assert!(!fixture.service.register_source(&source).await.unwrap());
    assert_eq!(fixture.service.revision().await.unwrap(), revision);

    let conflicting = FakeSource {
        instance_id: SourceInstanceId::new("source-a"),
        descriptor: SourceDescriptor {
            source_type_id: SourceTypeId::new("different"),
            display_name: "Different".into(),
            capabilities: SourceCapabilities {
                library_scan: true,
                launch_target: false,
            },
            required_configuration: Vec::new(),
        },
    };
    assert!(matches!(
        fixture
            .service
            .register_source(&conflicting)
            .await
            .unwrap_err(),
        LibraryServiceError::Persistence(LibraryPersistenceError::SourceTypeMismatch { .. })
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn the_stores_play_time_and_last_play_count_beside_sessions_and_the_higher_wins() {
    let fixture = Fixture::new().await;
    fixture.register(&FakeSource::new("source-a")).await;
    let mut played = observation("source-a", "1", Some("Played In Steam"));
    played.reported_playtime_ms = Some(3 * 3_600_000);
    played.reported_last_played_at = Some(1_700_000_000_000);
    let never = observation("source-a", "2", Some("Never Played"));
    fixture
        .service
        .ingest_batch(batch(vec![played.clone(), never]))
        .await
        .unwrap();
    let page = |fixture: &Fixture| {
        let service = fixture.service.clone();
        async move {
            service
                .library_page(LibraryPageRequest::new(0, 10).unwrap())
                .await
                .unwrap()
        }
    };
    let items = page(&fixture).await.items;
    let by = |title: &str| items.iter().find(|i| i.title == title).unwrap().clone();
    // The store's figure shows when there are no sessions; "not played" only when both are zero.
    assert_eq!(by("Played In Steam").played_ms, 3 * 3_600_000);
    assert_eq!(
        by("Played In Steam").last_played_at,
        Some(1_700_000_000_000)
    );
    assert_eq!(by("Never Played").played_ms, 0);
    assert_eq!(by("Never Played").last_played_at, None);
    // A scan that gives no figures does not erase the ones kept.
    let mut silent = observation("source-a", "1", Some("Played In Steam"));
    silent.reported_playtime_ms = None;
    fixture
        .service
        .ingest_batch(batch(vec![silent]))
        .await
        .unwrap();
    assert_eq!(
        by_title(&page(&fixture).await.items, "Played In Steam").played_ms,
        3 * 3_600_000
    );
    // SHADOW HUB's own session of one hour, later than the store's last play: the last play moves to
    // it, but the time stays the store's higher figure (never added together).
    let game_id = by("Played In Steam").id;
    sqlx::query("INSERT INTO play_sessions(id,game_id,started_at,ended_at,created_at) VALUES('s1',?,1800000000000,1800003600000,1800003600000)")
        .bind(game_id.as_str())
        .execute(fixture.database.pool())
        .await
        .unwrap();
    let items = page(&fixture).await.items;
    assert_eq!(by_title(&items, "Played In Steam").played_ms, 3 * 3_600_000);
    assert_eq!(
        by_title(&items, "Played In Steam").last_played_at,
        Some(1_800_000_000_000)
    );
    // When the sessions are the higher figure they win.
    sqlx::query("INSERT INTO play_sessions(id,game_id,started_at,ended_at,created_at) VALUES('s2',?,1810000000000,1810018000000,1810018000000)")
        .bind(game_id.as_str())
        .execute(fixture.database.pool())
        .await
        .unwrap();
    let items = page(&fixture).await.items;
    assert_eq!(
        by_title(&items, "Played In Steam").played_ms,
        3_600_000 + 18_000_000
    );
    // A new, higher store figure replaces the old one.
    let mut more = played;
    more.reported_playtime_ms = Some(50 * 3_600_000);
    fixture
        .service
        .ingest_batch(batch(vec![more]))
        .await
        .unwrap();
    let items = page(&fixture).await.items;
    assert_eq!(
        by_title(&items, "Played In Steam").played_ms,
        50 * 3_600_000
    );
}

#[tokio::test(flavor = "current_thread")]
async fn steams_figures_reach_steam_games_already_in_the_library_without_a_refresh() {
    use shadow_hub_lib::{application::steam_play::SteamPlayRefresh, sources::steam::LocalPlay};
    use std::{collections::HashMap, sync::Arc};

    let fixture = Fixture::new().await;
    fixture
        .register(&FakeSource::of_type("steam-default", "steam"))
        .await;
    fixture.register(&FakeSource::new("other")).await;
    fixture
        .service
        .ingest_batch(batch(vec![
            observation("steam-default", "1245620", Some("Steam Game")),
            observation("steam-default", "480", Some("Last Play Only")),
            observation("steam-default", "999", Some("Not In Steams Files")),
            // The same number in a store that is not Steam is not Steam's.
            observation("other", "1245620", Some("Other Store Game")),
        ]))
        .await
        .unwrap();
    let figures = |minutes: u64| -> HashMap<u32, LocalPlay> {
        HashMap::from([
            (
                1_245_620,
                LocalPlay {
                    minutes,
                    last_played: Some(1_780_000_000),
                },
            ),
            (
                480,
                LocalPlay {
                    minutes: 0,
                    last_played: Some(1_600_000_000),
                },
            ),
            // Steam knows an app this library does not hold: nothing is added.
            (
                7,
                LocalPlay {
                    minutes: 5,
                    last_played: None,
                },
            ),
        ])
    };
    let refresh_with = |minutes: u64| {
        SteamPlayRefresh::with_reader(
            fixture.database.pool().clone(),
            Arc::new(move || figures(minutes)),
            Arc::new(|| 1_790_000_000_000),
        )
    };
    let page = || async {
        fixture
            .service
            .library_page(LibraryPageRequest::new(0, 20).unwrap())
            .await
            .unwrap()
    };
    let before = page().await;

    assert_eq!(refresh_with(3600).refresh().await.unwrap(), 2);
    let after = page().await;
    assert_eq!(after.items.len(), 4);
    assert!(after.revision > before.revision);
    assert_eq!(
        by_title(&after.items, "Steam Game").played_ms,
        3600 * 60_000
    );
    assert_eq!(
        by_title(&after.items, "Steam Game").last_played_at,
        Some(1_780_000_000_000)
    );
    assert_eq!(by_title(&after.items, "Last Play Only").played_ms, 0);
    assert_eq!(
        by_title(&after.items, "Last Play Only").last_played_at,
        Some(1_600_000_000_000)
    );
    assert_eq!(by_title(&after.items, "Not In Steams Files").played_ms, 0);
    assert_eq!(by_title(&after.items, "Other Store Game").played_ms, 0);

    // The same figures again change nothing, and the library revision stays where it was.
    assert_eq!(refresh_with(3600).refresh().await.unwrap(), 0);
    assert_eq!(page().await.revision, after.revision);
    // Played more in Steam since: the figure moves.
    assert_eq!(refresh_with(4000).refresh().await.unwrap(), 1);
    assert_eq!(
        by_title(&page().await.items, "Steam Game").played_ms,
        4000 * 60_000
    );
    // Steam's files unreadable (no figures): what is kept stays.
    let none = SteamPlayRefresh::with_reader(
        fixture.database.pool().clone(),
        Arc::new(HashMap::new),
        Arc::new(|| 1_790_000_000_000),
    );
    assert_eq!(none.refresh().await.unwrap(), 0);
    assert_eq!(
        by_title(&page().await.items, "Steam Game").played_ms,
        4000 * 60_000
    );
}

fn by_title<'a>(
    items: &'a [shadow_hub_lib::persistence::LibraryItem],
    title: &str,
) -> &'a shadow_hub_lib::persistence::LibraryItem {
    items.iter().find(|i| i.title == title).unwrap()
}
