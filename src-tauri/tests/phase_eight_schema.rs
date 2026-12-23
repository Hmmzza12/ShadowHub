use shadow_hub_lib::{
    application::{couch_settings::CouchSettings, LibrarySnapshotService},
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibrarySnapshot, SnapshotStore},
};

#[tokio::test]
async fn preferences_round_trip_and_legacy_restore_default() {
    let root = tempfile::tempdir().unwrap();
    let paths = StoragePaths {
        root: root.path().into(),
        database: root.path().join("library.db"),
        logs: root.path().join("logs"),
        backups: root.path().join("backups"),
        temp: root.path().join("temp"),
        webview: root.path().join("webview"),
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES('older','A older','a older',1,1),('newer','Z newer','z newer',1,1),('unplayed','Unplayed','unplayed',1,1); INSERT INTO play_sessions VALUES('session1','older',10,20,10),('session2','newer',30,40,30);")
        .execute(database.pool()).await.unwrap();
    let recent = shadow_hub_lib::persistence::LibraryStore::new(database.pool().clone())
        .page(
            shadow_hub_lib::persistence::LibraryPageRequest::new(0, 10)
                .unwrap()
                .filtered("recent", "")
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recent.total, 2);
    assert_eq!(
        recent
            .items
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>(),
        vec!["Z newer", "A older"]
    );
    assert_eq!(
        CouchSettings::load(database.pool()).await.unwrap(),
        CouchSettings::default()
    );
    let settings = CouchSettings {
        startup_fullscreen: true,
        deadzone: 0.45,
        tv_layout: Some("rows".into()),
        tv_library_style: Some("landscape".into()),
        rumble: false,
        tv_top_bar: Some("icons".into()),
        tv_landscape_focus: false,
        open_on_connect: false,
        background_trailers: false,
        ..CouchSettings::default()
    };
    settings.save(database.pool()).await.unwrap();
    let service = LibrarySnapshotService::new(&database);
    let json = service.export_json().await.unwrap();
    let snapshot: LibrarySnapshot = serde_json::from_str(&json).unwrap();
    assert_eq!(snapshot.couch, settings);
    CouchSettings::default()
        .save(database.pool())
        .await
        .unwrap();
    SnapshotStore::new(&database)
        .replace_with(&snapshot)
        .await
        .unwrap();
    assert_eq!(
        CouchSettings::load(database.pool()).await.unwrap(),
        settings
    );
    let mut legacy = serde_json::to_value(&snapshot).unwrap();
    legacy["formatVersion"] = 7.into();
    legacy["dataset"]["schemaVersion"] = 8.into();
    legacy.as_object_mut().unwrap().remove("couch");
    let parsed: LibrarySnapshot = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(parsed.couch, CouchSettings::default());
    assert!(service.preview_json(&legacy.to_string()).is_ok());
    legacy["couch"] = serde_json::to_value(settings).unwrap();
    legacy["couch"]["deadzone"] = 0.01.into();
    assert!(service.preview_json(&legacy.to_string()).is_err());
    for statement in [
        "UPDATE couch_settings SET deadzone=0.01",
        "UPDATE couch_settings SET startup_fullscreen=2",
        "UPDATE couch_settings SET bindings_json='[]'",
        "UPDATE couch_settings SET allow_unmapped=2",
    ] {
        assert!(sqlx::query(statement)
            .execute(database.pool())
            .await
            .is_err());
    }
}

#[test]
fn invalid_bindings_are_rejected() {
    for bindings in [
        "[]",
        "[0,0,2,3,4,5,6,7,9,8]",
        "[0,1,2,3,4,5,6,7,9,32]",
        "not json",
    ] {
        assert!(CouchSettings {
            bindings_json: bindings.into(),
            ..CouchSettings::default()
        }
        .validate()
        .is_err());
    }
    assert!(CouchSettings::default().validate().is_ok());
    for (layout, style) in [(Some("stack"), None), (None, Some("diagonal"))] {
        assert!(CouchSettings {
            tv_layout: layout.map(Into::into),
            tv_library_style: style.map(Into::into),
            ..CouchSettings::default()
        }
        .validate()
        .is_err());
    }
}

#[tokio::test]
async fn migration_009_preserves_all_prior_schema_and_rows() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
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
        include_str!("../migrations/0006_presentation_settings.sql"),
        include_str!("../migrations/0007_emulation.sql"),
        include_str!("../migrations/0008_achievements.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql("INSERT INTO games VALUES('g','Existing','existing',1,1); INSERT INTO collection_entries VALUES('g',1,'backlog',0,1);")
        .execute(&pool).await.unwrap();
    let before = sqlx::query_as::<_, (String, String)>(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0009_couch_settings.sql"))
        .execute(&pool)
        .await
        .unwrap();
    // Later TV columns (0022) are added on top; today's loader reads them.
    sqlx::raw_sql(include_str!("../migrations/0022_tv_settings.sql"))
        .execute(&pool)
        .await
        .unwrap();
    // And the top bar and landscape focus (0045).
    sqlx::raw_sql(include_str!("../migrations/0045_tv_top_bar.sql"))
        .execute(&pool)
        .await
        .unwrap();
    // And opening with a controller and the trailers behind a game (0058).
    sqlx::raw_sql(include_str!("../migrations/0058_shadow_mode_extras.sql"))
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
        sqlx::query_scalar::<_, String>("SELECT title FROM games WHERE id='g'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "Existing"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT status FROM collection_entries WHERE game_id='g'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "backlog"
    );
    assert_eq!(
        CouchSettings::load(&pool).await.unwrap(),
        CouchSettings::default()
    );
}
