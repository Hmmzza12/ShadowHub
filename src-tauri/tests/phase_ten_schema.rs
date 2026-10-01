#[tokio::test]
async fn migration_011_preserves_previous_schema_and_has_indexed_consent() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,success BOOLEAN NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let migrator = sqlx::migrate!("./migrations");
    for migration in migrator.iter().filter(|m| m.version < 11) {
        sqlx::raw_sql(migration.sql.clone())
            .execute(&pool)
            .await
            .unwrap();
    }
    sqlx::raw_sql("INSERT INTO games VALUES('g','Existing','existing',1,1);INSERT INTO achievement_providers VALUES('steam-achievements','Steam','official',1)").execute(&pool).await.unwrap();
    let before = sqlx::query_as::<_, (String, String)>(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!(
        "../migrations/0011_local_achievement_engine.sql"
    ))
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
        sqlx::query_scalar::<_, String>("SELECT provider_kind FROM achievement_providers")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "official"
    );
    let query = sqlx::query_as::<_, (i64, i64, i64, String)>(
        "EXPLAIN QUERY PLAN SELECT * FROM local_bindings WHERE game_id='g' AND enabled=1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert!(query.iter().any(|r| r.3.contains("INDEX")));
}
