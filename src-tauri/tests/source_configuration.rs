use shadow_hub_lib::{
    application::SourcePathSettings,
    domain::Availability,
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryStore},
    plugins::{LibrarySource, LibrarySourceRegistry},
    sources::folder::FolderSource,
};
use std::sync::Arc;
#[tokio::test]
async fn configured_scan_roots_are_sqlite_owned_validated_and_reloadable() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let paths = StoragePaths {
        root: root.into(),
        database: root.join("library.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    let source: Arc<dyn LibrarySource> = Arc::new(FolderSource::with_database(db.pool().clone()));
    LibraryStore::new(db.pool().clone())
        .register_source(
            source.instance_id(),
            source.source_type_id(),
            source.display_name(),
        )
        .await
        .unwrap();
    let registry = Arc::new(LibrarySourceRegistry::new([source.clone()]).unwrap());
    let settings = SourcePathSettings::new(db.pool().clone(), registry.clone());
    assert!(matches!(
        source.availability().await.unwrap(),
        Availability::RequiresConfiguration { .. }
    ));
    let path = root.join("Games Ω").to_str().unwrap().to_owned();
    settings
        .save("folder-local", vec![path.clone(), path.clone()])
        .await
        .unwrap();
    assert_eq!(
        settings.paths("folder-local").await.unwrap(),
        vec![path.clone()]
    );
    assert_eq!(
        source.availability().await.unwrap(),
        Availability::Available
    );
    assert!(settings
        .save("folder-local", vec!["relative".into()])
        .await
        .is_err());
    assert!(settings.save("unknown", vec![]).await.is_err());
    db.pool().close().await;
    let reopened = Database::initialize(&paths).await.unwrap();
    assert_eq!(
        SourcePathSettings::new(reopened.pool().clone(), registry)
            .paths("folder-local")
            .await
            .unwrap(),
        vec![path]
    );
}
