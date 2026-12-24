//! Round A2, local achievement files: migration 0053's tables and settings, and what the summary the library
//! and profile read counts once a local file's unlocks are added to a game's Steam list. Synthetic files in a
//! temporary folder only; nothing on this PC is read and nothing reaches Steam.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::achievement_service::{AchievementDetails, AchievementService},
    domain::{
        AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult,
        AchievementSnapshot, AchievementUnlockState, Availability, GameIdentity, ProviderError,
        ProviderId,
    },
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{achievements::AchievementStore, Database},
    plugins::{AchievementProvider, AchievementProviderRegistry},
    providers::achievement_files::{places::Roots, settings, AchievementFilesProvider},
};
use tempfile::TempDir;

const T: i64 = 1_700_000_000;

async fn database() -> (TempDir, Database) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("data");
    std::fs::create_dir_all(root.join("backups")).unwrap();
    let paths = StoragePaths {
        root: root.clone(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO games VALUES('steam','Steam Game','steam game',1,1); \
         INSERT INTO games VALUES('other','Other Game','other game',1,1); \
         INSERT INTO source_instances VALUES('steam-main','steam','Steam',1,1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
           VALUES('steam-gs','steam','steam-main','620','owned',1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
           VALUES('other-gs','other','steam-main','730','owned',1,1);",
    )
    .execute(db.pool())
    .await
    .unwrap();
    (temp, db)
}

/// A list whose answer the test sets: Steam's (official), or one that adds to it (local files).
struct Fake {
    id: ProviderId,
    overlay: bool,
    answer: Mutex<AchievementRefreshResult>,
}

impl Fake {
    fn new(id: &str, overlay: bool, answer: AchievementRefreshResult) -> Arc<Self> {
        Arc::new(Self {
            id: ProviderId::new(id),
            overlay,
            answer: Mutex::new(answer),
        })
    }
    fn set(&self, answer: AchievementRefreshResult) {
        *self.answer.lock().unwrap() = answer;
    }
}

#[async_trait]
impl AchievementProvider for Fake {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        self.id.as_str()
    }
    fn kind(&self) -> AchievementProviderKind {
        if self.overlay {
            AchievementProviderKind::Local
        } else {
            AchievementProviderKind::Official
        }
    }
    fn tick_scope(&self) -> &str {
        ""
    }
    fn badge(&self) -> &str {
        if self.overlay {
            "LOCAL"
        } else {
            "STEAM"
        }
    }
    fn overlays_list(&self) -> bool {
        self.overlay
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Availability::Available)
    }
    fn supports(&self, game: &GameIdentity) -> bool {
        game.steam_app.is_some()
    }
    async fn fetch(&self, _: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        Ok(AchievementFetchResult::Unsupported)
    }
    async fn refresh(
        &self,
        _: &GameIdentity,
        _: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        Ok(self.answer.lock().unwrap().clone())
    }
}

fn definition(id: &str, percent: f64) -> AchievementDefinition {
    AchievementDefinition {
        id: id.into(),
        display_name: format!("Achievement {id}"),
        description: None,
        hidden: false,
        icon_url: None,
        icon_locked_url: None,
        global_percent: Some(percent),
    }
}

fn observation(id: &str, unlocked: bool, at: Option<i64>) -> AchievementObservation {
    AchievementObservation {
        id: id.into(),
        state: if unlocked {
            AchievementUnlockState::Unlocked
        } else {
            AchievementUnlockState::Locked
        },
        unlocked_at: at,
        progress: None,
    }
}

fn snapshot(unlocked: &[(&str, Option<i64>)]) -> AchievementRefreshResult {
    let ids = ["A", "B", "C"];
    AchievementRefreshResult::Complete(AchievementSnapshot {
        definitions: vec![
            definition("A", 50.0),
            definition("B", 5.0),
            definition("C", 0.5),
        ],
        observations: ids
            .iter()
            .map(|id| match unlocked.iter().find(|(u, _)| u == id) {
                Some((_, at)) => observation(id, true, *at),
                None => observation(id, false, None),
            })
            .collect(),
        observed_at: 10,
    })
}

async fn service(
    db: &Database,
    temp: &TempDir,
    providers: Vec<Arc<dyn AchievementProvider>>,
) -> AchievementService {
    AchievementService::new(
        AchievementStore::new(db.pool().clone()),
        ArtworkCache::new(&temp.path().join("data")).unwrap(),
        Arc::new(AchievementProviderRegistry::new(providers).unwrap()),
    )
    .await
    .unwrap()
}

