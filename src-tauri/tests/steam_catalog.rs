//! What Steam's public store says about played apps: asked in one request with only app numbers, kept in the
//! database (a game for good, a non-game two months, an unlisted app a week), and a broken answer is a
//! failed question that stores nothing.
use shadow_hub_lib::{
    application::steam_catalog::HttpSteamCatalog, infrastructure::storage::StoragePaths,
    persistence::Database, sources::steam::catalog::SteamCatalog,
};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex,
    },
    thread,
};
use tempfile::TempDir;

const DAY: i64 = 24 * 3_600_000;

/// Answers each request with the next body and remembers the request lines.
fn mock(bodies: Vec<String>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/GetItems", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    thread::spawn(move || {
        for body in bodies {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 8192];
            let read = stream.read(&mut buffer).unwrap_or(0);
            let text = String::from_utf8_lossy(&buffer[..read]).into_owned();
            seen.lock()
                .unwrap()
                .push(text.lines().next().unwrap_or_default().to_owned());
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes());
        }
    });
    (address, requests)
}

async fn database() -> (TempDir, Database) {
    let temporary = TempDir::new().unwrap();
    let root = temporary.path().join("data");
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
    (temporary, database)
}

const ANSWER: &str = r#"{"response":{"store_items":[
  {"id":440,"success":1,"visible":true,"name":"Team Fortress 2","type":0},
  {"id":228980,"success":15,"visible":false,"name":"","appid":0},
  {"id":431960,"success":1,"visible":true,"name":"Wallpaper Engine","type":6}
]}}"#;

#[tokio::test]
async fn the_stores_answers_are_kept_and_asked_again_only_when_they_are_old() {
    let (_keep, database) = database().await;
    let (address, requests) = mock(vec![ANSWER.to_owned()]);
    let now = Arc::new(AtomicI64::new(1_000 * DAY));
    let clock = now.clone();
    let catalog = HttpSteamCatalog::at(
        database.pool().clone(),
        Arc::new(move || clock.load(Ordering::SeqCst)),
        address,
        Some("FR".to_owned()),
    )
    .unwrap();
    let apps = [440, 228980, 431960, 99];
    assert_eq!(catalog.unasked(&apps).await, apps);
    assert!(catalog.games(&apps).await.is_empty());

    catalog.ask(&apps).await.unwrap();
    // One request, with the app numbers and the country only.
    let lines = requests.lock().unwrap().clone();
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains("input_json="), "{}", lines[0]);
    assert!(lines[0].contains("include_basic_info"), "{}", lines[0]);
    assert!(lines[0].contains("FR"), "{}", lines[0]);
    let games = catalog.games(&apps).await;
    assert_eq!(games.len(), 1);
    assert_eq!(games[&440], "Team Fortress 2");
    assert!(catalog.unasked(&apps).await.is_empty());

    // An app the store has no page for is asked about again after a week; a game or a non-game is not.
    now.fetch_add(8 * DAY, Ordering::SeqCst);
    assert_eq!(catalog.unasked(&apps).await, [228980, 99]);
    // A non-game is asked about again after two months.
    now.fetch_add(60 * DAY, Ordering::SeqCst);
    assert_eq!(catalog.unasked(&apps).await, [228980, 431960, 99]);
    // The game stays for good.
    assert_eq!(catalog.games(&apps).await.len(), 1);
}

#[tokio::test]
async fn an_answer_of_another_shape_stores_nothing_and_is_a_failed_question() {
    let (_keep, database) = database().await;
    let (address, _requests) = mock(vec![r#"{"unexpected":true}"#.to_owned()]);
    let catalog =
        HttpSteamCatalog::at(database.pool().clone(), Arc::new(|| 1_000), address, None).unwrap();
    assert!(catalog.ask(&[440]).await.is_err());
    assert_eq!(catalog.unasked(&[440]).await, [440]);
    assert!(catalog.games(&[440]).await.is_empty());
}
