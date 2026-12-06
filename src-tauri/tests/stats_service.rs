use shadow_hub_lib::{
    application::stats_service::StatsService, infrastructure::storage::StoragePaths,
    persistence::Database,
};
use std::sync::Arc;
use tempfile::TempDir;

const HOUR: i64 = 3_600_000;
/// Midday in the middle of a month, so the person's own time zone cannot move it to another day.
fn at(year: i32, month: u32, day: u32) -> i64 {
    let days = days_from_civil(year, month, day);
    days * 86_400_000 + 12 * HOUR
}
/// Days since 1970-01-01 (Howard Hinnant's civil-date algorithm).
fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = i64::from(if m <= 2 { y - 1 } else { y });
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = i64::from((m + 9) % 12);
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

async fn fixture() -> (TempDir, StatsService) {
    let temporary = TempDir::new().unwrap();
    let root = temporary.path().to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root: root.clone(),
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    let session = |id: &str, game: &str, start: i64, hours: i64| {
        format!(
            "INSERT INTO play_sessions (id,game_id,started_at,ended_at,created_at) VALUES('{id}','{game}',{start},{},{start})",
            start + hours * HOUR
        )
    };
    let statements = vec![
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)".to_owned(),
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('gog-main','gog','GOG',1,1,1)".to_owned(),
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('a','Alpha','alpha',1,1)".to_owned(),
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('b','Beta','beta',1,1)".to_owned(),
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('c','Gone','gone',1,1)".to_owned(),
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('sa','a','steam-main','1','owned',1,1)".to_owned(),
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('sb','b','gog-main','2','owned',1,1)".to_owned(),
        session("s1", "a", at(2026, 3, 15), 2),
        session("s2", "b", at(2026, 3, 20), 1),
        session("s3", "a", at(2026, 9, 10), 3),
        session("s4", "a", at(2025, 6, 10), 1),
        // A removed game's play is not counted.
        session("s5", "c", at(2026, 4, 10), 9),
        "INSERT INTO removed_games (game_id, removed_at) VALUES ('c', 1)".to_owned(),
        format!(
            "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('b',0,'completed',0,{})",
            at(2026, 5, 5)
        ),
        format!(
            "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('a',0,'completed',0,{})",
            at(2025, 5, 5)
        ),
    ];
    for statement in statements {
        sqlx::query(sqlx::AssertSqlSafe(statement))
            .execute(database.pool())
            .await
            .unwrap();
    }
    let now = at(2026, 12, 6);
    (
        temporary,
        StatsService::new(database.pool().clone(), Arc::new(move || now), root),
    )
}

#[tokio::test]
async fn a_year_adds_up_the_recorded_sessions_and_compares_with_the_one_before() {
    let (_keep, stats) = fixture().await;
    let view = stats.stats("year", Some(2026)).await.unwrap();
    assert_eq!(view.played_ms, 6 * HOUR);
    assert_eq!(view.previous_ms, Some(HOUR));
    assert_eq!(view.games_played, 2);
    // Alpha was first played in 2025; Beta in 2026.
    assert_eq!(view.first_time, 1);
    assert_eq!((view.completed, view.completed_previous), (1, Some(1)));
    let longest = view.longest.unwrap();
    assert_eq!((longest.title.as_str(), longest.ms), ("Alpha", 3 * HOUR));
    let months: Vec<(i32, i64)> = view.buckets.iter().map(|b| (b.key, b.ms)).collect();
    assert_eq!(months, vec![(3, 3 * HOUR), (9, 3 * HOUR)]);
    assert_eq!(view.most_played[0].title, "Alpha");
    assert_eq!(view.most_played[0].ms, 5 * HOUR);
    assert_eq!(view.most_played.len(), 2);
    let stores: Vec<(&str, i64)> = view
        .by_store
        .iter()
        .map(|s| (s.store_id.as_str(), s.ms))
        .collect();
    assert_eq!(stores, vec![("steam", 5 * HOUR), ("gog", HOUR)]);
    assert_eq!(view.stores, 2);
    assert_eq!(view.years, vec![2026, 2025]);
}

#[tokio::test]
async fn all_time_groups_by_year_and_a_quiet_month_is_empty_not_invented() {
    let (_keep, stats) = fixture().await;
    let all = stats.stats("all", None).await.unwrap();
    assert_eq!(all.played_ms, 7 * HOUR);
    let years: Vec<(i32, i64)> = all.buckets.iter().map(|b| (b.key, b.ms)).collect();
    assert_eq!(years, vec![(2025, HOUR), (2026, 6 * HOUR)]);
    assert_eq!(all.previous_ms, None);
    let month = stats.stats("month", None).await.unwrap();
    assert_eq!(month.played_ms, 0);
    assert!(month.longest.is_none() && month.most_played.is_empty());
    assert!(stats.stats("week", None).await.is_err());
}
