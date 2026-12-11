//! D104: the launch animation and whether the intro was seen are kept, checked, and start sensibly.
use shadow_hub_lib::{
    application::launch_prefs::LaunchPrefsService, infrastructure::storage::StoragePaths,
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
    (temporary, database)
}

#[tokio::test]
async fn a_new_install_has_not_seen_the_intro_and_plays_hex_fold_with_sound() {
    let (_keep, database) = database().await;
    let prefs = LaunchPrefsService::new(database.pool().clone())
        .get()
        .await
        .unwrap();
    assert_eq!(prefs.style, "hexfold");
    assert!(prefs.sound);
    assert!(!prefs.intro_seen);
}

#[tokio::test]
async fn the_choice_is_saved_checked_and_the_intro_is_marked_seen_once() {
    let (_keep, database) = database().await;
    let service = LaunchPrefsService::new(database.pool().clone());
    service.save("warp", false).await.unwrap();
    service.mark_intro_seen().await.unwrap();
    let prefs = service.get().await.unwrap();
    assert_eq!(prefs.style, "warp");
    assert!(!prefs.sound && prefs.intro_seen);
    assert!(service.save("sparkle", true).await.is_err());
    assert_eq!(service.get().await.unwrap().style, "warp");
}
