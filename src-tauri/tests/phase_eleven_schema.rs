#[tokio::test]
async fn migration_012_is_additive_and_indexes_history() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,success BOOLEAN NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    for m in sqlx::migrate!("./migrations")
        .iter()
        .filter(|m| m.version < 12)
    {
        sqlx::raw_sql(m.sql.clone()).execute(&pool).await.unwrap();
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
    sqlx::raw_sql(include_str!("../migrations/0012_local_saves.sql"))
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
        sqlx::query_scalar::<_, String>("SELECT title FROM games")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "Existing"
    );
    assert!(
        sqlx::query("INSERT INTO save_profiles VALUES('p','missing',NULL,'Profile',1,1,1)")
            .execute(&pool)
            .await
            .is_err()
    );
    assert!(sqlx::query("UPDATE save_settings SET keep_latest=0")
        .execute(&pool)
        .await
        .is_err());
    let plan=sqlx::query_as::<_,(i64,i64,i64,String)>("EXPLAIN QUERY PLAN SELECT * FROM save_snapshots WHERE profile_id='p' ORDER BY created_at DESC,id").fetch_all(&pool).await.unwrap();
    assert!(plan
        .iter()
        .any(|r| r.3.contains("save_snapshots_profile_time")));
}
