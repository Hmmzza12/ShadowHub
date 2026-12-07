//! Explicitly selected acceptance fixture; never starts an actual game.
use shadow_hub_lib::{
    domain::*,
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryStore},
};
use std::path::PathBuf;

#[tokio::test]
#[ignore = "creates an isolated portable helper-only library for native UI acceptance"]
async fn prepare_portable_helper_library() {
    let crate_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = crate_root
        .join("target")
        .join(format!("phase-three-smoke-{}", uuid::Uuid::new_v4()));
    let data = root.join("data");
    let games = root.join("Synthetic games");
    let install = games.join("Harmless probe Ω");
    std::fs::create_dir_all(&install).unwrap();
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(
        crate_root.join("target/debug/examples/shadow_hub_probe.exe"),
        install.join("Harmless probe.exe"),
    )
    .unwrap();
    let paths = StoragePaths {
        root: data.clone(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    let library = LibraryStore::new(db.pool().clone());
    library
        .register_source(&"folder-local".into(), &"folder".into(), "Game folders")
        .await
        .unwrap();
    sqlx::query("INSERT INTO source_scan_paths VALUES('folder-local',?)")
        .bind(games.to_str().unwrap())
        .execute(db.pool())
        .await
        .unwrap();
    library
        .ingest_batch(
            ScanContext::default()
                .batch(vec![ScanObservation {
                    game: SourceGameRef {
                        source_instance_id: "folder-local".into(),
                        source_game_id: install.to_str().unwrap().into(),
                    },
                    title: Some("Harmless probe Ω".into()),
                    identifiers: vec![],
                    reported_playtime_ms: None,
                    reported_last_played_at: None,
                    ownership: OwnershipState::Owned,
                    installations: vec![InstallationObservation {
                        location_key: "fixture".into(),
                        state: InstallationState::Installed,
                        install_path: Some(install),
                    }],
                }])
                .unwrap(),
        )
        .await
        .unwrap();
    db.pool().close().await;
    std::fs::write(
        root.join("portable.txt"),
        "Isolated Phase 3 helper-only acceptance",
    )
    .unwrap();
    println!("PORTABLE_SMOKE_ROOT={}", root.display());
}