async fn summary(db: &Database, game: &str) -> (String, i64, i64, i64) {
    sqlx::query_as(
        "SELECT source,total,unlocked,by_hand FROM achievement_game_summary WHERE game_id=?",
    )
    .bind(game)
    .fetch_one(db.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn migration_0053_tables_hold_their_rules() {
    let (_temp, db) = database().await;
    let pool = db.pool();
    sqlx::query("INSERT INTO achievement_file_settings(singleton,updated_at) VALUES(1,5)")
        .execute(pool)
        .await
        .unwrap();
    let (enabled, last): (bool, Option<i64>) = sqlx::query_as(
        "SELECT enabled,last_read_at FROM achievement_file_settings WHERE singleton=1",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert!(enabled, "on by default");
    assert_eq!(last, None);
    for bad in [
        "INSERT INTO achievement_file_settings(singleton,updated_at) VALUES(2,5)",
        "UPDATE achievement_file_settings SET enabled=2",
        "UPDATE achievement_file_settings SET last_read_at=-1",
        "INSERT INTO achievement_file_folders(path,added_at) VALUES('  ',1)",
        "INSERT INTO achievement_file_folders(path,added_at) VALUES('C:\\x',-1)",
    ] {
        assert!(sqlx::query(bad).execute(pool).await.is_err(), "{bad}");
    }
}

#[tokio::test]
async fn the_switch_folders_and_last_read_are_kept() {
    let (temp, db) = database().await;
    let pool = db.pool();
    let start = settings::load(pool).await.unwrap();
    assert!(start.enabled && start.folders.is_empty() && start.last_read_at.is_none());

    settings::set_enabled(pool, false, 10).await.unwrap();
    settings::note_read(pool, 20).await.unwrap();
    let after = settings::load(pool).await.unwrap();
    assert!(!after.enabled, "a read never turns the switch back on");
    assert_eq!(after.last_read_at, Some(20));

    let folder = temp.path().join("saves");
    std::fs::create_dir_all(&folder).unwrap();
    settings::add_folder(pool, &folder, 30).await.unwrap();
    settings::add_folder(pool, &folder, 31).await.unwrap();
    assert!(settings::add_folder(pool, &temp.path().join("missing"), 32)
        .await
        .is_err());
    assert_eq!(
        settings::load(pool).await.unwrap().folders,
        vec![folder.clone()]
    );
    settings::remove_folder(pool, folder.to_str().unwrap())
        .await
        .unwrap();
    assert!(settings::load(pool).await.unwrap().folders.is_empty());
    // Removing a folder from the list never touches it.
    assert!(folder.is_dir());
}

#[tokio::test]
async fn local_unlocks_fill_the_steam_list_count_once_and_keep_steams_own() {
    let (temp, db) = database().await;
    let steam = Fake::new(
        "steam-local-achievements",
        false,
        snapshot(&[("C", Some(T * 1000))]),
    );
    let files = Fake::new(
        "achievement-files",
        true,
        snapshot(&[("A", Some(T * 1000))]),
    );
    let service = service(&db, &temp, vec![steam, files.clone()]).await;
    // A tick by hand on B before any local file said so; then a file unlocks B (and C) too.
    service.refresh("steam", None).await.unwrap();
    service.tick("steam", "B", true, Some(5_000)).await.unwrap();
    files.set(snapshot(&[("A", Some(T * 1000)), ("B", None), ("C", None)]));
    let details = service.refresh("steam", None).await.unwrap();
    assert_eq!(
        details.provider_id.as_deref(),
        Some("steam-local-achievements")
    );
    let rows: Vec<_> = details
        .items
        .iter()
        .map(|item| {
            (
                item.id.as_str(),
                item.state.as_str(),
                item.badge.as_deref(),
                item.unlocked_at,
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("A", "unlocked", Some("LOCAL"), Some(T * 1000)),
            // The file has no time for B: the tick gives the date, and is not counted by hand.
            ("B", "unlocked", Some("LOCAL"), Some(5_000)),
            // Steam has it: Steam's state, time and tag stay.
            ("C", "unlocked", None, Some(T * 1000)),
        ]
    );
    assert_eq!(details.unlocked, 3);
    assert!(!details.can_correct);
    // The library and profile read this: three unlocked, the tick on B counted once and not by hand.
    assert_eq!(summary(&db, "steam").await, ("official".into(), 3, 3, 0));
    // The tick itself is kept.
    let kept: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM achievement_manual_unlocks WHERE game_id='steam' AND achievement_id='B'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(kept, 1);
}

#[tokio::test]
async fn a_game_only_local_files_know_shows_their_list() {
    let (temp, db) = database().await;
    let steam = Fake::new(
        "steam-local-achievements",
        false,
        AchievementRefreshResult::Complete(AchievementSnapshot {
            definitions: vec![],
            observations: vec![],
            observed_at: 10,
        }),
    );
    let files = Fake::new(
        "achievement-files",
        true,
        snapshot(&[("A", Some(T * 1000))]),
    );
    let service = service(&db, &temp, vec![steam, files]).await;
    let details = service.refresh("steam", None).await.unwrap();
    assert_eq!(details.provider_id.as_deref(), Some("achievement-files"));
    assert_eq!(details.provider_badge.as_deref(), Some("LOCAL"));
    assert_eq!((details.total, details.unlocked), (3, 1));
    assert_eq!(summary(&db, "steam").await, ("local".into(), 3, 1, 0));
}

/// The real provider on synthetic files: two files for one app (an emulator JSON save and an INI file)
/// count an achievement if either has it, at the earliest believable time; names come from the game's
/// Steam list already on this PC (no Cloud in tests). The files are left exactly as they were.
#[tokio::test]
async fn several_files_for_one_game_merge_and_are_never_changed() {
    let (temp, db) = database().await;
    let root = temp.path().join("pc");
    let json_dir = root.join("AppData/Roaming/GSE Saves/620");
    let ini_dir = root.join("Public/Documents/Steam/CODEX/620");
    std::fs::create_dir_all(&json_dir).unwrap();
    std::fs::create_dir_all(&ini_dir).unwrap();
    let json = format!(
        r#"{{"A":{{"earned":true,"earned_time":{}}},"b":{{"earned":true,"earned_time":0}}}}"#,
        T + 100
    );
    let ini = format!(
        "[SteamAchievements]\nCount=2\n[A]\nAchieved=1\nUnlockTime={T}\n[C]\nAchieved=0\nUnlockTime=0\n"
    );
    std::fs::write(json_dir.join("achievements.json"), &json).unwrap();
    std::fs::write(ini_dir.join("achievements.ini"), &ini).unwrap();
    // SAFETY: this test binary reads the variable only in this test.
    std::env::set_var(
        shadow_hub_lib::providers::achievement_files::places::TEST_ROOT_VARIABLE,
        &root,
    );
    let steam = Fake::new("steam-local-achievements", false, snapshot(&[]));
    let files = Arc::new(
        AchievementFilesProvider::new(db.pool().clone(), None)
            .await
            .unwrap(),
    );
    let service = service(&db, &temp, vec![steam, files]).await;
    // The Steam list first, so its names are on this PC.
    service
        .refresh("steam", Some("steam-local-achievements"))
        .await
        .unwrap();
    let details = service.refresh("steam", None).await.unwrap();
    let rows: Vec<_> = details
        .items
        .iter()
        .map(|item| (item.id.as_str(), item.state.as_str(), item.unlocked_at))
        .collect();
    assert_eq!(
        rows,
        [
            ("A", "unlocked", Some(T * 1000)),
            // Matched without regard to case; no believable time.
            ("B", "unlocked", None),
            ("C", "locked", None),
        ]
    );
    assert_eq!(summary(&db, "steam").await.2, 2);
    assert!(settings::load(db.pool())
        .await
        .unwrap()
        .last_read_at
        .is_some());
    assert_eq!(
        std::fs::read_to_string(json_dir.join("achievements.json")).unwrap(),
        json
    );
    assert_eq!(
        std::fs::read_to_string(ini_dir.join("achievements.ini")).unwrap(),
        ini
    );
}

/// "Read now" after a file is gone: its LOCAL unlocks are cleared only when every place it could be in can be
/// looked at. Steam's own unlock and a tick by hand stay through all of it.
#[tokio::test]
async fn a_gone_file_clears_its_unlocks_and_an_unreachable_folder_keeps_them() {
    let (temp, db) = database().await;
    let pc = temp.path().join("pc");
    for dir in [
        "AppData/Roaming",
        "AppData/Local",
        "Documents",
        "Public/Documents",
        "ProgramData",
    ] {
        std::fs::create_dir_all(pc.join(dir)).unwrap();
    }
    let drive = temp.path().join("drive");
    let added = drive.join("saves");
    let file = added.join("620").join("achievements.json");
    let write = || {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!(r#"{{"A":{{"earned":true,"earned_time":{T}}}}}"#),
        )
        .unwrap();
    };
    write();
    settings::add_folder(db.pool(), &added, 1).await.unwrap();
    let steam = Fake::new(
        "steam-local-achievements",
        false,
        snapshot(&[("C", Some(T * 1000))]),
    );
    let files = Arc::new(
        AchievementFilesProvider::with_roots(db.pool().clone(), None, Some(Roots::under(&pc)))
            .await
            .unwrap(),
    );
    let service = service(&db, &temp, vec![steam, files.clone()]).await;
    service
        .refresh("steam", Some("steam-local-achievements"))
        .await
        .unwrap();
    service.tick("steam", "B", true, Some(5_000)).await.unwrap();
    let read = || async {
        for game in files.games_to_read().await {
            service.refresh_overlays(&game).await.unwrap();
        }
        let details = service.details("steam").await.unwrap();
        details
            .items
            .iter()
            .map(|item| (item.id.clone(), item.state.clone(), item.unlocked_at))
            .collect::<Vec<_>>()
    };
    let expect = |a: bool| {
        vec![
            (
                "A".to_owned(),
                if a { "unlocked" } else { "locked" }.to_owned(),
                a.then_some(T * 1000),
            ),
            ("B".to_owned(), "unlocked".to_owned(), Some(5_000)),
            ("C".to_owned(), "unlocked".to_owned(), Some(T * 1000)),
        ]
    };
    assert_eq!(read().await, expect(true));

    // The drive is unplugged: kept, and Settings says that folder isn't there.
    let away = temp.path().join("away");
    std::fs::rename(&drive, &away).unwrap();
    assert_eq!(read().await, expect(true));
    let folder = |view: shadow_hub_lib::providers::achievement_files::FilesSettingsView| {
        view.folders.into_iter().find(|f| f.added).unwrap()
    };
    assert!(!folder(files.settings_view().await.unwrap()).available);

    // Back, but the game's install drive is missing: its file could be there, so it is kept.
    std::fs::rename(&away, &drive).unwrap();
    std::fs::remove_dir_all(added.join("620")).unwrap();
    sqlx::query(
        "INSERT INTO installations(id,game_source_id,location_key,state,install_path,discovered_at,updated_at) \
         VALUES('i1','steam-gs','k','installed',?,1,1)",
    )
    .bind(temp.path().join("gone-drive/games/620").to_string_lossy().into_owned())
    .execute(db.pool())
    .await
    .unwrap();
    assert_eq!(read().await, expect(true));

    // Everything can be looked at and there is no file: cleared.
    std::fs::create_dir_all(temp.path().join("gone-drive/games")).unwrap();
    assert!(folder(files.settings_view().await.unwrap()).available);
    assert_eq!(read().await, expect(false));
    assert_eq!(summary(&db, "steam").await, ("manual".into(), 3, 2, 1));
    // Nothing is left to look at, and a file that comes back counts again.
    assert!(files.games_to_read().await.is_empty());
    write();
    assert_eq!(read().await, expect(true));

    // Removed from the library: neither its file nor its earlier unlocks are looked at, until it is back.
    set_removed(&db, "steam", true).await;
    assert!(files.games_to_read().await.is_empty());
    set_removed(&db, "steam", false).await;
    assert_eq!(files.games_to_read().await, ["steam"]);
}

async fn set_removed(db: &Database, game: &str, removed: bool) {
    let sql = if removed {
        "INSERT INTO removed_games(game_id,removed_at) VALUES(?,1)"
    } else {
        "DELETE FROM removed_games WHERE game_id=?"
    };
    sqlx::query(sql)
        .bind(game)
        .execute(db.pool())
        .await
        .unwrap();
}

#[tokio::test]
async fn the_background_pass_leaves_removed_games_alone() {
    let (temp, db) = database().await;
    let id = "steam-local-achievements";
    let service = service(&db, &temp, vec![Fake::new(id, false, snapshot(&[]))]).await;
    set_removed(&db, "steam", true).await;
    let read = || async {
        sqlx::query_scalar::<_, String>(
            "SELECT DISTINCT game_id FROM achievement_definitions ORDER BY 1",
        )
        .fetch_all(db.pool())
        .await
        .unwrap()
    };
    assert!(
        service
            .refresh_next_steam_game(db.pool(), id, i64::MAX)
            .await
    );
    assert!(
        !service
            .refresh_next_steam_game(db.pool(), id, i64::MAX)
            .await
    );
    assert_eq!(read().await, ["other"]);
    set_removed(&db, "steam", false).await;
    assert!(
        service
            .refresh_next_steam_game(db.pool(), id, i64::MAX)
            .await
    );
    assert_eq!(read().await, ["other", "steam"]);
}

/// A picture in the app's cache, a different one for each shade.
fn picture(cache: &ArtworkCache, shade: u8) -> String {
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(8, 8, image::Rgb([shade; 3])))
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    cache.store_bytes(png.get_ref()).unwrap()
}

fn icon(details: &AchievementDetails, id: &str) -> (Option<String>, Option<String>) {
    let item = details.items.iter().find(|item| item.id == id).unwrap();
    (item.icon_path.clone(), item.icon_locked_path.clone())
}

#[tokio::test]
async fn a_local_or_hand_unlock_shows_the_colour_picture_another_list_already_has() {
    let (temp, db) = database().await;
    let steam = Fake::new("steam-local-achievements", false, snapshot(&[]));
    let files = Fake::new("achievement-files", true, snapshot(&[("A", None)]));
    let service = service(&db, &temp, vec![steam, files]).await;
    service.refresh("steam", None).await.unwrap();
    let store = AchievementStore::new(db.pool().clone());
    let cache = ArtworkCache::new(&temp.path().join("data")).unwrap();
    let (grey, colour) = (picture(&cache, 40), picture(&cache, 200));
    for id in ["A", "B"] {
        for (list, locked, path) in [
            ("steam-local-achievements", true, &grey),
            ("achievement-files", false, &colour),
        ] {
            store
                .set_icon_path("steam", list, id, locked, path)
                .await
                .unwrap();
        }
    }
    // A by a local file, B by hand; the list itself only has the grey pictures.
    let details = service.tick("steam", "B", true, None).await.unwrap();
    assert_eq!(details.unlocked, 2);
    assert_eq!(icon(&details, "A").0, Some(colour.clone()));
    assert_eq!(icon(&details, "B").0, Some(colour));
    assert_eq!(icon(&details, "C"), (None, None));
}

#[tokio::test]
async fn a_saved_list_gets_its_missing_pictures_without_a_refresh() {
    let (temp, db) = database().await;
    let steam = Fake::new("steam-local-achievements", false, snapshot(&[]));
    let seed = ArtworkCache::new(&temp.path().join("data")).unwrap();
    let (a, b) = (picture(&seed, 60), picture(&seed, 220));
    // The cache remembers which address gave which picture, so nothing is downloaded here.
    let folder = "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/620/";
    std::fs::write(
        temp.path().join("data/images/addresses.json"),
        serde_json::json!([[format!("{folder}a.jpg"), a], [format!("{folder}b.jpg"), b]])
            .to_string(),
    )
    .unwrap();
    let service = service(&db, &temp, vec![steam]).await;
    service.refresh("steam", None).await.unwrap();
    // As an earlier version saved it: A has no grey picture, only its folder; B's grey one is stored.
    sqlx::query(
        "UPDATE achievement_definitions SET icon_url=?1||lower(achievement_id)||'.jpg', icon_locked_url=?1, \
         icon_locked_path=CASE achievement_id WHEN 'B' THEN ?2 END WHERE achievement_id IN ('A','B')",
    )
    .bind(folder)
    .bind(&a)
    .execute(db.pool())
    .await
    .unwrap();
    // B is ticked by hand, so it needs its colour picture.
    service.tick("steam", "B", true, None).await.unwrap();
    let mut shown = (None, None);
    for _ in 0..100 {
        let details = service.details("steam").await.unwrap();
        shown = (icon(&details, "A").0, icon(&details, "B").0);
        if shown.0.is_some() && shown.1.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(shown, (Some(a), Some(b)));
}
