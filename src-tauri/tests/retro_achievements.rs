//! RetroAchievements (Achievements everywhere, part A) against a local fixture server: no network and no
//! real key. Matching by ROM hash and by name, the person's pick winning, unlocks with points and
//! hardcore, and the key never written to the database.
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
};

use shadow_hub_lib::{
    application::achievement_service::AchievementService,
    infrastructure::{
        artwork::ArtworkCache,
        credentials::{CredentialStore, CredentialStoreError, StoredCredential},
        storage::StoragePaths,
    },
    persistence::{achievements::AchievementStore, Database},
    plugins::{AchievementProvider, AchievementProviderRegistry},
    providers::{
        retroachievements::{self as ra, api::RaApi, hash, RetroAchievementsProvider},
        settings::ProviderSettings,
    },
};
use tempfile::TempDir;

const KEY: &str = "SyntheticKey0123456789abcdefABCD";

#[derive(Default)]
struct MemoryKeys(Mutex<BTreeMap<String, (String, String)>>);
impl CredentialStore for MemoryKeys {
    fn load(&self, target: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(target)
            .map(|(u, s)| StoredCredential::new(u, s)))
    }
    fn save(&self, target: &str, c: &StoredCredential) -> Result<(), CredentialStoreError> {
        self.0
            .lock()
            .unwrap()
            .insert(target.into(), (c.username().into(), c.secret().into()));
        Ok(())
    }
    fn remove(&self, target: &str) -> Result<(), CredentialStoreError> {
        self.0.lock().unwrap().remove(target);
        Ok(())
    }
}

/// Answers by endpoint name; records each request line (with its query) for the test to read.
fn fixture(routes: Vec<(&'static str, u16, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/API/", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut buffer = [0; 8192];
            let read = stream.read(&mut buffer).unwrap_or(0);
            let request = String::from_utf8_lossy(&buffer[..read]).into_owned();
            let line = request.lines().next().unwrap_or("").to_owned();
            log.lock().unwrap().push(line.clone());
            let (status, body) = routes
                .iter()
                .find(|(endpoint, ..)| line.contains(endpoint))
                .map(|(_, status, body)| (*status, body.clone()))
                .unwrap_or((404, String::new()));
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (base, seen)
}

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
    (temp, db)
}

/// One emulator game in a ROM folder of `platform`, with its ROM file written.
async fn rom_game(db: &Database, temp: &TempDir, platform: &str, title: &str, rom: &[u8]) {
    let folder = temp.path().join("roms");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("game.bin"), rom).unwrap();
    let dir = folder.display().to_string();
    sqlx::query(
        "INSERT INTO emulator_profiles VALUES('p','Emu',NULL,?,'C:\\Emu\\emu.exe','\"{rom}\"',NULL,'[\"bin\"]',1,1)",
    )
    .bind(platform)
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO rom_sources VALUES('rs','ROMs',?,?,?,'p','[\"bin\"]',1,1,1,1)")
        .bind(&dir)
        .bind(dir.to_lowercase())
        .bind(platform)
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO games VALUES('g',?,?,1,1)")
        .bind(title)
        .bind(title.to_lowercase())
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::raw_sql(
        "INSERT INTO rom_groups VALUES('grp','rs','key','Game',NULL,1,1); \
         INSERT INTO rom_files(id,rom_source_id,rom_group_id,relative_path,normalized_relative_path,file_size,modified_at,last_seen_at) \
           VALUES('f','rs','grp','game.bin','game.bin',1,1,1); \
         INSERT INTO source_instances VALUES('emulation-local','emulation','Emulators',1,1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
           VALUES('gs','g','emulation-local','grp','owned',1,1);",
    )
    .execute(db.pool())
    .await
    .unwrap();
}

