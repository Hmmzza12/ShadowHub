use shadow_hub_lib::{
    infrastructure::storage::StoragePaths,
    persistence::{Database, SnapshotStore},
};
use sqlx::{sqlite::SqliteConnectOptions, SqlitePool};

#[tokio::test]
async fn migration_004_preserves_existing_rows_and_enforces_constraints() {
    let temp = tempfile::tempdir().unwrap();
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(temp.path().join("old.db"))
            .create_if_missing(true)
            .foreign_keys(true),
    )
    .await
    .unwrap();
    for sql in [
        "CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,success BOOLEAN);",
        include_str!("../migrations/0001_foundation.sql"),
        include_str!("../migrations/0002_scan_run_lifecycle.sql"),
        include_str!("../migrations/0003_source_identity_and_dedup.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql("INSERT INTO games VALUES('g','Game','game',1,1); INSERT INTO source_instances VALUES('s','steam','Steam',1,1,1); INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES('a','g','s','620',1,1); INSERT INTO play_sessions VALUES('p','g',100,200,100);").execute(&pool).await.unwrap();
    sqlx::raw_sql(include_str!("../migrations/0004_playtime_tracking.sql"))
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_as::<_, (String, i64, i64)>(
            "SELECT game_id,started_at,ended_at FROM play_sessions WHERE id='p'"
        )
        .fetch_one(&pool)
        .await
        .unwrap(),
        ("g".into(), 100, 200)
    );
    for sql in [
        "INSERT INTO session_tracking VALUES('missing','a','running',100,NULL)",
        "INSERT INTO session_tracking VALUES('p','a','nonsense',100,NULL)",
        "INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('a',-1,1,'platform')",
        "INSERT INTO playtime_corrections VALUES('c','g',0,'zero',1,NULL)",
    ] {
        assert!(sqlx::query(sql).execute(&pool).await.is_err(), "{sql}");
    }
    sqlx::raw_sql("INSERT INTO session_tracking VALUES('p','a','completed',200,'observed'); INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('a',60000,1,'platform'); INSERT INTO playtime_corrections VALUES('c','g',1000,'User correction',1,NULL);").execute(&pool).await.unwrap();
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM sqlite_schema WHERE name IN ('ix_session_tracking_source','ux_session_tracking_active_source','ix_playtime_corrections_game_created')").fetch_one(&pool).await.unwrap(),3);
}

#[tokio::test]
async fn snapshot_v3_preserves_tracking_reports_and_reversal_audit() {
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
    sqlx::raw_sql("INSERT INTO games VALUES('g','Game','game',1,1); INSERT INTO source_instances VALUES('s','steam','Steam',1,1,1); INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES('a','g','s','620',1,1); INSERT INTO play_sessions VALUES('p','g',100,200,100); INSERT INTO session_tracking VALUES('p','a','interrupted',200,'App exited'); INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('a',60000,1,'platform'); INSERT INTO playtime_corrections VALUES('c','g',1000,'User correction',1,NULL); INSERT INTO playtime_corrections VALUES('r','g',-1000,'Undo correction',2,'c');").execute(db.pool()).await.unwrap();
    let store = SnapshotStore::new(&db);
    let before = store.export().await.unwrap();
    let service = shadow_hub_lib::application::LibrarySnapshotService::new(&db);
    let json = service.export_json().await.unwrap();
    assert_eq!(service.preview_json(&json).unwrap().format_version, 11);
    store.replace_with(&before).await.unwrap();
    let after = store.export().await.unwrap();
    assert_eq!(before.tracking, after.tracking);
    assert_eq!(before.reported_playtime, after.reported_playtime);
    assert_eq!(before.corrections, after.corrections);
    let mut invalid = before.clone();
    invalid.corrections[1].delta_ms = -999;
    assert!(service
        .preview_json(&serde_json::to_string(&invalid).unwrap())
        .is_err());
    let mut negative = before.clone();
    negative.corrections.clear();
    let mut correction = before.corrections[0].clone();
    correction.delta_ms = -101;
    negative.corrections.push(correction);
    assert!(service
        .preview_json(&serde_json::to_string(&negative).unwrap())
        .is_err());
}
