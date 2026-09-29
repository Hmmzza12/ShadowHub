use async_trait::async_trait;
use shadow_hub_lib::{
    domain::{LaunchTarget, ScanBatch, ScanContext, ScanSinkError, SourceGameRef},
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryStore},
    plugins::{LibrarySource, ScanSink},
    sources::emulation::{EmulationService, EmulationSource, EmulatorProfileInput, RomSourceInput},
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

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
async fn profiles_sources_multidisc_scan_and_launch_target_are_integrated() {
    let temporary = tempfile::tempdir().unwrap();
    let storage = temporary.path().join("data");
    std::fs::create_dir_all(storage.join("backups")).unwrap();
    let database = Database::initialize(&paths(&storage)).await.unwrap();
    let source = Arc::new(
        EmulationSource::load(database.pool().clone())
            .await
            .unwrap(),
    );
    let service = EmulationService::new(database.pool().clone(), source.clone());

    let emulator_directory = temporary.path().join("Emulator Ω");
    std::fs::create_dir(&emulator_directory).unwrap();
    let executable = emulator_directory.join("harmless emulator.exe");
    std::fs::write(&executable, b"synthetic fixture; never executed").unwrap();
    let profile = service
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Synthetic emulator".into(),
            preset_kind: None,
            platform: "fixture-console".into(),
            executable_path: executable.to_string_lossy().into_owned(),
            argument_template: "--content \"{rom}\" --title \"{game_title}\"".into(),
            working_directory: Some(emulator_directory.to_string_lossy().into_owned()),
            supported_extensions: vec!["iso".into(), "zip".into()],
        })
        .await
        .unwrap();
    assert_eq!(profile.status, "available");

    let roms = temporary.path().join("ROM Library Ω");
    std::fs::create_dir(&roms).unwrap();
    std::fs::write(roms.join("A Game (USA) (Disc 1).iso"), b"disc one").unwrap();
    std::fs::write(roms.join("A Game (USA) (Disc 2).iso"), b"disc two").unwrap();
    std::fs::write(
        roms.join("A Game.m3u"),
        "A Game (USA) (Disc 1).iso\nA Game (USA) (Disc 2).iso\n",
    )
    .unwrap();
    let configured = service
        .save_rom_source(RomSourceInput {
            id: None,
            label: "Fixture console".into(),
            directory_path: roms.to_string_lossy().into_owned(),
            platform: "fixture-console".into(),
            emulator_profile_id: profile.id.clone(),
            supported_extensions: vec!["iso".into()],
            recursive: true,
            enabled: true,
        })
        .await
        .unwrap();
    assert_eq!(configured.status, "available");

    let mut capture = Capture::default();
    let summary = source
        .scan(&ScanContext::default(), &mut capture)
        .await
        .unwrap();
    assert_eq!(summary.observations, 1);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM rom_files")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        3
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM rom_groups")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        1
    );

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
    let (association, group): (String, String) = sqlx::query_as(
        "SELECT id,external_id FROM game_sources WHERE source_instance_id='emulation-local'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    let details = service.game_details(&association).await.unwrap();
    assert_eq!(details.files.len(), 3);
    assert!(details.files[0].is_playlist);
    assert_eq!(details.platform, "fixture-console");

    let target = source
        .launch_target(&SourceGameRef {
            source_instance_id: source.instance_id().clone(),
            source_game_id: group,
        })
        .unwrap();
    let LaunchTarget::Executable {
        program,
        arguments,
        working_directory,
    } = target
    else {
        panic!("expected an executable emulator target")
    };
    assert_eq!(program, executable.canonicalize().unwrap());
    assert_eq!(
        working_directory.as_deref(),
        Some(emulator_directory.as_path())
    );
    assert!(arguments
        .iter()
        .any(|argument| argument.to_string_lossy().ends_with("A Game.m3u")));

    assert!(service.delete_profile(&profile.id).await.is_err());
}