async fn service(db: &Database, temp: &TempDir, base: &str, connected: bool) -> AchievementService {
    let keys = Arc::new(MemoryKeys::default());
    let settings = ProviderSettings::new(keys, "test");
    if connected {
        settings
            .save("retroachievements", "SyntheticUser", KEY)
            .unwrap();
    }
    let provider: Arc<dyn AchievementProvider> = Arc::new(RetroAchievementsProvider::new(
        db.pool().clone(),
        settings,
        Arc::new(RaApi::with_base(base).unwrap()),
    ));
    AchievementService::new(
        AchievementStore::new(db.pool().clone()),
        ArtworkCache::new(&temp.path().join("data")).unwrap(),
        Arc::new(AchievementProviderRegistry::new([provider]).unwrap()),
    )
    .await
    .unwrap()
}

fn progress() -> String {
    r#"{"ID":77,"Title":"Synthetic Quest","NumDistinctPlayers":200,"Achievements":{
      "101":{"ID":101,"Title":"First","Description":"Start.","Points":5,"BadgeName":"11111","NumAwarded":150,"DateEarned":"2026-12-01 10:00:00","DateEarnedHardcore":"2026-12-01 10:00:00"},
      "102":{"ID":102,"Title":"Second","Description":"Go on.","Points":10,"BadgeName":"22222","NumAwarded":50,"DateEarned":"2026-12-02 11:30:00"},
      "103":{"ID":103,"Title":"Third","Description":"Finish.","Points":25,"BadgeName":"33333","NumAwarded":10}}}"#
        .into()
}

