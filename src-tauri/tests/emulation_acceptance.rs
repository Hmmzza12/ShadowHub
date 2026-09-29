use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        launch_service::LaunchService, LibraryService, ScanCoordinator, ScanCoordinatorConfig,
    },
    domain::{ScanBatch, ScanContext, ScanSinkError},
    infrastructure::{
        launch::{NativeLauncher, NativeProcesses},
        storage::StoragePaths,
    },
    persistence::{playtime::PlaytimeStore, Database, LibraryStore},
    plugins::{LibrarySource, LibrarySourceRegistry, ScanSink},
    sources::emulation::{EmulationService, EmulationSource, EmulatorProfileInput, RomSourceInput},
};
use std::{path::PathBuf, sync::Arc, time::Duration};

fn paths(root: &std::path::Path) -> StoragePaths {
    StoragePaths {
        root: root.into(),
        database: root.join("library.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    }
}

#[derive(Default)]
struct Capture(Vec<ScanBatch>);

#[async_trait]
impl ScanSink for Capture {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        self.0.push(batch);
        Ok(())
    }
}

#[tokio::test]
#[ignore = "launches only the repository-built harmless probe with a synthetic ROM path; build --example shadow_hub_probe first"]
async fn isolated_scan_launch_track_and_reopen() {
    let built_helper = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target/debug/examples/shadow_hub_probe.exe");
    assert!(
        built_helper.is_file(),
        "Build the harmless probe example first"
    );

    let temporary = tempfile::tempdir().unwrap();
    let storage = temporary.path().join("portable data");
    std::fs::create_dir_all(storage.join("backups")).unwrap();
    let database = Database::initialize(&paths(&storage)).await.unwrap();
    let source = Arc::new(
        EmulationSource::load(database.pool().clone())
            .await
            .unwrap(),
    );
    let settings = EmulationService::new(database.pool().clone(), source.clone());

    let emulator_directory = temporary.path().join("Synthetic Emulator Ω");
    std::fs::create_dir(&emulator_directory).unwrap();
    let emulator = emulator_directory.join("synthetic emulator.exe");
    std::fs::copy(&built_helper, &emulator).unwrap();
    let profile = settings
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Synthetic helper".into(),
            preset_kind: None,
            platform: "synthetic-console".into(),
            executable_path: emulator.to_string_lossy().into_owned(),
            argument_template: "--rom \"{rom}\" --title \"{game_title}\"".into(),
            working_directory: Some(emulator_directory.to_string_lossy().into_owned()),
            supported_extensions: vec!["rom".into()],
        })
        .await
        .unwrap();
    let rom_directory = temporary.path().join("Lawful synthetic ROMs Ω");
    std::fs::create_dir(&rom_directory).unwrap();
    std::fs::write(rom_directory.join("Synthetic Game (USA).rom"), b"fixture").unwrap();
    settings
        .save_rom_source(RomSourceInput {
            id: None,
            label: "Synthetic console".into(),
            directory_path: rom_directory.to_string_lossy().into_owned(),
            platform: "synthetic-console".into(),
            emulator_profile_id: profile.id,
            supported_extensions: vec!["rom".into()],
            recursive: true,
            enabled: true,
        })
        .await
        .unwrap();

    let mut capture = Capture::default();
    let scan = source
        .scan(&ScanContext::default(), &mut capture)
        .await
        .unwrap();
    assert_eq!(scan.observations, 1);
    let library = LibraryStore::new(database.pool().clone());
    library
        .register_source(
            source.instance_id(),
            source.source_type_id(),
            source.display_name(),
        )
        .await
        .unwrap();
    for batch in capture.0 {
        library.ingest_batch(batch).await.unwrap();
    }
    let game: String = sqlx::query_scalar(
        "SELECT game_id FROM game_sources WHERE source_instance_id='emulation-local'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();

    let registered: Arc<dyn LibrarySource> = source;
    let registry = Arc::new(LibrarySourceRegistry::new([registered]).unwrap());
    let scans = ScanCoordinator::initialize(
        &database,
        registry.clone(),
        LibraryService::new(&database),
        ScanCoordinatorConfig::default(),
    )
    .await
    .unwrap();
    let launches = LaunchService::new(
        database.pool().clone(),
        registry,
        Arc::new(NativeLauncher),
        Arc::new(NativeProcesses),
        scans,
    )
    .await
    .unwrap();
    launches.launch(&game, None).await.unwrap();
    let mut observed_running = false;
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_secs(2)).await;
        launches.poll().await.unwrap();
        let state = launches.statuses().await[0].state.clone();
        observed_running |= state == "running";
        if state == "completed" {
            break;
        }
    }
    assert!(observed_running, "The exact launched PID was not observed");
    assert_eq!(launches.statuses().await[0].state, "completed");
    let before = PlaytimeStore(database.pool().clone())
        .view(&game)
        .await
        .unwrap();
    assert_eq!(before.sessions.len(), 1);
    assert!(before.local_ms >= 2_000);
    launches.shutdown().await.unwrap();
    database.pool().close().await;

    let reopened = Database::initialize(&paths(&storage)).await.unwrap();
    let after = PlaytimeStore(reopened.pool().clone())
        .view(&game)
        .await
        .unwrap();
    assert_eq!(after.local_ms, before.local_ms);
    assert_eq!(after.sessions.len(), 1);
    println!(
        "phase6_synthetic_acceptance sessions={} local_ms={}",
        after.sessions.len(),
        after.local_ms
    );
}
