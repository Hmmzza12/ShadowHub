//! D97: how one game is started is saved per game, checked when it is saved, and read back as saved.
use shadow_hub_lib::{
    application::launch_settings::{LaunchSettings, LaunchSettingsService},
    infrastructure::storage::StoragePaths,
    persistence::Database,
};
use tempfile::TempDir;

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
    sqlx::query("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES ('g','Game','game',1,1)")
        .execute(database.pool())
        .await
        .unwrap();
    (temporary, database)
}

#[tokio::test]
async fn nothing_changed_means_the_defaults() {
    let (_keep, database) = database().await;
    let service = LaunchSettingsService::new(database.pool().clone());
    assert_eq!(service.get("g").await.unwrap(), LaunchSettings::default());
}

#[tokio::test]
async fn a_change_is_saved_and_read_back_and_a_later_one_replaces_it() {
    let (keep, database) = database().await;
    let service = LaunchSettingsService::new(database.pool().clone());
    let folder = keep.path().to_string_lossy().into_owned();
    let settings = LaunchSettings {
        launch_options: "  -dx12 -skipintro ".into(),
        start_in: Some(folder.clone()),
        run_as_admin: true,
        close_to_tray: true,
    };
    service.save("g", &settings, 10).await.unwrap();
    let saved = service.get("g").await.unwrap();
    assert_eq!(saved.launch_options, "-dx12 -skipintro");
    assert_eq!(saved.start_in.as_deref(), Some(folder.as_str()));
    assert!(saved.run_as_admin && saved.close_to_tray);

    service
        .save(
            "g",
            &LaunchSettings {
                run_as_admin: false,
                ..saved
            },
            20,
        )
        .await
        .unwrap();
    let again = service.get("g").await.unwrap();
    assert!(!again.run_as_admin && again.close_to_tray);
    assert_eq!(again.launch_options, "-dx12 -skipintro");
}

#[tokio::test]
async fn a_folder_that_is_not_there_or_a_game_that_is_not_known_is_refused() {
    let (keep, database) = database().await;
    let service = LaunchSettingsService::new(database.pool().clone());
    let missing = LaunchSettings {
        start_in: Some(keep.path().join("nowhere").to_string_lossy().into_owned()),
        ..LaunchSettings::default()
    };
    assert!(service.save("g", &missing, 1).await.is_err());
    assert!(service
        .save("unknown", &LaunchSettings::default(), 1)
        .await
        .is_err());
    let many = LaunchSettings {
        launch_options: "x ".repeat(80),
        ..LaunchSettings::default()
    };
    assert!(service.save("g", &many, 1).await.is_err());
    assert_eq!(service.get("g").await.unwrap(), LaunchSettings::default());
}
