//! Steam achievements read from this PC's own Steam files (no key), against fixture files in a temporary
//! Steam folder and a fixture server standing in for Steam's public percentages page.

use std::{
    io::{Read, Write},
    net::TcpListener,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use shadow_hub_lib::{
    domain::{
        AchievementRefreshContext, AchievementRefreshResult, AchievementUnlockState, GameIdentity,
        SourceGameRef,
    },
    infrastructure::storage::StoragePaths,
    persistence::Database,
    plugins::AchievementProvider,
    providers::steam_local_achievements::{SteamLocalAchievementProvider, RARITY_TTL_MS},
    sources::steam::LocalSteamScanner,
};
use tempfile::TempDir;

// Binary KeyValues builders.
fn obj(key: &str, inner: &[u8]) -> Vec<u8> {
    let mut out = vec![0];
    out.extend(key.as_bytes());
    out.push(0);
    out.extend(inner);
    out.push(8);
    out
}
fn string(key: &str, value: &str) -> Vec<u8> {
    let mut out = vec![1];
    out.extend(key.as_bytes());
    out.push(0);
    out.extend(value.as_bytes());
    out.push(0);
    out
}
fn int(key: &str, value: i32) -> Vec<u8> {
    let mut out = vec![2];
    out.extend(key.as_bytes());
    out.push(0);
    out.extend(value.to_le_bytes());
    out
}

const ICON: &str = "0123456789abcdef0123456789abcdef01234567.jpg";
const GRAY: &str = "fedcba9876543210fedcba9876543210fedcba98.jpg";

fn achievement(
    bit: &str,
    api: &str,
    name: &str,
    hidden: i32,
    progress: Option<(&str, &str)>,
) -> Vec<u8> {
    let mut inner = vec![
        string("name", api),
        obj(
            "display",
            &[
                obj("name", &string("english", name)),
                obj("desc", &string("english", &format!("Do {name}."))),
                int("hidden", hidden),
                string("icon", ICON),
                string("icon_gray", GRAY),
            ]
            .concat(),
        ),
    ];
    if let Some((stat, max)) = progress {
        inner.push(obj(
            "progress",
            &[
                string("min_val", "0"),
                string("max_val", max),
                obj(
                    "value",
                    &[string("operation", "statvalue"), string("operand1", stat)].concat(),
                ),
            ]
            .concat(),
        ));
    }
    obj(bit, &inner.concat())
}

fn schema(with_achievements: bool) -> Vec<u8> {
    let bits = if with_achievements {
        obj(
            "bits",
            &[
                achievement("0", "ACH_ONE", "One", 0, None),
                achievement("1", "ACH_TWO", "Two", 0, Some(("WINS", "50"))),
                achievement("2", "ACH_SECRET", "Secret", 1, None),
            ]
            .concat(),
        )
    } else {
        obj("bits", &[])
    };
    obj(
        "1245620",
        &[
            obj(
                "stats",
                &[
                    obj("1", &[bits, string("type", "ACHIEVEMENTS")].concat()),
                    obj(
                        "2",
                        &[string("name", "WINS"), string("type", "INT")].concat(),
                    ),
                ]
                .concat(),
            ),
            int("version", 3),
            string("gamename", "Fixture"),
        ]
        .concat(),
    )
}

/// Bit 0 unlocked (at a known time), bit 1 locked with 20 of 50 wins, bit 2 locked.
fn user_stats() -> Vec<u8> {
    obj(
        "cache",
        &[
            int("crc", 0),
            int("PendingChanges", 0),
            obj(
                "1",
                &[
                    int("data", 1),
                    int("state", 2),
                    obj("AchievementTimes", &int("0", 1_788_816_083)),
                ]
                .concat(),
            ),
            obj("2", &[int("data", 20), int("state", 2)].concat()),
        ]
        .concat(),
    )
}

const LOGIN_USERS: &str = "\"users\"\n{\n\t\"76561198000000001\"\n\t{\n\t\t\"AccountName\"\t\t\"a\"\n\t\t\"Timestamp\"\t\t\"1700000000\"\n\t}\n\t\"76561198000000002\"\n\t{\n\t\t\"AccountName\"\t\t\"b\"\n\t\t\"Timestamp\"\t\t\"1790000000\"\n\t}\n}\n";
// 76561198000000002 - 76561197960265728
const ACCOUNT: &str = "39734274";

struct Steam {
    root: TempDir,
}

impl Steam {
    fn new(schema: Option<Vec<u8>>, user: Option<Vec<u8>>) -> Self {
        let root = TempDir::new().unwrap();
        std::fs::create_dir_all(root.path().join("config")).unwrap();
        std::fs::write(
            root.path().join("config").join("loginusers.vdf"),
            LOGIN_USERS,
        )
        .unwrap();
        let stats = root.path().join("appcache").join("stats");
        std::fs::create_dir_all(&stats).unwrap();
        if let Some(schema) = schema {
            std::fs::write(stats.join("UserGameStatsSchema_1245620.bin"), schema).unwrap();
        }
        if let Some(user) = user {
            std::fs::write(
                stats.join(format!("UserGameStats_{ACCOUNT}_1245620.bin")),
                user,
            )
            .unwrap();
        }
        Self { root }
    }
    fn path(&self) -> &Path {
        self.root.path()
    }
}

fn game() -> GameIdentity {
    GameIdentity {
        canonical_id: "game".into(),
        sources: vec![SourceGameRef {
            source_instance_id: "steam-default".into(),
            source_game_id: "1245620".into(),
        }],
        steam_app: None,
        identifiers: vec![],
    }
}

async fn database() -> (TempDir, Database) {
    let temporary = TempDir::new().unwrap();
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
    (temporary, database)
}

/// A one-shot server answering a single request with Steam's percentage page.
fn percentages_server(body: &'static str) -> (String, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/percentages", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buffer = [0; 4096];
        assert!(stream.read(&mut buffer).unwrap() > 0);
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    (url, handle)
}

const PERCENTAGES: &str = r#"{"achievementpercentages":{"achievements":[{"name":"ACH_ONE","percent":"61.5"},{"name":"ACH_TWO","percent":"12.25"},{"name":"ACH_SECRET","percent":"0.8"}]}}"#;

fn provider(
    pool: sqlx::SqlitePool,
    steam: &Steam,
    endpoint: String,
    running: Arc<AtomicBool>,
    now: i64,
) -> SteamLocalAchievementProvider {
    SteamLocalAchievementProvider::with_endpoint(
        pool,
        LocalSteamScanner::new(Some(steam.path().to_path_buf())),
        "english",
        Arc::new(move || {
            let running = running.clone();
            Box::pin(async move { running.load(Ordering::SeqCst) })
        }),
        Arc::new(move || now),
        endpoint,
    )
    .unwrap()
}

fn context() -> AchievementRefreshContext {
    AchievementRefreshContext::new(Default::default())
}

#[tokio::test(flavor = "multi_thread")]
async fn the_local_files_give_names_icons_unlocks_times_progress_and_rarity_without_a_key() {
    let (_keep, database) = database().await;
    let steam = Steam::new(Some(schema(true)), Some(user_stats()));
    let (url, server) = percentages_server(PERCENTAGES);
    let provider = provider(
        database.pool().clone(),
        &steam,
        url.clone(),
        Arc::new(AtomicBool::new(false)),
        1_790_000_000_000,
    );
    assert!(provider.supports(&game()));
    let AchievementRefreshResult::Complete(snapshot) =
        provider.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("complete")
    };
    server.join().unwrap();
    assert_eq!(snapshot.definitions.len(), 3);
    let one = &snapshot.definitions[0];
    assert_eq!(one.id, "ACH_ONE");
    assert_eq!(one.display_name, "One");
    assert_eq!(one.description.as_deref(), Some("Do One."));
    assert!(!one.hidden);
    assert_eq!(
        one.icon_url.as_deref(),
        Some(format!("https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/1245620/{ICON}").as_str())
    );
    assert_eq!(
        one.icon_locked_url.as_deref(),
        Some(format!("https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/1245620/{GRAY}").as_str())
    );
    assert_eq!(one.global_percent, Some(61.5));
    assert!(snapshot.definitions[2].hidden);
    assert_eq!(snapshot.definitions[2].global_percent, Some(0.8));

    let states: Vec<_> = snapshot.observations.iter().map(|o| o.state).collect();
    assert_eq!(
        states,
        vec![
            AchievementUnlockState::Unlocked,
            AchievementUnlockState::Locked,
            AchievementUnlockState::Locked
        ]
    );
    assert_eq!(
        snapshot.observations[0].unlocked_at,
        Some(1_788_816_083_000)
    );
    assert_eq!(snapshot.observations[1].progress, Some((20.0, 50.0)));
    assert_eq!(snapshot.observations[2].progress, None);

    // The percentages are kept: the next look (a day later, no server at all) still has them.
    let again = SteamLocalAchievementProvider::with_endpoint(
        database.pool().clone(),
        LocalSteamScanner::new(Some(steam.path().to_path_buf())),
        "english",
        Arc::new(|| Box::pin(async { false })),
        Arc::new(|| 1_790_000_000_000 + 24 * 3_600_000),
        "http://127.0.0.1:9/never".into(),
    )
    .unwrap();
    let AchievementRefreshResult::Complete(second) =
        again.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("complete")
    };
    assert_eq!(second.definitions[1].global_percent, Some(12.25));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_runs_is_never_asked_about_and_a_stale_copy_is_better_than_none() {
    let (_keep, database) = database().await;
    let steam = Steam::new(Some(schema(true)), Some(user_stats()));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/percentages", listener.local_addr().unwrap());
    let running = Arc::new(AtomicBool::new(true));
    // Nothing kept and a game running: no figures, and the server is not contacted.
    let provider_running = provider(
        database.pool().clone(),
        &steam,
        url.clone(),
        running.clone(),
        1_790_000_000_000,
    );
    let AchievementRefreshResult::Complete(snapshot) =
        provider_running.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("complete")
    };
    assert!(snapshot
        .definitions
        .iter()
        .all(|d| d.global_percent.is_none()));
    assert!(
        listener.accept().is_err(),
        "the page was asked for while a game ran"
    );
    // An old copy (older than seven days) is still used while a game runs.
    sqlx::query("INSERT INTO achievement_rarity_cache(app_id,payload_json,fetched_at) VALUES('1245620',?,1)")
        .bind(r#"{"ACH_ONE":40.0,"ACH_TWO":999.0}"#)
        .execute(database.pool())
        .await
        .unwrap();
    let later = 1 + RARITY_TTL_MS + 1000;
    let stale = provider(database.pool().clone(), &steam, url, running, later);
    let AchievementRefreshResult::Complete(snapshot) =
        stale.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("complete")
    };
    assert_eq!(snapshot.definitions[0].global_percent, Some(40.0));
    // An impossible percentage is dropped, not shown.
    assert_eq!(snapshot.definitions[1].global_percent, None);
    assert!(listener.accept().is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_files_say_why_and_missing_progress_is_a_partial_result() {
    let (_keep, database) = database().await;
    let running = Arc::new(AtomicBool::new(true));
    // Steam has not listed the game at all.
    let none = Steam::new(None, None);
    let p = provider(
        database.pool().clone(),
        &none,
        "http://127.0.0.1:9/x".into(),
        running.clone(),
        1,
    );
    let AchievementRefreshResult::Unavailable { reason } =
        p.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("unavailable")
    };
    assert!(reason.contains("Start the game once"));
    // A game Steam lists with no achievements.
    let empty = Steam::new(Some(schema(false)), None);
    let p = provider(
        database.pool().clone(),
        &empty,
        "http://127.0.0.1:9/x".into(),
        running.clone(),
        1,
    );
    let AchievementRefreshResult::Unavailable { reason } =
        p.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("unavailable")
    };
    assert_eq!(reason, "This game has no achievements on Steam.");
    // The list but no saved progress: everything locked, and it says so.
    let no_progress = Steam::new(Some(schema(true)), None);
    let p = provider(
        database.pool().clone(),
        &no_progress,
        "http://127.0.0.1:9/x".into(),
        running,
        1,
    );
    let AchievementRefreshResult::Incomplete { snapshot, reason } =
        p.refresh(&game(), &context()).await.unwrap()
    else {
        panic!("incomplete")
    };
    assert!(reason.contains("has not saved your progress"));
    assert!(snapshot
        .observations
        .iter()
        .all(|o| o.state == AchievementUnlockState::Locked));
    // Not a Steam game, or no Steam: not supported / not available.
    let mut other = game();
    other.sources[0].source_instance_id = "epic-local".into();
    assert!(!p.supports(&other));
}
