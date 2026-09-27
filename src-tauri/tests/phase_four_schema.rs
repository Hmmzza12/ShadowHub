use shadow_hub_lib::{
    application::LibrarySnapshotService,
    infrastructure::storage::StoragePaths,
    persistence::{Database, SnapshotStore},
};
use sqlx::sqlite::SqliteConnectOptions;

#[tokio::test]
async fn migration_005_preserves_prior_tables_and_checks_new_records() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .in_memory(true)
                .foreign_keys(true),
        )
        .await
        .unwrap();
    for sql in [
        "CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,success BOOLEAN);",
        include_str!("../migrations/0001_foundation.sql"),
        include_str!("../migrations/0002_scan_run_lifecycle.sql"),
        include_str!("../migrations/0003_source_identity_and_dedup.sql"),
        include_str!("../migrations/0004_playtime_tracking.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql("INSERT INTO games VALUES('g','Personal game','personal game',1,1); INSERT INTO play_sessions VALUES('p','g',100,200,100); INSERT INTO field_provenance VALUES('g','title','user',NULL,NULL,1);").execute(&pool).await.unwrap();
    let before = sqlx::query_as::<_, (String, String)>(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0005_metadata_collection.sql"))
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
        sqlx::query_scalar::<_, i64>("SELECT ended_at-started_at FROM play_sessions")
            .fetch_one(&pool)
            .await
            .unwrap(),
        100
    );
    for sql in [
        "INSERT INTO collection_entries VALUES('g',1,'owned',0,1)",
        "INSERT INTO collection_entries VALUES('missing',0,NULL,0,1)",
        "INSERT INTO provider_matches VALUES('g','igdb',NULL,0,0,1)",
        "INSERT INTO provider_matches VALUES('g','igdb','1',1,1,1)",
        "INSERT INTO metadata_values VALUES('g','summary','\"Hello\"')",
        "INSERT INTO metadata_refresh VALUES('g','igdb','nonsense',NULL,NULL,1)",
    ] {
        assert!(sqlx::query(sql).execute(&pool).await.is_err(), "{sql}");
    }
    sqlx::raw_sql("INSERT INTO collection_entries VALUES('g',1,'wanted',0,1); INSERT INTO provider_matches VALUES('g','igdb',NULL,1,1,1);").execute(&pool).await.unwrap();
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM sqlite_schema WHERE name IN ('ix_collection_status','ix_catalogue_identity','ux_artwork_selected','ix_artwork_game','ix_metadata_audit_game')").fetch_one(&pool).await.unwrap(),5);
}

#[tokio::test]
async fn metadata_snapshot_round_trip_and_hostile_paths() {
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
    sqlx::raw_sql(r#"INSERT INTO games VALUES('g','Personal game','personal game',1,1);
    INSERT INTO collection_entries VALUES('g',1,'wanted',0,1);
    INSERT INTO provider_matches VALUES('g','igdb','123',1,0,1);
    INSERT INTO catalogue_identifiers VALUES('g','steam','620');
    INSERT INTO field_provenance VALUES('g','summary','user',NULL,NULL,1);
    INSERT INTO metadata_values VALUES('g','summary','"My description"');
    INSERT INTO metadata_observations VALUES('g','igdb','123','summary','"Provider description"',1);
    INSERT INTO artwork_assets VALUES('a','g','igdb','cover','https://images.igdb.com/igdb/image/upload/t_cover_big/test.png',NULL,'IGDB',1,1,1);
    INSERT INTO metadata_refresh VALUES('g','igdb','completed',NULL,1,1);
    INSERT INTO metadata_audit VALUES('audit','g','old','collection','{"status":"backlog"}',1);"#).execute(db.pool()).await.unwrap();
    let store = SnapshotStore::new(&db);
    let before = store.export().await.unwrap();
    let service = LibrarySnapshotService::new(&db);
    let json = service.export_json().await.unwrap();
    assert!(service.preview_json(&json).is_ok());
    store.replace_with(&before).await.unwrap();
    assert_eq!(before.metadata, store.export().await.unwrap().metadata);
    for path in ["../secret.png", "C:\\secret.png", "images/../../secret.png"] {
        let mut bad = before.clone();
        bad.metadata.artwork_assets[0].relative_path = Some(path.into());
        assert!(service
            .preview_json(&serde_json::to_string(&bad).unwrap())
            .is_err());
    }
    let mut bad = before.clone();
    bad.metadata.metadata_values[0].value_json = Some("123".into());
    assert!(service
        .preview_json(&serde_json::to_string(&bad).unwrap())
        .is_err());
    let mut legacy = serde_json::to_value(&before).unwrap();
    legacy["formatVersion"] = 3.into();
    legacy["dataset"]["schemaVersion"] = 4.into();
    legacy.as_object_mut().unwrap().remove("metadata");
    assert!(service.preview_json(&legacy.to_string()).is_ok());
}

#[test]
fn typed_values_distinguish_unknown_zero_and_clear() {
    use shadow_hub_lib::domain::metadata::validate_field;
    assert!(validate_field("summary", None).is_ok());
    assert!(validate_field("controller",Some(r#"{"level":"unknown","xinput":null,"dualshock4":null,"dualsense":null,"nintendo":null,"directInput":null,"prompts":null,"adaptiveTriggers":null,"haptics":null,"gyro":null}"#)).is_ok());
    assert!(validate_field("completion_times",Some(r#"{"mainMinutes":0,"extrasMinutes":null,"completionistMinutes":null,"source":"user","observedAt":1}"#)).is_err());
    assert!(validate_field(
        "metrics",
        Some(r#"[{"kind":"rating","provider":"igdb","value":101,"scale":100,"observedAt":1}]"#)
    )
    .is_err());
    assert!(validate_field(
        "languages",
        Some(r#"{"interface":["en-US"],"subtitles":[],"audio":[]}"#)
    )
    .is_ok());
}