#[tokio::test]
async fn a_cartridge_game_is_matched_by_its_rom_hash_and_shows_points_and_hardcore() {
    let (temp, db) = database().await;
    // An SNES ROM with a 512-byte copier header: RetroAchievements hashes it without the header.
    let rom: Vec<u8> = (0..8192_u32).map(|i| (i % 249) as u8).collect();
    let mut headed = vec![0xEE; 512];
    headed.extend_from_slice(&rom);
    let expected = hash::hash_bytes(&rom, hash::Method::Whole).unwrap();
    rom_game(&db, &temp, "snes", "Some Other Name", &headed).await;
    let list = format!(
        r#"[{{"Title":"Synthetic Quest","ID":77,"ConsoleID":3,"NumAchievements":3,"Hashes":["{expected}"]}},{{"Title":"Some Other Name","ID":78,"ConsoleID":3,"NumAchievements":1,"Hashes":[]}}]"#
    );
    let (base, seen) = fixture(vec![
        ("API_GetGameList.php", 200, list),
        ("API_GetGameInfoAndUserProgress.php", 200, progress()),
    ]);
    let service = service(&db, &temp, &base, true).await;
    let details = service.refresh("g", None).await.unwrap();
    assert_eq!(details.provider_id.as_deref(), Some("retro-achievements"));
    assert_eq!(details.provider_badge.as_deref(), Some("RA"));
    assert_eq!((details.total, details.unlocked), (3, 2));
    let first = details.items.iter().find(|item| item.id == "101").unwrap();
    assert_eq!(first.points, Some(5));
    assert_eq!(first.hardcore_unlocked_at, Some(1_796_119_200_000));
    let second = details.items.iter().find(|item| item.id == "102").unwrap();
    assert_eq!(
        (second.hardcore_unlocked_at, second.global_percent),
        (None, Some(25.0))
    );
    let (method, id): (String, i64) = sqlx::query_as(
        "SELECT method,ra_game_id FROM retro_achievements_matches WHERE game_id='g'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    // The hash wins over the name, which points at another game.
    assert_eq!((method.as_str(), id), ("hash", 77));
    // Asked for the game list once (cached), then the progress, with the key only in the request.
    let lines = seen.lock().unwrap().clone();
    assert_eq!(
        lines
            .iter()
            .filter(|l| l.contains("API_GetGameList"))
            .count(),
        1
    );
    assert!(lines.iter().all(|line| line.contains(&format!("y={KEY}"))));
    service.refresh("g", None).await.unwrap();
    assert_eq!(
        seen.lock()
            .unwrap()
            .iter()
            .filter(|l| l.contains("API_GetGameList"))
            .count(),
        1
    );
}

#[tokio::test]
async fn a_disc_game_is_matched_by_name_and_the_persons_pick_wins() {
    let (temp, db) = database().await;
    rom_game(
        &db,
        &temp,
        "playstation-2",
        "Synthetic Quest (USA) [Disc 1]",
        b"disc",
    )
    .await;
    let list = r#"[{"Title":"Synthetic Quest","ID":77,"ConsoleID":21,"NumAchievements":3,"Hashes":[]},{"Title":"~Hack~ Synthetic Quest","ID":79,"ConsoleID":21,"NumAchievements":3,"Hashes":[]},{"Title":"Synthetic Quest II","ID":80,"ConsoleID":21,"NumAchievements":3,"Hashes":[]}]"#;
    let (base, seen) = fixture(vec![
        ("API_GetGameList.php", 200, list.into()),
        ("API_GetGameInfoAndUserProgress.php", 200, progress()),
    ]);
    let service = service(&db, &temp, &base, true).await;
    let details = service.refresh("g", None).await.unwrap();
    assert_eq!(details.total, 3);
    let method: String =
        sqlx::query_scalar("SELECT method FROM retro_achievements_matches WHERE game_id='g'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(method, "name");
    // Matching again reads the list kept on this PC, not RetroAchievements.
    sqlx::query("DELETE FROM retro_achievements_matches WHERE game_id='g'")
        .execute(db.pool())
        .await
        .unwrap();
    service.refresh("g", None).await.unwrap();
    let (method, id): (String, i64) = sqlx::query_as(
        "SELECT method,ra_game_id FROM retro_achievements_matches WHERE game_id='g'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!((method.as_str(), id), ("name", 77));
    assert_eq!(
        seen.lock()
            .unwrap()
            .iter()
            .filter(|l| l.contains("API_GetGameList"))
            .count(),
        1
    );
    // The person's pick stays through later reads.
    sqlx::query(
        "UPDATE retro_achievements_matches SET ra_game_id=80,method='user' WHERE game_id='g'",
    )
    .execute(db.pool())
    .await
    .unwrap();
    service.refresh("g", None).await.unwrap();
    let (method, id): (String, i64) = sqlx::query_as(
        "SELECT method,ra_game_id FROM retro_achievements_matches WHERE game_id='g'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!((method.as_str(), id), ("user", 80));
}

#[tokio::test]
async fn a_game_retroachievements_has_no_set_for_says_so_plainly() {
    let (temp, db) = database().await;
    rom_game(
        &db,
        &temp,
        "playstation-2",
        "Ben 10 - Alien Force (Europe)",
        b"disc",
    )
    .await;
    // RetroAchievements' list of PS2 games with achievements doesn't have it.
    let list =
        r#"[{"Title":"Synthetic Quest","ID":77,"ConsoleID":21,"NumAchievements":3,"Hashes":[]}]"#;
    let (base, _) = fixture(vec![("API_GetGameList.php", 200, list.into())]);
    let service = service(&db, &temp, &base, true).await;
    let details = service.refresh("g", None).await.unwrap();
    assert_eq!(details.total, 0);
    assert_eq!(details.message, ra::NO_SET);
    // Nothing is remembered, so a set made later is found at a later read.
    let matches: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM retro_achievements_matches")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(matches, 0);
    // "No RetroAchievements set" from Change match… says the same.
    sqlx::query("INSERT INTO retro_achievements_matches VALUES('g',NULL,NULL,NULL,'none',1)")
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(
        service.refresh("g", None).await.unwrap().message,
        ra::NO_SET
    );
}

#[tokio::test]
async fn a_refused_key_is_reported_without_the_key_and_not_connected_says_so() {
    let (temp, db) = database().await;
    rom_game(&db, &temp, "playstation-2", "Synthetic Quest", b"disc").await;
    let (base, _) = fixture(vec![("API_GetGameList.php", 401, String::new())]);
    let refused = service(&db, &temp, &base, true).await;
    assert!(refused.refresh("g", None).await.is_err());
    let stored: Vec<Option<String>> =
        sqlx::query_scalar("SELECT error_message FROM achievement_sync_state WHERE game_id='g'")
            .fetch_all(db.pool())
            .await
            .unwrap();
    assert!(!stored.is_empty());
    assert!(stored
        .iter()
        .flatten()
        .all(|message| !message.contains(KEY)));

    let not_connected = service(&db, &temp, &base, false).await;
    let details = not_connected.details("g").await.unwrap();
    assert!(details.message.contains("Connect RetroAchievements"));
}

#[derive(Default)]
struct Capture(Vec<shadow_hub_lib::domain::ScanBatch>);

#[async_trait::async_trait]
impl shadow_hub_lib::plugins::ScanSink for Capture {
    async fn send(
        &mut self,
        batch: shadow_hub_lib::domain::ScanBatch,
    ) -> Result<(), shadow_hub_lib::domain::ScanSinkError> {
        self.0.push(batch);
        Ok(())
    }
}

/// One emulator scan, read into the library the way "Scan now" does.
async fn scan(db: &Database, source: &Arc<shadow_hub_lib::sources::emulation::EmulationSource>) {
    use shadow_hub_lib::plugins::LibrarySource;
    let mut capture = Capture::default();
    source
        .scan(
            &shadow_hub_lib::domain::ScanContext::default(),
            &mut capture,
        )
        .await
        .unwrap();
    let library = shadow_hub_lib::persistence::LibraryStore::new(db.pool().clone());
    library
        .register_source(
            source.instance_id(),
            source.source_type_id(),
            source.display_name(),
        )
        .await
        .unwrap();
    for batch in capture.0 {
        library.ingest_batch(batch).await.unwrap();
    }
}

async fn art(db: &Database, game: &str) -> Vec<(String, String, String, bool, bool)> {
    sqlx::query_as(
        "SELECT kind,provider_id,relative_path,selected,manual FROM artwork_assets WHERE game_id=? ORDER BY kind,id",
    )
    .bind(game)
    .fetch_all(db.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn a_persons_own_art_and_facts_survive_two_scans_and_a_retroachievements_read() {
    use shadow_hub_lib::{
        application::media_editor::MediaEditor,
        sources::emulation::{
            EmulationService, EmulationSource, EmulatorProfileInput, RomSourceInput,
        },
    };
    let (temp, db) = database().await;
    let source = Arc::new(EmulationSource::load(db.pool().clone()).await.unwrap());
    let emulation = EmulationService::new(db.pool().clone(), source.clone());
    let emulator = temp.path().join("emu.exe");
    std::fs::write(&emulator, b"synthetic fixture; never executed").unwrap();
    let profile = emulation
        .save_profile(EmulatorProfileInput {
            id: None,
            name: "Synthetic emulator".into(),
            preset_kind: None,
            platform: "playstation-2".into(),
            executable_path: emulator.to_string_lossy().into_owned(),
            argument_template: "\"{rom}\"".into(),
            working_directory: None,
            supported_extensions: vec!["iso".into()],
        })
        .await
        .unwrap();
    let roms = temp.path().join("roms");
    std::fs::create_dir(&roms).unwrap();
    std::fs::write(roms.join("Synthetic Quest (Europe).iso"), b"disc").unwrap();
    emulation
        .save_rom_source(RomSourceInput {
            id: None,
            label: "PS2".into(),
            directory_path: roms.to_string_lossy().into_owned(),
            platform: "playstation-2".into(),
            emulator_profile_id: profile.id.clone(),
            supported_extensions: vec!["iso".into()],
            recursive: true,
            enabled: true,
        })
        .await
        .unwrap();
    scan(&db, &source).await;
    let game: String = sqlx::query_scalar(
        "SELECT game_id FROM game_sources WHERE source_instance_id='emulation-local'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();

    // The person's own cover, background, icon and Wide pick.
    let cache = ArtworkCache::new(&temp.path().join("data")).unwrap();
    let editor = MediaEditor::new(db.pool().clone(), cache.clone());
    for (kind, width, height) in [
        ("cover", 300, 450),
        ("hero", 960, 310),
        ("icon", 64, 64),
        ("wide", 640, 360),
    ] {
        let file = temp.path().join(format!("{kind}.png"));
        image::RgbImage::from_pixel(width, height, image::Rgb([40, 90, 160]))
            .save_with_format(&file, image::ImageFormat::Png)
            .unwrap();
        editor.set_from_file(&game, kind, &file).await.unwrap();
    }
    let picked = art(&db, &game).await;
    let wide: Option<String> = editor.variant(&game, "wide").await.unwrap();
    assert_eq!(picked.len(), 3);
    assert!(picked.iter().all(|row| row.1 == "manual" && row.3 && row.4));
    assert!(wide.is_some());

    // "Scan now" twice: the same game, the same picks.
    scan(&db, &source).await;
    scan(&db, &source).await;
    let again: String = sqlx::query_scalar(
        "SELECT game_id FROM game_sources WHERE source_instance_id='emulation-local'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(again, game);
    assert_eq!(art(&db, &game).await, picked);

    // A RetroAchievements read offers its box art, icon and title screen: every one of those kinds is
    // the person's, so none is fetched and nothing changes.
    let list =
        r#"[{"Title":"Synthetic Quest","ID":77,"ConsoleID":21,"NumAchievements":3,"Hashes":[]}]"#;
    let with_pictures = progress().replacen(
        r#""ID":77,"#,
        r#""ID":77,"ImageBoxArt":"/Images/000001.png","ImageIcon":"/Images/000002.png","ImageTitle":"/Images/000003.png","Genre":"Action, Adventure","Developer":"Synthetic Studio, Inc.","Publisher":"Synthetic Games","Released":"2007-03-13","ReleasedAtGranularity":"day","#,
        1,
    );
    let (base, _) = fixture(vec![
        ("API_GetGameList.php", 200, list.into()),
        ("API_GetGameInfoAndUserProgress.php", 200, with_pictures),
    ]);
    let keys = Arc::new(MemoryKeys::default());
    let settings = ProviderSettings::new(keys, "test");
    settings
        .save("retroachievements", "SyntheticUser", KEY)
        .unwrap();
    let provider: Arc<dyn AchievementProvider> = Arc::new(
        RetroAchievementsProvider::new(
            db.pool().clone(),
            settings,
            Arc::new(RaApi::with_base(&base).unwrap()),
        )
        .with_artwork(cache.clone()),
    );
    let achievements = AchievementService::new(
        AchievementStore::new(db.pool().clone()),
        cache.clone(),
        Arc::new(AchievementProviderRegistry::new([provider]).unwrap()),
    )
    .await
    .unwrap();
    // The person typed the developer themselves; nothing else is known about the game yet.
    sqlx::query("INSERT INTO field_provenance VALUES(?,'developers','user',NULL,NULL,1)")
        .bind(&game)
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO metadata_values VALUES(?,'developers','[\"My own studio\"]')")
        .bind(&game)
        .execute(db.pool())
        .await
        .unwrap();
    // The game page's Refresh reads the game's own source.
    achievements.refresh_own(&game).await.unwrap();
    // Its facts fill what was empty; the person's own developer stays.
    let facts: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT v.field_name,v.value_json,p.provenance_kind FROM metadata_values v \
         JOIN field_provenance p USING(game_id,field_name) WHERE v.game_id=? ORDER BY v.field_name",
    )
    .bind(&game)
    .fetch_all(db.pool())
    .await
    .unwrap();
    assert_eq!(
        facts,
        vec![
            (
                "developers".into(),
                r#"["My own studio"]"#.into(),
                "user".into()
            ),
            (
                "genres".into(),
                r#"["Action","Adventure"]"#.into(),
                "provider".into()
            ),
            (
                "publishers".into(),
                r#"["Synthetic Games"]"#.into(),
                "provider".into()
            ),
            (
                "release_date".into(),
                "1173744000".into(),
                "provider".into()
            ),
        ]
    );
    assert_eq!(achievements.details(&game).await.unwrap().total, 3);
    assert_eq!(art(&db, &game).await, picked);
    assert_eq!(editor.variant(&game, "wide").await.unwrap(), wide);
    scan(&db, &source).await;
    assert_eq!(art(&db, &game).await, picked);
}
