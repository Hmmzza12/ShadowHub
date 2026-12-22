//! "New version available", with a synthetic version file served from this PC (migration 0056).
use shadow_hub_lib::{
    application::version_notice::{Addresses, Checked, NewVersion, VersionNotice},
    infrastructure::storage::StoragePaths,
    persistence::Database,
};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

const HOUR: i64 = 60 * 60 * 1000;

/// A server on this PC that answers with `body` and keeps every request it was sent.
struct Site {
    addresses: Addresses,
    body: Arc<Mutex<String>>,
    requests: Arc<Mutex<Vec<String>>>,
}

impl Site {
    fn new(body: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let file = format!("http://{}/version.json", listener.local_addr().unwrap());
        let body = Arc::new(Mutex::new(body.to_owned()));
        let requests = Arc::new(Mutex::new(vec![]));
        let (answer, seen) = (body.clone(), requests.clone());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut buffer = [0; 4096];
                let size = stream.read(&mut buffer).unwrap_or(0);
                seen.lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&buffer[..size]).into_owned());
                let answer = answer.lock().unwrap().clone();
                if answer == "slow" {
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_secs(20));
                        drop(stream);
                    });
                    continue;
                }
                let status = if answer == "missing" {
                    "404 Not Found"
                } else {
                    "200 OK"
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
                    answer.len()
                );
            }
        });
        Self {
            addresses: Addresses {
                file: file.leak(),
                download: "https://example.com/download",
                whats_new: "https://example.com/whats-new",
            },
            body,
            requests,
        }
    }
    fn answer(&self, body: &str) {
        *self.body.lock().unwrap() = body.to_owned();
    }
    fn asked(&self) -> usize {
        self.requests.lock().unwrap().len()
    }
}

struct Pc {
    _folder: tempfile::TempDir,
    database: Database,
    clock: Arc<AtomicI64>,
}

impl Pc {
    async fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().to_path_buf();
        for part in ["logs", "backups", "temp", "webview"] {
            std::fs::create_dir_all(root.join(part)).unwrap();
        }
        let database = Database::initialize(&StoragePaths {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root,
        })
        .await
        .unwrap();
        Self {
            _folder: folder,
            database,
            clock: Arc::new(AtomicI64::new(1_800_000_000_000)),
        }
    }
    /// The app as each start makes it.
    fn start(&self, version: &str, addresses: Option<Addresses>) -> VersionNotice {
        let clock = self.clock.clone();
        VersionNotice::new(
            self.database.pool().clone(),
            version,
            addresses,
            Arc::new(move || clock.load(Ordering::SeqCst)),
        )
        .unwrap()
    }
    fn wait(&self, ms: i64) {
        self.clock.fetch_add(ms, Ordering::SeqCst);
    }
}

fn told(version: &str, text: &str) -> Option<NewVersion> {
    Some(NewVersion {
        version: version.into(),
        text: text.into(),
    })
}

