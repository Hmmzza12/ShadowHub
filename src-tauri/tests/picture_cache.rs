//! The picture cache: its size, the one-time tidy of pictures the old cache enlarged, "Clear picture
//! cache", and putting back what went missing. The person's own images are never touched, and what is
//! let go comes back by itself.
use shadow_hub_lib::{
    application::{
        picture_cache::{PictureCache, TIDY_TASK},
        steam_art::SteamArtService,
    },
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::Database,
};
use std::{path::PathBuf, sync::Arc};
use tempfile::TempDir;

struct Fixture {
    _temporary: TempDir,
    database: Database,
    cache: ArtworkCache,
    pictures: PictureCache,
    root: PathBuf,
    steam_root: PathBuf,
    steam_art: SteamArtService,
}

fn png(width: u32, height: u32, shade: u8) -> Vec<u8> {
    let image = image::RgbImage::from_pixel(width, height, image::Rgb([shade, 90, 200]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

async fn run(f: &Fixture, sql: &str) {
    sqlx::query(sqlx::AssertSqlSafe(sql.to_owned()))
        .execute(f.database.pool())
        .await
        .unwrap();
}

async fn fixture() -> Fixture {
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
    let cache = ArtworkCache::new(&root).unwrap();
    let steam_root = temporary.path().join("Steam");
    let local = steam_root.clone();
    let steam_art = SteamArtService::new(
        database.pool().clone(),
        cache.clone(),
        Arc::new(move || Some(local.clone())),
        false,
        Arc::new(|| 1_000_000),
    );
    let pictures = PictureCache::new(
        database.pool().clone(),
        cache.clone(),
        Arc::new(|| 2_000_000),
    )
    .with_steam_art(steam_art.clone())
    .without_downloads();
    let f = Fixture {
        _temporary: temporary,
        database,
        cache,
        pictures,
        root,
        steam_root,
        steam_art,
    };
    for sql in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
        "INSERT INTO achievement_providers(id,display_name,provider_kind,updated_at) VALUES('steam-local','Steam','official',1)",
    ] {
        run(&f, sql).await;
    }
    for (id, app) in [
        ("g1", "440"),
        ("g2", "570"),
        ("g3", "620"),
        ("g4", "730"),
        ("g5", ""),
    ] {
        run(&f, &format!("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('{id}','{id}','{id}',1,1)")).await;
        if !app.is_empty() {
            run(&f, &format!("INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-{id}','{id}','steam-main','{app}','owned',1,1)")).await;
        }
    }
    f
}

fn store(f: &Fixture, width: u32, height: u32, shade: u8) -> String {
    f.cache.store_converted(png(width, height, shade)).unwrap()
}

async fn art(
    f: &Fixture,
    game: &str,
    provider: &str,
    kind: &str,
    url: &str,
    path: Option<&str>,
    manual: bool,
) {
    let id = format!("{game}-{provider}-{kind}-{}", path.unwrap_or("none").len());
    let path = path.map_or("NULL".to_owned(), |p| format!("'{p}'"));
    run(f, &format!(
        "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
         VALUES('{id}','{game}','{provider}','{kind}','{url}',{path},'x',1,{},1)",
        u8::from(manual)
    )).await;
}

async fn paths_of(f: &Fixture, game: &str) -> Vec<(String, String, Option<String>)> {
    sqlx::query_as("SELECT provider_id, kind, relative_path FROM artwork_assets WHERE game_id=? ORDER BY provider_id, kind")
        .bind(game)
        .fetch_all(f.database.pool())
        .await
        .unwrap()
}

const AKAMAI: &str =
    "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/440/a.jpg";
const IGDB: &str = "https://images.igdb.com/igdb/image/upload/t_cover_big/abc.jpg";
const GRID: &str = "https://cdn2.steamgriddb.com/grid/abc.png";

/// A library as the old cache left it: every picture 1600 px on its long side.
async fn old_cache(f: &Fixture) -> Vec<(&'static str, String)> {
    let steam_cover = store(f, 1067, 1600, 1);
    let steam_hero = store(f, 1600, 517, 2);
    let steam_logo = store(f, 640, 360, 3);
    let igdb_cover = store(f, 1600, 1600, 4);
    let own = store(f, 1600, 1600, 5);
    let picked = store(f, 1600, 900, 6);
    let shared = store(f, 1600, 1600, 7);
    let orphan = store(f, 1600, 1600, 8);
    let icon = store(f, 1600, 1600, 9);
    let icon_kept = store(f, 1600, 1600, 10);
    art(f, "g1", "steam", "cover", "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/library_600x900_2x.jpg", Some(&steam_cover), false).await;
    art(f, "g1", "steam", "hero", "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/library_hero.jpg", Some(&steam_hero), false).await;
    art(
        f,
        "g1",
        "steam",
        "logo",
        "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/logo.png",
        Some(&steam_logo),
        false,
    )
    .await;
    art(f, "g2", "igdb", "cover", IGDB, Some(&igdb_cover), false).await;
    art(
        f,
        "g3",
        "manual",
        "cover",
        "local://file/mine",
        Some(&own),
        true,
    )
    .await;
    art(f, "g3", "steamgriddb", "hero", GRID, Some(&picked), true).await;
    // One file that an automatic row and a picture of the person's own share.
    art(f, "g4", "steam", "cover", "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/730/library_600x900_2x.jpg", Some(&shared), false).await;
    art(
        f,
        "g5",
        "manual",
        "cover",
        "local://file/also-mine",
        Some(&shared),
        true,
    )
    .await;
    run(f, "INSERT INTO achievement_providers(id,display_name,provider_kind,updated_at) VALUES('local-pack','Pack','local',1)").await;
    run(f, &format!("INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,hidden,icon_url,icon_path,observed_at) VALUES('g1','steam-local','A1','One',0,'{AKAMAI}','{icon}',1)")).await;
    // An icon that came from a file on this PC cannot be fetched again.
    run(f, &format!("INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,hidden,icon_url,icon_path,observed_at) VALUES('g1','local-pack','B1','Two',0,NULL,'{icon_kept}',1)")).await;
    run(f, "INSERT INTO achievement_sync_state(game_id,provider_id,state,completeness,last_attempt_at,last_success_at,updated_at) VALUES('g1','steam-local','completed','complete',5000,5000,5000)").await;
    for game in ["g1", "g2", "g3"] {
        run(f, &format!("INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES('{game}','steam',1)")).await;
    }
    vec![
        ("steam_cover", steam_cover),
        ("steam_hero", steam_hero),
        ("steam_logo", steam_logo),
        ("igdb_cover", igdb_cover),
        ("own", own),
        ("picked", picked),
        ("shared", shared),
        ("orphan", orphan),
        ("icon", icon),
        ("icon_kept", icon_kept),
    ]
}

fn exists(f: &Fixture, relative: &str) -> bool {
    f.cache.exists(relative)
}

#[tokio::test]
async fn the_tidy_lets_go_enlarged_pictures_that_come_back_by_themselves_and_only_those() {
    let f = fixture().await;
    let p: std::collections::HashMap<_, _> = old_cache(&f).await.into_iter().collect();
    let revision_before: i64 =
        sqlx::query_scalar("SELECT library_revision FROM library_meta WHERE singleton=1")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    let before = f.pictures.usage().await.unwrap();
    assert_eq!(before.pictures, 10);
    // The person's own picture, the one picked from a provider, the one shared with it, and the icon from a
    // file are kept; nothing else is.
    assert_eq!(before.kept_pictures, 4);

    let dropped = f
        .pictures
        .tidy_enlarged()
        .await
        .unwrap()
        .expect("first run");
    // The steam cover and hero (long side 1600), the igdb cover and the steam achievement icon.
    assert_eq!(dropped.pictures, 4);
    assert!(dropped.bytes > 0);
    for gone in ["steam_cover", "steam_hero", "igdb_cover", "icon"] {
        assert!(!exists(&f, &p[gone]), "{gone} should be gone");
    }
    for kept in [
        "steam_logo",
        "own",
        "picked",
        "shared",
        "orphan",
        "icon_kept",
    ] {
        assert!(exists(&f, &p[kept]), "{kept} should stay");
    }
    // Rows: the automatic art's rows are removed (their worker fills them), the provider's row waits for a
    // download, the person's own rows are as they were.
    assert_eq!(
        paths_of(&f, "g1").await,
        vec![("steam".into(), "logo".into(), Some(p["steam_logo"].clone()))]
    );
    assert_eq!(
        paths_of(&f, "g2").await,
        vec![("igdb".into(), "cover".into(), None)]
    );
    assert_eq!(
        paths_of(&f, "g3").await,
        vec![
            ("manual".into(), "cover".into(), Some(p["own"].clone())),
            (
                "steamgriddb".into(),
                "hero".into(),
                Some(p["picked"].clone())
            ),
        ]
    );
    assert_eq!(paths_of(&f, "g4").await.len(), 1);
    // The workers ask again at once: the retry delays of the games that lost art are reset, a game that
    // lost nothing is left alone; the achievements of the game that lost an icon are due again.
    let attempts: Vec<String> =
        sqlx::query_scalar("SELECT game_id FROM artwork_attempts ORDER BY game_id")
            .fetch_all(f.database.pool())
            .await
            .unwrap();
    assert_eq!(attempts, vec!["g3".to_owned()]);
    let last: i64 =
        sqlx::query_scalar("SELECT last_attempt_at FROM achievement_sync_state WHERE game_id='g1'")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    assert_eq!(last, 0);
    let icon: (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT icon_path, icon_url FROM achievement_definitions WHERE achievement_id='A1'",
    )
    .fetch_one(f.database.pool())
    .await
    .unwrap();
    assert_eq!(icon.0, None);
    assert_eq!(icon.1.as_deref(), Some(AKAMAI));
    let revision_after: i64 =
        sqlx::query_scalar("SELECT library_revision FROM library_meta WHERE singleton=1")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    assert!(revision_after > revision_before);

    // Smaller than before; run once only.
    let after = f.pictures.usage().await.unwrap();
    assert_eq!(after.pictures, 6);
    assert!(after.bytes < before.bytes);
    assert!(f.pictures.tidy_enlarged().await.unwrap().is_none());
    let done: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM maintenance_done WHERE task=?)")
            .bind(TIDY_TASK)
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    assert!(done);
}

#[tokio::test]
async fn a_picture_the_new_cache_stored_at_its_own_size_is_not_let_go() {
    let f = fixture().await;
    let small = store(&f, 184, 184, 1);
    let medium = store(&f, 1200, 800, 2);
    art(
        &f,
        "g1",
        "steam",
        "icon",
        "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/icon.jpg",
        Some(&small),
        false,
    )
    .await;
    art(&f, "g2", "igdb", "cover", IGDB, Some(&medium), false).await;
    let dropped = f.pictures.tidy_enlarged().await.unwrap().unwrap();
    assert_eq!(dropped.pictures, 0);
    assert!(exists(&f, &small) && exists(&f, &medium));
    assert_eq!(
        paths_of(&f, "g2").await[0].2.as_deref(),
        Some(medium.as_str())
    );
}

#[tokio::test]
async fn clearing_keeps_the_persons_own_images_and_steams_art_comes_back_from_steams_own_cache() {
    let f = fixture().await;
    let p: std::collections::HashMap<_, _> = old_cache(&f).await.into_iter().collect();
    // Steam's own cache has g1's cover and hero (app 440).
    let library = f
        .steam_root
        .join("appcache")
        .join("librarycache")
        .join("440");
    std::fs::create_dir_all(&library).unwrap();
    std::fs::write(library.join("library_600x900_2x.jpg"), png(60, 90, 11)).unwrap();
    std::fs::write(library.join("library_hero.jpg"), png(192, 62, 12)).unwrap();
    std::fs::write(library.join("logo.png"), png(64, 32, 13)).unwrap();
    // A first pass notes that Steam's cache was read for the game (once per session).
    f.steam_art.run_once(false).await.unwrap();

    let cleared = f.pictures.clear().await.unwrap();
    // Everything that comes back by itself, and the file nothing names; not the person's own.
    assert_eq!(cleared.pictures, 6);
    for kept in ["own", "picked", "shared", "icon_kept"] {
        assert!(exists(&f, &p[kept]), "{kept} should stay");
    }
    let after = f.pictures.usage().await.unwrap();
    assert_eq!((after.pictures, after.kept_pictures), (4, 4));
    // The person's own rows are untouched.
    assert_eq!(paths_of(&f, "g3").await.len(), 2);
    assert!(paths_of(&f, "g3").await.iter().all(|row| row.2.is_some()));

    // Steam's art is read from Steam's own cache again, without waiting a week or a restart.
    f.steam_art.run_once(false).await.unwrap();
    let kinds: Vec<String> = sqlx::query_scalar(
        "SELECT kind FROM artwork_assets WHERE game_id='g1' AND selected=1 AND relative_path IS NOT NULL ORDER BY kind",
    )
    .fetch_all(f.database.pool())
    .await
    .unwrap();
    assert_eq!(kinds, ["cover", "hero", "logo"]);
}

#[tokio::test]
async fn a_row_whose_file_went_missing_is_put_right_and_the_persons_own_rows_are_not_touched() {
    let f = fixture().await;
    let steam = store(&f, 600, 900, 1);
    let provider = store(&f, 600, 900, 2);
    let own = store(&f, 600, 900, 3);
    art(&f, "g1", "steam", "cover", "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/library_600x900_2x.jpg", Some(&steam), false).await;
    art(&f, "g2", "igdb", "cover", IGDB, Some(&provider), false).await;
    art(
        &f,
        "g3",
        "manual",
        "cover",
        "local://file/mine",
        Some(&own),
        true,
    )
    .await;
    run(
        &f,
        "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES('g1','steam',1)",
    )
    .await;
    // The files go (an antivirus, a clean-up, a copied folder).
    for name in [&steam, &provider, &own] {
        std::fs::remove_file(f.root.join(name)).unwrap();
    }
    assert_eq!(f.pictures.repair().await.unwrap(), 0);
    assert!(
        paths_of(&f, "g1").await.is_empty(),
        "the worker fills it again"
    );
    assert_eq!(
        paths_of(&f, "g2").await[0].2,
        None,
        "downloaded again from where it came from"
    );
    assert_eq!(
        paths_of(&f, "g3").await[0].2.as_deref(),
        Some(own.as_str()),
        "the person's own image is never touched"
    );
    let attempts: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM artwork_attempts WHERE game_id='g1'")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    assert_eq!(attempts, 0);
}
