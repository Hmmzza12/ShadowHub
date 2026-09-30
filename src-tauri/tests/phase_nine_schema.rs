#[tokio::test]
async fn migration_010_only_adds_extension_configuration() {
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
        include_str!("../migrations/0009_couch_settings.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql("INSERT INTO games VALUES('g','Existing','existing',1,1); INSERT INTO collection_entries VALUES('g',1,'backlog',0,1);").execute(&pool).await.unwrap();
    let before = sqlx::query_as::<_, (String, String)>(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0010_extensions.sql"))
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
    sqlx::query("INSERT INTO extension_settings(id,manifest_json,package_hash,updated_at) VALUES('ext-test','{}',?,1)").bind("0".repeat(64)).execute(&pool).await.unwrap();
    for query in [
        "UPDATE extension_settings SET enabled=2",
        "UPDATE extension_settings SET grants_json='{}'",
        "UPDATE extension_settings SET settings_json='[]'",
        "UPDATE extension_settings SET generation=0",
        "UPDATE extension_settings SET failures=4",
        "UPDATE extension_settings SET status='arbitrary'",
    ] {
        assert!(sqlx::query(query).execute(&pool).await.is_err());
    }
    let plan = sqlx::query_as::<_, (i64, i64, i64, String)>(
        "EXPLAIN QUERY PLAN SELECT * FROM extension_settings WHERE id='ext-test'",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert!(plan.iter().any(|row| row.3.contains("INDEX")));
}