#[tokio::test]
async fn missing_scope_is_partial_and_cancellation_stops_discovery() {
    let temporary = tempfile::tempdir().unwrap();
    let storage = temporary.path().join("data");
    std::fs::create_dir_all(storage.join("backups")).unwrap();
    let database = Database::initialize(&paths(&storage)).await.unwrap();
    let source = Arc::new(
        EmulationSource::load(database.pool().clone())
            .await
            .unwrap(),
    );
    let service = EmulationService::new(database.pool().clone(), source.clone());
    let executable = temporary.path().join("emulator.exe");
    std::fs::write(&executable, b"fixture").unwrap();
    let profile = service
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Fixture".into(),
            preset_kind: None,
            platform: "fixture".into(),
            executable_path: executable.to_string_lossy().into_owned(),
            argument_template: "\"{rom}\"".into(),
            working_directory: None,
            supported_extensions: vec!["rom".into()],
        })
        .await
        .unwrap();
    service
        .save_rom_source(RomSourceInput {
            id: None,
            label: "Missing".into(),
            directory_path: temporary
                .path()
                .join("missing")
                .to_string_lossy()
                .into_owned(),
            platform: "fixture".into(),
            emulator_profile_id: profile.id,
            supported_extensions: vec!["rom".into()],
            recursive: true,
            enabled: true,
        })
        .await
        .unwrap();
    let mut capture = Capture::default();
    let summary = source
        .scan(&ScanContext::default(), &mut capture)
        .await
        .unwrap();
    assert!(matches!(
        summary.completion,
        shadow_hub_lib::domain::ScanCompletion::Partial { .. }
    ));

    let cancelled = Arc::new(AtomicBool::new(true));
    assert!(cancelled.load(Ordering::Acquire));
    let context = ScanContext::cancellable(std::num::NonZeroUsize::new(10).unwrap(), cancelled);
    assert!(source.scan(&context, &mut capture).await.is_err());
}

#[tokio::test]
async fn archives_are_opaque_and_multiple_platform_sources_remain_separate() {
    let temporary = tempfile::tempdir().unwrap();
    let storage = temporary.path().join("data");
    std::fs::create_dir_all(storage.join("backups")).unwrap();
    let database = Database::initialize(&paths(&storage)).await.unwrap();
    let source = Arc::new(
        EmulationSource::load(database.pool().clone())
            .await
            .unwrap(),
    );
    let service = EmulationService::new(database.pool().clone(), source.clone());
    let executable = temporary.path().join("emulator.exe");
    std::fs::write(&executable, b"fixture; never executed").unwrap();

    for (platform, extension, bytes) in [
        ("portable-a", "zip", b"opaque archive bytes".as_slice()),
        ("portable-b", "rom", b"plain fixture bytes".as_slice()),
    ] {
        let profile = service
            .save_profile(EmulatorProfileInput {
                id: None,
                name: format!("{platform} emulator"),
                preset_kind: None,
                platform: platform.into(),
                executable_path: executable.to_string_lossy().into_owned(),
                argument_template: "\"{rom}\"".into(),
                working_directory: None,
                supported_extensions: vec![extension.into()],
            })
            .await
            .unwrap();
        let directory = temporary.path().join(format!("ROMs {platform}"));
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(directory.join(format!("Same Title.{extension}")), bytes).unwrap();
        service
            .save_rom_source(RomSourceInput {
                id: None,
                label: platform.into(),
                directory_path: directory.to_string_lossy().into_owned(),
                platform: platform.into(),
                emulator_profile_id: profile.id,
                supported_extensions: vec![extension.into()],
                recursive: true,
                enabled: true,
            })
            .await
            .unwrap();
    }

    let archive = temporary
        .path()
        .join("ROMs portable-a")
        .join("Same Title.zip");
    let before = std::fs::read(&archive).unwrap();
    let mut capture = Capture::default();
    let summary = source
        .scan(&ScanContext::default(), &mut capture)
        .await
        .unwrap();
    assert_eq!(summary.observations, 2);
    assert_eq!(std::fs::read(&archive).unwrap(), before);
    let platforms: Vec<String> = sqlx::query_scalar(
        "SELECT rs.platform FROM rom_groups g JOIN rom_sources rs ON rs.id=g.rom_source_id ORDER BY rs.platform",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(platforms, ["portable-a", "portable-b"]);
}

#[tokio::test]
async fn five_thousand_file_scan_is_bounded_and_batched() {
    let temporary = tempfile::tempdir().unwrap();
    let storage = temporary.path().join("data");
    std::fs::create_dir_all(storage.join("backups")).unwrap();
    let database = Database::initialize(&paths(&storage)).await.unwrap();
    let source = Arc::new(
        EmulationSource::load(database.pool().clone())
            .await
            .unwrap(),
    );
    let service = EmulationService::new(database.pool().clone(), source.clone());
    let executable = temporary.path().join("emulator.exe");
    std::fs::write(&executable, b"fixture; never executed").unwrap();
    let profile = service
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Scale fixture".into(),
            preset_kind: None,
            platform: "scale-console".into(),
            executable_path: executable.to_string_lossy().into_owned(),
            argument_template: "\"{rom}\"".into(),
            working_directory: None,
            supported_extensions: vec!["rom".into()],
        })
        .await
        .unwrap();
    let roms = temporary.path().join("5000 ROMs");
    std::fs::create_dir(&roms).unwrap();
    for number in 0..5_000 {
        std::fs::write(roms.join(format!("Game {number:04}.rom")), []).unwrap();
    }
    service
        .save_rom_source(RomSourceInput {
            id: None,
            label: "Scale fixture".into(),
            directory_path: roms.to_string_lossy().into_owned(),
            platform: "scale-console".into(),
            emulator_profile_id: profile.id,
            supported_extensions: vec!["rom".into()],
            recursive: true,
            enabled: true,
        })
        .await
        .unwrap();
    let context = ScanContext::cancellable(
        std::num::NonZeroUsize::new(100).unwrap(),
        Arc::new(AtomicBool::new(false)),
    );
    let started = std::time::Instant::now();
    let mut capture = Capture::default();
    let summary = source.scan(&context, &mut capture).await.unwrap();
    assert_eq!(summary.observations, 5_000);
    assert_eq!(summary.batches, 50);
    assert_eq!(capture.0.len(), 50);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM rom_files")
            .fetch_one(database.pool())
            .await
            .unwrap(),
        5_000
    );
    println!("phase6_5000_scan_ms={}", started.elapsed().as_millis());
}

