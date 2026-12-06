//! Disk space (C5): each game's size comes from its store or its folder and is never guessed; one
//! that cannot be read is counted as unknown; drives show their own total and free space.
use async_trait::async_trait;
use shadow_hub_lib::{
    application::{
        launch_service::InstallSize,
        stats_service::{InstallSizes, StatsService},
    },
    infrastructure::storage::StoragePaths,
    persistence::Database,
};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tempfile::TempDir;

type Answer = Result<Option<(u64, Option<&'static str>)>, &'static str>;

/// Answers a size for some games, "cannot read" or an error for others, and counts the questions.
struct Sizes {
    answers: HashMap<&'static str, Answer>,
    asked: AtomicUsize,
}

#[async_trait]
impl InstallSizes for Sizes {
    async fn install_size(&self, game: &str) -> Result<Option<InstallSize>, String> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        match self.answers.get(game) {
            Some(Ok(Some((bytes, drive)))) => Ok(Some(InstallSize {
                bytes: *bytes,
                drive: drive.map(str::to_owned),
            })),
            Some(Err(message)) => Err((*message).to_owned()),
            _ => Ok(None),
        }
    }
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
    let pool = database.pool().clone();
    let mut statements = vec![
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)".to_owned(),
    ];
    // a, b, d and e are installed; c is not; f was removed.
    for (id, title, installed) in [
        ("a", "Alpha", true),
        ("b", "Beta", true),
        ("c", "Gamma", false),
        ("d", "Delta", true),
        ("e", "Echo", true),
        ("f", "Removed", true),
    ] {
        statements.push(format!("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('{id}','{title}','{title}',1,1)"));
        statements.push(format!("INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s{id}','{id}','steam-main','{id}','owned',1,1)"));
        statements.push(if installed {
            format!("INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i{id}','s{id}','default','installed','C:/x/{id}',1,1)")
        } else {
            format!("INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i{id}','s{id}','default','not_installed',NULL,1,1)")
        });
    }
    statements.push(
        "INSERT INTO play_sessions (id,game_id,started_at,ended_at,created_at) VALUES('p','a',1000000,4600000,1000000)".to_owned(),
    );
    statements.push("INSERT INTO removed_games (game_id, removed_at) VALUES ('f', 1)".to_owned());
    for statement in statements {
        sqlx::query(sqlx::AssertSqlSafe(statement))
            .execute(&pool)
            .await
            .unwrap();
    }
    (
        temporary,
        StatsService::new(pool, Arc::new(|| 5_000_000), root),
    )
}

/// The drive this test's temporary folder is on, such as "C:".
fn this_drive() -> &'static str {
    let text = std::env::temp_dir().to_string_lossy().to_uppercase();
    Box::leak(text.chars().take(2).collect::<String>().into_boxed_str())
}

#[tokio::test]
async fn a_game_that_cannot_be_measured_is_unknown_not_zero_and_each_drive_adds_up_its_own_games() {
    let (_keep, stats) = fixture().await;
    let here = this_drive();
    let sizes = Sizes {
        answers: HashMap::from([
            ("a", Ok(Some((40_000_000_000, Some(here))))),
            ("b", Ok(Some((10_000_000_000, Some(here))))),
            // On a drive that does not exist here: its games count, its totals are not known.
            ("d", Ok(Some((5_000_000_000, Some("Q:"))))),
            // Cannot be read: unknown, not zero and not a guess.
            ("e", Ok(None)),
            // Never asked: removed games and games that are not installed.
            ("c", Ok(Some((1, None)))),
            ("f", Ok(Some((1, None)))),
        ]),
        asked: AtomicUsize::new(0),
    };
    let view = stats.disk(&sizes, true).await.unwrap();
    // Biggest first, exactly the sizes given.
    let listed: Vec<(&str, u64)> = view
        .games
        .iter()
        .map(|game| (game.game_id.as_str(), game.bytes))
        .collect();
    assert_eq!(
        listed,
        vec![
            ("a", 40_000_000_000),
            ("b", 10_000_000_000),
            ("d", 5_000_000_000)
        ]
    );
    assert_eq!(view.unknown, 1);
    assert_eq!(sizes.asked.load(Ordering::SeqCst), 4);
    // When it was last played is the newest session; a game never played has none.
    assert_eq!(view.games[0].last_played_at, Some(1_000_000));
    assert_eq!(view.games[1].last_played_at, None);
    // This drive reports a real total and free space; the missing one reports none.
    let local = view.drives.iter().find(|d| d.drive == here).unwrap();
    assert_eq!(local.games_bytes, 50_000_000_000);
    let (total, free) = (local.total_bytes.unwrap(), local.free_bytes.unwrap());
    assert!(total > 0 && free <= total);
    let missing = view.drives.iter().find(|d| d.drive == "Q:").unwrap();
    assert_eq!(missing.games_bytes, 5_000_000_000);
    assert_eq!((missing.total_bytes, missing.free_bytes), (None, None));
    // SHADOW HUB's own folder is measured (its database is in it).
    assert!(view.own_bytes.unwrap() > 0);
}

#[tokio::test]
async fn a_failed_read_is_unknown_too_and_a_fresh_look_is_only_taken_when_asked_for() {
    let (_keep, stats) = fixture().await;
    let sizes = Sizes {
        answers: HashMap::from([("a", Err("boom")), ("b", Ok(Some((7, None))))]),
        asked: AtomicUsize::new(0),
    };
    let first = stats.disk(&sizes, true).await.unwrap();
    // a (an error), d and e (nothing known) are unknown; only b is listed.
    assert_eq!(first.unknown, 3);
    assert_eq!(first.games.len(), 1);
    // A game with no drive in its path is grouped as Other, with no totals.
    assert_eq!(first.drives[0].drive, "Other");
    assert_eq!(first.drives[0].total_bytes, None);
    let asked = sizes.asked.load(Ordering::SeqCst);
    assert_eq!(asked, 4);
    // Within ten minutes the answer is kept; "Measure again" asks again.
    stats.disk(&sizes, false).await.unwrap();
    assert_eq!(sizes.asked.load(Ordering::SeqCst), asked);
    stats.disk(&sizes, true).await.unwrap();
    assert_eq!(sizes.asked.load(Ordering::SeqCst), asked * 2);
}
