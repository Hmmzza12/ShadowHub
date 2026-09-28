use shadow_hub_lib::{
    application::LibrarySnapshotService,
    infrastructure::storage::StoragePaths,
    persistence::{Database, SnapshotStore},
};
use sqlx::sqlite::SqliteConnectOptions;

#[tokio::test]
async fn migration_006_preserves_prior_schema_and_constrains_preferences() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .in_memory(true)
                .foreign_keys(true),
        )
        .await
        .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY, success BOOLEAN NOT NULL);",
    )
    .execute(&pool)
    .await
    .unwrap();
    for sql in [
        include_str!("../migrations/0001_foundation.sql"),
        include_str!("../migrations/0002_scan_run_lifecycle.sql"),
        include_str!("../migrations/0003_source_identity_and_dedup.sql"),
        include_str!("../migrations/0004_playtime_tracking.sql"),
        include_str!("../migrations/0005_metadata_collection.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql("INSERT INTO games VALUES('g','Existing','existing',1,1)")
        .execute(&pool)
        .await
        .unwrap();
    let before = sqlx::query_as::<_, (String, String)>(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    sqlx::raw_sql(include_str!("../migrations/0006_presentation_settings.sql"))
        .execute(&pool)
        .await
        .unwrap();

    for (name, sql) in before {
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT sql FROM sqlite_schema WHERE name=?")
                .bind(name)
                .fetch_one(&pool)
                .await
                .unwrap(),
            sql
        );
    }
    assert_eq!(
        sqlx::query_as::<_, (String, String, i64, bool)>(
            "SELECT theme_id,library_layout,tile_size,reduce_motion \
             FROM presentation_settings WHERE singleton=1",
        )
        .fetch_one(&pool)
        .await
        .unwrap(),
        ("shadow-dark".into(), "cover_grid".into(), 180, false)
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(&pool)
            .await
            .unwrap(),
        1
    );
    for sql in [
        "UPDATE presentation_settings SET library_layout='tiles'",
        "UPDATE presentation_settings SET tile_size=119",
        "UPDATE presentation_settings SET tile_size=281",
        "UPDATE presentation_settings SET reduce_motion=2",
        "INSERT INTO presentation_settings VALUES(2,'other','cover_grid',180,0,1)",
    ] {
        assert!(sqlx::query(sql).execute(&pool).await.is_err(), "{sql}");
    }
}

#[tokio::test]
async fn snapshot_round_trip_preserves_presentation_and_legacy_defaults() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path();
    let paths = StoragePaths {
        root: root.into(),
        database: root.join("library.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    sqlx::query("UPDATE presentation_settings SET theme_id=?,library_layout=?,tile_size=?,reduce_motion=1,updated_at=7 WHERE singleton=1")
        .bind("custom-fixture")
        .bind("compact_list")
        .bind(136_i64)
        .execute(database.pool())
        .await
        .unwrap();
    let service = LibrarySnapshotService::new(&database);
    let json = service.export_json().await.unwrap();
    let snapshot: shadow_hub_lib::persistence::LibrarySnapshot =
        serde_json::from_str(&json).unwrap();
    assert_eq!(snapshot.presentation.theme_id, "custom-fixture");

    let target_root = tempfile::tempdir().unwrap();
    let target_paths = StoragePaths {
        root: target_root.path().into(),
        database: target_root.path().join("library.db"),
        logs: target_root.path().join("logs"),
        backups: target_root.path().join("backups"),
        temp: target_root.path().join("temp"),
        webview: target_root.path().join("webview"),
    };
    std::fs::create_dir_all(&target_paths.backups).unwrap();
    let target = Database::initialize(&target_paths).await.unwrap();
    SnapshotStore::new(&target)
        .replace_with(&snapshot)
        .await
        .unwrap();
    assert_eq!(
        SnapshotStore::new(&target)
            .export()
            .await
            .unwrap()
            .presentation,
        snapshot.presentation
    );

    let mut legacy = serde_json::to_value(&snapshot).unwrap();
    legacy["formatVersion"] = 4.into();
    legacy["dataset"]["schemaVersion"] = 5.into();
    legacy.as_object_mut().unwrap().remove("presentation");
    let parsed: shadow_hub_lib::persistence::LibrarySnapshot =
        serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(parsed.presentation.theme_id, "shadow-dark");
    assert!(service.preview_json(&legacy.to_string()).is_ok());

    let mut invalid = serde_json::to_value(&snapshot).unwrap();
    invalid["presentation"]["libraryLayout"] = "unsafe".into();
    assert!(service.preview_json(&invalid.to_string()).is_err());
}
