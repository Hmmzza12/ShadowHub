use shadow_hub_lib::{
    application::launch_service::playtime_rank, infrastructure::storage::StoragePaths,
    persistence::Database,
};

#[tokio::test]
async fn ranks_a_game_by_total_play_time_among_played_games() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    let pool = database.pool();
    for (id, title) in [("a", "Ashen"), ("b", "Iron"), ("c", "Neon"), ("d", "Pale")] {
        sqlx::query(
            "INSERT INTO games (id, title, title_sort, created_at, updated_at) VALUES (?, ?, ?, 1, 1)",
        )
        .bind(id)
        .bind(title)
        .bind(title.to_lowercase())
        .execute(pool)
        .await
        .unwrap();
    }
    // a: 3 h; b: 1 h + a 1 h correction = 2 h; c: 1 h; d: never played.
    for (id, game, ms) in [("s1", "a", 3), ("s2", "b", 1), ("s3", "c", 1)] {
        sqlx::query(
            "INSERT INTO play_sessions (id, game_id, started_at, ended_at, created_at) VALUES (?, ?, 0, ?, 0)",
        )
        .bind(id)
        .bind(game)
        .bind(ms * 3_600_000_i64)
        .execute(pool)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO playtime_corrections (id, game_id, delta_ms, reason, created_at) VALUES ('k1', 'b', 3600000, 'synthetic', 1)",
    )
    .execute(pool)
    .await
    .unwrap();
    assert_eq!(playtime_rank(pool, "a").await.unwrap(), Some((1, 3)));
    assert_eq!(playtime_rank(pool, "b").await.unwrap(), Some((2, 3)));
    assert_eq!(playtime_rank(pool, "c").await.unwrap(), Some((3, 3)));
    assert_eq!(playtime_rank(pool, "d").await.unwrap(), None);
    assert_eq!(playtime_rank(pool, "missing").await.unwrap(), None);
}
