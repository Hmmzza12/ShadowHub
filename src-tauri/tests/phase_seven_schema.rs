use shadow_hub_lib::{infrastructure::storage::StoragePaths, persistence::Database};
use sqlx::sqlite::SqliteConnectOptions;

#[tokio::test]
async fn migration_008_is_additive_and_enforces_achievement_evidence() {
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
        include_str!("../migrations/0007_emulation.sql"),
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

    sqlx::raw_sql(include_str!("../migrations/0008_achievements.sql"))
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
        r#"INSERT INTO achievement_providers VALUES('steam-achievements','Steam','official',1);
        INSERT INTO achievement_providers VALUES('local-achievements','SHADOW HUB local','local',1);
        INSERT INTO achievement_provider_preferences VALUES('g',NULL,1);
        INSERT INTO achievement_definitions VALUES('g','steam-achievements','WIN','Winner','Win once',0,'https://cdn.example/icon.png',NULL,NULL,NULL,2.5,1);
        INSERT INTO achievement_observations VALUES('g','steam-achievements','WIN','official','unlocked',1000,NULL,NULL,1000);
        INSERT INTO achievement_sync_state VALUES('g','steam-achievements','completed','complete',NULL,NULL,1000,1000,1000);
        INSERT INTO achievement_definitions VALUES('g','local-achievements','LOCAL_WIN','Local winner','Synthetic rule',0,NULL,NULL,NULL,NULL,NULL,1);
        INSERT INTO achievement_user_corrections VALUES('c','g','local-achievements','LOCAL_WIN','unlocked','Observed locally',2,NULL);
        INSERT INTO local_achievement_rules VALUES('r','g','local-achievements','LOCAL_WIN','json_scalar','C:\Games\Fixture\stats.json','{"path":"wins","operator":"gte","value":1}',1,1,1,1);"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    for sql in [
        "INSERT INTO achievement_providers VALUES('bad','Bad','future',1)",
        "INSERT INTO achievement_definitions VALUES('g','steam-achievements','BAD','Bad',NULL,2,NULL,NULL,NULL,NULL,NULL,1)",
        "INSERT INTO achievement_definitions VALUES('g','steam-achievements','RARITY','Bad',NULL,0,NULL,NULL,NULL,NULL,100.1,1)",
        "INSERT INTO achievement_observations VALUES('g','steam-achievements','WIN','official','locked',1,NULL,NULL,1)",
        "INSERT INTO achievement_observations VALUES('g','steam-achievements','WIN','official','invented',NULL,NULL,NULL,1)",
        "INSERT INTO achievement_sync_state VALUES('g','steam-achievements','failed','none',NULL,NULL,1,NULL,1)",
        "INSERT INTO achievement_user_corrections VALUES('bad','g','local-achievements','missing','unlocked','Reason',1,NULL)",
        "INSERT INTO local_achievement_rules VALUES('bad','g','local-achievements','LOCAL_WIN','memory','C:\\x','{}',1,1,1,1)",
    ] {
        assert!(sqlx::query(sql).execute(&pool).await.is_err(), "{sql}");
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND name LIKE 'ix_achievement_%' OR name='ix_local_achievement_rules_game'",
        )
        .fetch_one(&pool)
        .await
        .unwrap(),
        6
    );
}

#[tokio::test]
async fn database_initializes_through_migration_008() {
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
