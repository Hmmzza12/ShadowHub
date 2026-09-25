use sqlx::{sqlite::SqliteConnectOptions, SqlitePool};

#[tokio::test]
async fn migration_003_preserves_phase_one_steam_data_and_enforces_decisions() {
    let temporary = tempfile::tempdir().unwrap();
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(temporary.path().join("upgrade.db"))
            .create_if_missing(true)
            .foreign_keys(true),
    )
    .await
    .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations (version INTEGER PRIMARY KEY, success BOOLEAN NOT NULL);",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0001_foundation.sql"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0002_scan_run_lifecycle.sql"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES ('g', 'Portal 2', 'portal 2', 1, 1);
        INSERT INTO source_instances VALUES ('steam-default','steam','Steam',1,1,1);
        INSERT INTO game_sources VALUES ('a','g','steam-default','620','owned',1,1);
        INSERT INTO installations VALUES ('i','a','library','installed','C:\\Games\\Portal 2',1,1);
        INSERT INTO field_provenance VALUES ('g','title','user',NULL,NULL,1);
        INSERT INTO play_sessions VALUES ('p','g',1,2,1);
        INSERT INTO scan_runs (id,source_instance_id,status,created_at) VALUES ('s','steam-default','queued',1);")
        .execute(&pool).await.unwrap();
    sqlx::raw_sql(include_str!(
        "../migrations/0003_source_identity_and_dedup.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let row: (String,String,String) = sqlx::query_as("SELECT g.title,gs.external_id,gs.reported_title FROM games g JOIN game_sources gs ON gs.game_id=g.id")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(row, ("Portal 2".into(), "620".into(), "Portal 2".into()));
    for query in [
        "SELECT count(*) FROM installations",
        "SELECT count(*) FROM play_sessions",
        "SELECT count(*) FROM field_provenance",
        "SELECT count(*) FROM scan_runs",
    ] {
        assert_eq!(
            sqlx::query_scalar::<_, i64>(query)
                .fetch_one(&pool)
                .await
                .unwrap(),
            1
        );
    }
    sqlx::raw_sql("INSERT INTO source_instances VALUES ('gog-default','gog','GOG',1,1,1);
        INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES ('b','g','gog-default','123','owned',1,1);")
        .execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO association_decisions VALUES ('a','b','separate','user','manual split',1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    for query in [
        "INSERT INTO association_decisions VALUES ('b','a','merge','user','bad order',1)",
        "INSERT INTO association_decisions VALUES ('a','a','merge','user','self',1)",
        "INSERT INTO association_decisions VALUES ('a','missing','merge','user','missing',1)",
        "UPDATE association_decisions SET origin='automatic'",
        "INSERT INTO preferred_game_sources VALUES ('missing','a')",
    ] {
        assert!(sqlx::query(query).execute(&pool).await.is_err(), "{query}");
    }
    sqlx::query("INSERT INTO preferred_game_sources VALUES ('g','a')")
        .execute(&pool)
        .await
        .unwrap();
    let indexes: Vec<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_schema WHERE type='index'")
            .fetch_all(&pool)
            .await
            .unwrap();
    for expected in [
        "ix_game_sources_matching_key",
        "ix_source_identifiers_match",
        "ix_association_decisions_right",
        "ux_scan_runs_active_source",
    ] {
        assert!(indexes.iter().any(|name| name == expected));
    }
}