#[tokio::test]
async fn profile_crud_validates_templates_and_reports_missing_executables() {
    let temporary = tempfile::tempdir().unwrap();
    let storage = temporary.path().join("data");
    std::fs::create_dir_all(storage.join("backups")).unwrap();
    let database = Database::initialize(&paths(&storage)).await.unwrap();
    let source = Arc::new(
        EmulationSource::load(database.pool().clone())
            .await
            .unwrap(),
    );
    let service = EmulationService::new(database.pool().clone(), source);
    let executable = temporary.path().join("emulator.exe");
    std::fs::write(&executable, b"fixture; never executed").unwrap();
    let created = service
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Original".into(),
            preset_kind: None,
            platform: "fixture".into(),
            executable_path: executable.to_string_lossy().into_owned(),
            argument_template: "--load \"{rom}\"".into(),
            working_directory: None,
            supported_extensions: vec!["rom".into()],
        })
        .await
        .unwrap();
    let updated = service
        .save_profile(EmulatorProfileInput {
            id: Some(created.id.clone()),
            name: "Updated".into(),
            preset_kind: None,
            platform: "fixture".into(),
            executable_path: executable.to_string_lossy().into_owned(),
            argument_template: "--load \"{rom}\" --title \"{game_title}\"".into(),
            working_directory: None,
            supported_extensions: vec!["rom".into()],
        })
        .await
        .unwrap();
    assert_eq!(updated.name, "Updated");
    assert_eq!(service.profiles().await.unwrap().len(), 1);
    for invalid in ["--load", "\"{rom}\" \"{rom}\"", "\"{unknown}\""] {
        assert!(service
            .save_profile(EmulatorProfileInput {
                id: None,
                name: "Invalid".into(),
                preset_kind: None,
                platform: "fixture".into(),
                executable_path: executable.to_string_lossy().into_owned(),
                argument_template: invalid.into(),
                working_directory: None,
                supported_extensions: vec!["rom".into()],
            })
            .await
            .is_err());
    }
    service.delete_profile(&created.id).await.unwrap();
    assert!(service.profiles().await.unwrap().is_empty());

    let missing = service
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Missing".into(),
            preset_kind: None,
            platform: "fixture".into(),
            executable_path: temporary
                .path()
                .join("missing.exe")
                .to_string_lossy()
                .into_owned(),
            argument_template: "\"{rom}\"".into(),
            working_directory: None,
            supported_extensions: vec!["rom".into()],
        })
        .await
        .unwrap();
    assert_eq!(missing.status, "unavailable");
}
