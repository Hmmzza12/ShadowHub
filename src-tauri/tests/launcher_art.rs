use shadow_hub_lib::{
    application::launcher_art::LauncherArtService,
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{metadata_snapshot::validate_artwork_source, Database},
};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    },
};
use tempfile::TempDir;

fn picture(path: &Path, width: u32, height: u32, format: image::ImageFormat) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_pixel(width, height, image::Rgb([40, 90, 200]))
        .save_with_format(path, format)
        .unwrap();
}

struct Fixture {
    _temporary: TempDir,
    database: Database,
    service: LauncherArtService,
    webcache: PathBuf,
    now: Arc<AtomicI64>,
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
    for statement in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('epic-local','epic','Epic',1,1,1)",
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('gog-local','gog','GOG',1,1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-gog','Witcher','witcher',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-gog2','Other GOG','other',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-epic','Rocket','rocket',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s1','g-gog','gog-local','1207658924','owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s2','g-gog2','gog-local','555','owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s3','g-epic','epic-local','[\"ns\",\"catalog-item\",\"Sugar\"]','owned',1,1)",
    ] {
        sqlx::query(statement)
            .execute(database.pool())
            .await
            .unwrap();
    }
    let webcache = temporary.path().join("Galaxy").join("webcache");
    let folder = webcache.join("777").join("gog").join("1207658924");
    picture(&folder.join("cover.png"), 600, 900, image::ImageFormat::Png);
    picture(
        &folder.join("wide.webp"),
        1920,
        1080,
        image::ImageFormat::WebP,
    );
    picture(&folder.join("icon.png"), 128, 128, image::ImageFormat::Png);
    let cache = ArtworkCache::new(&root).unwrap();
    let now = Arc::new(AtomicI64::new(1_000_000));
    let clock = now.clone();
    let galaxy = webcache.clone();
    let service = LauncherArtService::new(
        database.pool().clone(),
        cache,
        // No Epic catalog on this PC.
        Arc::new(|| None),
        Arc::new(move || Some(galaxy.clone())),
        false,
        Arc::new(move || clock.load(Ordering::SeqCst)),
    );
    Fixture {
        _temporary: temporary,
        database,
        service,
        webcache,
        now,
    }
}

async fn selected(f: &Fixture, game: &str) -> Vec<(String, String, String, bool)> {
    sqlx::query_as(
        "SELECT kind, provider_id, source_url, manual FROM artwork_assets WHERE game_id=? AND selected=1 ORDER BY kind",
    )
    .bind(game)
    .fetch_all(f.database.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn gogs_cached_images_fill_cover_background_and_icon_and_a_game_is_tried_once_a_week() {
    let f = fixture().await;
    assert_eq!(f.service.run_once(false).await.unwrap(), 3);
    let art = selected(&f, "g-gog").await;
    assert_eq!(
        art.iter()
            .map(|a| (a.0.as_str(), a.1.as_str()))
            .collect::<Vec<_>>(),
        [("cover", "gog"), ("hero", "gog"), ("icon", "gog")]
    );
    // The stored source names where it came from and is a valid record for snapshots.
    for (_, _, url, manual) in &art {
        assert!(url.starts_with("local://gog/1207658924/"), "{url}");
        assert!(validate_artwork_source(url).is_ok(), "{url}");
        assert!(!manual);
    }
    // The other GOG game has no cached images and Epic has no catalog: nothing is invented.
    assert!(selected(&f, "g-gog2").await.is_empty());
    assert!(selected(&f, "g-epic").await.is_empty());
    // All three were tried, so a second pass leaves them alone for a week...
    assert!(f.service.pending().await.unwrap().is_empty());
    // ...and looks again after it.
    f.now.fetch_add(8 * 24 * 3_600_000, Ordering::SeqCst);
    assert_eq!(f.service.pending().await.unwrap().len(), 3);
}

#[tokio::test]
async fn nothing_runs_during_a_game_and_a_picked_image_is_never_replaced() {
    let f = fixture().await;
    assert_eq!(f.service.run_once(true).await.unwrap(), 0);
    assert!(selected(&f, "g-gog").await.is_empty());
    // The person chose their own cover first.
    sqlx::query(
        "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
         VALUES('mine','g-gog','manual','cover','local://file/abc','images/x.png','You',1,1,1)",
    )
    .execute(f.database.pool())
    .await
    .unwrap();
    assert_eq!(f.service.run_once(false).await.unwrap(), 2);
    let art = selected(&f, "g-gog").await;
    let cover = art.iter().find(|a| a.0 == "cover").unwrap();
    assert_eq!((cover.1.as_str(), cover.3), ("manual", true));
    assert!(f.webcache.exists());
}

#[test]
fn only_known_source_markers_are_valid_records() {
    for good in [
        "local://file/0b0e8a7e-3d5f-4a1e-9c33-1f2a3b4c5d6e",
        "local://gog/1207658924/cover",
        "https://cdn1.epicgames.com/offer/tall.jpg",
        "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/logo.png",
    ] {
        assert!(validate_artwork_source(good).is_ok(), "{good}");
    }
    for bad in [
        "local://",
        "local://file/",
        "local://file/../../x",
        "local://gog/abc/cover",
        "local://gog/1/banner",
        "local://other/1",
        "file:///C:/x.png",
        "http://cdn1.epicgames.com/a.jpg",
        "https://cdn1.epicgames.com:8443/a.jpg",
        "https://evil.example/a.png",
    ] {
        assert!(validate_artwork_source(bad).is_err(), "{bad}");
    }
}

#[tokio::test]
async fn a_steam_game_without_a_cover_is_asked_about_once_a_week_and_one_with_a_cover_is_left_alone(
) {
    let f = fixture().await;
    for statement in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('s-none','No cover','no cover',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('s-has','Has cover','has cover',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('s-odd','Odd id','odd id',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('a','s-none','steam-main','2272360','owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('b','s-has','steam-main','440','owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('c','s-odd','steam-main','12x','owned',1,1)",
        "INSERT INTO artwork_assets (id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) VALUES('x','s-has','steam','cover','https://shared.akamai.steamstatic.com/a.jpg','a.jpg','Steam',1,0,1)",
    ] {
        sqlx::query(statement).execute(f.database.pool()).await.unwrap();
    }
    let pending = f.service.pending().await.unwrap();
    let steam: Vec<&str> = pending
        .iter()
        .filter(|(_, launcher, _)| launcher == "steam")
        .map(|(game, _, _)| game.as_str())
        .collect();
    // Only the one with no cover and a plain numeric app id.
    assert_eq!(steam, vec!["s-none"]);
    // Without a network pass nothing is filled, but the look is recorded and not repeated at once.
    assert_eq!(
        f.service.fill("s-none", "steam", "2272360").await.unwrap(),
        0
    );
    assert!(f
        .service
        .pending()
        .await
        .unwrap()
        .iter()
        .all(|(game, _, _)| game != "s-none"));
    f.now.fetch_add(8 * 24 * 3_600_000, Ordering::SeqCst);
    assert!(f
        .service
        .pending()
        .await
        .unwrap()
        .iter()
        .any(|(game, _, _)| game == "s-none"));
}