#[tokio::test]
async fn tells_about_a_newer_version_and_asks_at_most_once_a_day() {
    let site = Site::new(r#"{"version":"0.10.0","text":"Faster <b>covers</b>."}"#);
    let pc = Pc::new().await;
    let app = pc.start("0.9.0", Some(site.addresses));
    let line = told("0.10.0", "Faster <b>covers</b>.");
    assert_eq!(app.notice().await.unwrap(), line);
    // Opened again the same day: still told, not asked again.
    pc.wait(23 * HOUR);
    let app = pc.start("0.9.0", Some(site.addresses));
    assert_eq!(app.notice().await.unwrap(), line);
    assert_eq!(site.asked(), 1);
    pc.wait(HOUR);
    assert_eq!(app.notice().await.unwrap(), line);
    assert_eq!(site.asked(), 2);
    // After the update there is nothing to tell.
    let app = pc.start("0.10.0", Some(site.addresses));
    assert_eq!(app.notice().await.unwrap(), None);
    // The request says nothing about this PC, this version or the library.
    for request in site.requests.lock().unwrap().iter() {
        let request = request.to_lowercase();
        assert!(
            request.starts_with("get /version.json http/1.1\r\n"),
            "{request}"
        );
        assert!(request.contains("user-agent: shadow-hub\r\n"), "{request}");
        for header in [
            "cookie",
            "authorization",
            "referer",
            "accept-language",
            "0.9.0",
        ] {
            assert!(!request.contains(header), "{header}: {request}");
        }
    }
}

#[tokio::test]
async fn a_beta_is_told_about_its_final_version_and_never_about_an_older_one() {
    let site = Site::new(r#"{"version":"0.10.0-beta.10","text":""}"#);
    let pc = Pc::new().await;
    for (mine, expected) in [
        ("0.10.0-beta.9", told("0.10.0-beta.10", "")),
        ("0.10.0-beta.10", None),
        ("0.10.0", None),
        ("0.11.0", None),
    ] {
        pc.wait(24 * HOUR);
        let app = pc.start(mine, Some(site.addresses));
        assert_eq!(app.notice().await.unwrap(), expected, "{mine}");
    }
    site.answer(r#"{"version":"0.10.0","text":"Out now."}"#);
    pc.wait(24 * HOUR);
    let app = pc.start("0.10.0-beta.10", Some(site.addresses));
    assert_eq!(app.notice().await.unwrap(), told("0.10.0", "Out now."));
}

#[tokio::test]
async fn not_now_hides_one_version_until_the_next() {
    let site = Site::new(r#"{"version":"0.10.0","text":"One."}"#);
    let pc = Pc::new().await;
    let app = pc.start("0.9.0", Some(site.addresses));
    assert!(app.notice().await.unwrap().is_some());
    app.hide("0.10.0").await.unwrap();
    assert!(app.hide("not a version").await.is_err());
    pc.wait(24 * HOUR);
    let app = pc.start("0.9.0", Some(site.addresses));
    assert_eq!(app.notice().await.unwrap(), None);
    // Asked for by hand, it is still said.
    assert!(matches!(app.check_now().await.unwrap(), Checked::Newer(v) if v.version == "0.10.0"));
    site.answer(r#"{"version":"0.10.1","text":"Two."}"#);
    pc.wait(24 * HOUR);
    assert_eq!(app.notice().await.unwrap(), told("0.10.1", "Two."));
}

#[tokio::test]
async fn a_bad_file_or_no_answer_is_silent() {
    let site = Site::new("<html>");
    let pc = Pc::new().await;
    let app = pc.start("0.9.0", Some(site.addresses));
    let big = format!(r#"{{"version":"0.10.0","text":"{}"}}"#, "x".repeat(5000));
    for bad in ["<html>", "missing", "", r#"{"version":"soon"}"#, &big] {
        site.answer(bad);
        assert_eq!(app.notice().await.unwrap(), None);
        assert_eq!(app.check_now().await.unwrap(), Checked::Failed);
        pc.wait(24 * HOUR);
    }
    // A server that never answers is left after a few seconds.
    site.answer("slow");
    let begin = std::time::Instant::now();
    assert_eq!(app.notice().await.unwrap(), None);
    assert!(begin.elapsed() < Duration::from_secs(12));
    // Nobody there at all.
    let gone = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let nobody = Addresses {
        file: format!("http://{gone}/version.json").leak(),
        ..site.addresses
    };
    pc.wait(24 * HOUR);
    let app = pc.start("0.9.0", Some(nobody));
    assert_eq!(app.notice().await.unwrap(), None);
    // A good answer afterwards works as usual.
    site.answer(r#"{"version":"0.10.0"}"#);
    let app = pc.start("0.9.0", Some(site.addresses));
    assert_eq!(
        app.check_now().await.unwrap(),
        Checked::Newer(told("0.10.0", "").unwrap())
    );
}

#[tokio::test]
async fn turned_off_or_without_an_address_nothing_is_asked() {
    let site = Site::new(r#"{"version":"0.10.0","text":""}"#);
    let pc = Pc::new().await;
    let app = pc.start("0.9.0", Some(site.addresses));
    let settings = app.settings().await.unwrap();
    assert!(settings.available && settings.enabled, "on by default");
    app.set_enabled(false).await.unwrap();
    assert_eq!(app.notice().await.unwrap(), None);
    assert_eq!(site.asked(), 0);
    // Remembered after a restart; "Check now" still answers.
    let app = pc.start("0.9.0", Some(site.addresses));
    assert!(!app.settings().await.unwrap().enabled);
    assert!(matches!(app.check_now().await.unwrap(), Checked::Newer(_)));
    assert_eq!(app.notice().await.unwrap(), None);
    // A version of the app without an address, or with one that isn't https.
    let plain = Addresses {
        file: "http://example.com/version.json",
        ..site.addresses
    };
    for addresses in [None, Some(plain)] {
        let app = pc.start("0.9.0", addresses);
        app.set_enabled(true).await.unwrap();
        assert!(!app.settings().await.unwrap().available);
        assert_eq!(app.notice().await.unwrap(), None);
        assert_eq!(app.check_now().await.unwrap(), Checked::Failed);
    }
    assert_eq!(site.asked(), 1);
}
