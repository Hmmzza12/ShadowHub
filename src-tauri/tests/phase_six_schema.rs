use shadow_hub_lib::{
    application::LibrarySnapshotService,
    infrastructure::storage::StoragePaths,
    persistence::{Database, SnapshotStore},
};
use sqlx::sqlite::SqliteConnectOptions;

#[tokio::test]
async fn migration_007_is_additive_and_enforces_emulation_relationships() {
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
        include_str!("../migrations/0006_presentation_settings.sql"),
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

    sqlx::raw_sql(include_str!("../migrations/0007_emulation.sql"))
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
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(&pool)
            .await
            .unwrap(),
        1
    );

    sqlx::raw_sql(
        r#"INSERT INTO emulator_profiles VALUES('p','Dolphin','dolphin','gamecube','C:\Emulators\Dolphin.exe','-e "{rom}"',NULL,'["iso"]',1,1);
        INSERT INTO rom_sources VALUES('s','GameCube','C:\ROMs','c:\roms','gamecube','p','["iso"]',1,1,1,1);
        INSERT INTO rom_groups VALUES('r','s','folder/game','Game',NULL,1,1);
        INSERT INTO rom_files VALUES('f','s','r','Game.iso','game.iso',1,1,NULL,0,1,1);
        INSERT INTO rom_launch_preferences VALUES('r','p','f',1);"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    for sql in [
        "INSERT INTO emulator_profiles VALUES('bad','Bad',NULL,'x','x','{rom}',NULL,'{}',1,1)",
        "INSERT INTO rom_sources VALUES('bad','Bad','C:\\Other','c:\\other','gamecube','missing','[\"iso\"]',1,1,1,1)",
        "INSERT INTO rom_groups VALUES('bad','missing','key','Bad',NULL,1,1)",
        "INSERT INTO rom_files VALUES('bad','s','r','Bad.iso','bad.iso',-1,1,NULL,0,1,1)",
        "INSERT INTO rom_launch_preferences VALUES('r','p','missing',1)",
    ] {
        assert!(sqlx::query(sql).execute(&pool).await.is_err(), "{sql}");
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND name LIKE 'ix_rom_%' OR name='ix_emulator_profiles_platform_name'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        7
    );
}

#[tokio::test]
async fn database_initializes_through_current_migrations() {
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
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT MAX(version) FROM _sqlx_migrations WHERE success=TRUE",
        )
        .fetch_one(database.pool())
        .await
        .unwrap(),
        shadow_hub_lib::persistence::latest_schema_version()
    );
}

#[tokio::test]
async fn emulation_snapshot_round_trip_preserves_configuration_without_rom_bytes() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path();
    let source_path = root.join("ROMs Ω");
    let executable = root.join("Emulator Ω.exe");
    std::fs::create_dir(&source_path).unwrap();
    std::fs::write(&executable, b"not exported").unwrap();
    std::fs::write(source_path.join("Game.iso"), vec![7_u8; 1024]).unwrap();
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
    let source_text = source_path.to_string_lossy().into_owned();
    let source_key = source_text.replace('/', "\\").to_lowercase();
    sqlx::query("INSERT INTO emulator_profiles VALUES('p','Fixture',NULL,'console',?,'\"{rom}\"',NULL,'[\"iso\"]',1,1)")
        .bind(executable.to_string_lossy().into_owned())
        .execute(database.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO rom_sources VALUES('s','ROMs',?,?,'console','p','[\"iso\"]',1,1,1,1)")
        .bind(&source_text)
        .bind(&source_key)
        .execute(database.pool())
        .await
        .unwrap();
    sqlx::raw_sql("INSERT INTO rom_groups VALUES('r','s','console||game','Game',NULL,1,1); INSERT INTO rom_files VALUES('f','s','r','Game.iso','game.iso',1024,1,NULL,0,1,1); INSERT INTO rom_launch_preferences VALUES('r','p','f',1);")
        .execute(database.pool())
        .await
        .unwrap();

    let service = LibrarySnapshotService::new(&database);
    let json = service.export_json().await.unwrap();
    assert!(!json.contains("7777777777"));
    let snapshot: shadow_hub_lib::persistence::LibrarySnapshot =
        serde_json::from_str(&json).unwrap();
    assert_eq!(snapshot.emulation.record_count(), 5);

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
            .emulation,
        snapshot.emulation
    );

    let mut legacy = serde_json::to_value(&snapshot).unwrap();
    legacy["formatVersion"] = 5.into();
    legacy["dataset"]["schemaVersion"] = 6.into();
    legacy.as_object_mut().unwrap().remove("emulation");
    assert!(service.preview_json(&legacy.to_string()).is_ok());

    let mut hostile = snapshot.clone();
    hostile.emulation.rom_files[0].relative_path = "..\\outside.iso".into();
    assert!(service
        .preview_json(&serde_json::to_string(&hostile).unwrap())
        .is_err());
}
