use shadow_hub_lib::{
    application::steam_art::{cdn_url, SteamArtService},
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::Database,
};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    },
};
use tempfile::TempDir;

fn image_bytes(format: image::ImageFormat, width: u32, height: u32) -> Vec<u8> {
    let image = image::RgbImage::from_pixel(width, height, image::Rgb([40, 90, 200]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    image.write_to(&mut bytes, format).unwrap();
    bytes.into_inner()
}

fn write(path: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, bytes).unwrap();
}

struct Fixture {
    _temporary: TempDir,
    database: Database,
    service: SteamArtService,
    steam: PathBuf,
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
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-new','New','new',1,1)",
        "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-old','Old','old',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s1','g-new','steam-main','440','owned',1,1)",
        "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s2','g-old','steam-main','570','owned',1,1)",
    ] {
        sqlx::query(statement)
            .execute(database.pool())
            .await
            .unwrap();
    }
    let steam = temporary.path().join("Steam");
    let cache = ArtworkCache::new(&root).unwrap();
    let now = Arc::new(AtomicI64::new(1_000_000));
    let clock = now.clone();
    let steam_root = steam.clone();
    let service = SteamArtService::new(
        database.pool().clone(),
        cache,
        Arc::new(move || Some(steam_root.clone())),
        false,
        Arc::new(move || clock.load(Ordering::SeqCst)),
    );
    Fixture {
        _temporary: temporary,
        database,
        service,
        steam,
        now,
    }
}

async fn selected(f: &Fixture, game: &str) -> Vec<(String, String, bool)> {
    sqlx::query_as(
        "SELECT kind, provider_id, manual FROM artwork_assets WHERE game_id=? AND selected=1 ORDER BY kind",
    )
    .bind(game)
    .fetch_all(f.database.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn steams_local_library_cache_fills_every_kind() {
    let f = fixture().await;
    let cache = f.steam.join("appcache").join("librarycache");
    // Newer layout for 440, older flat names for 570.
    write(
        &cache.join("440").join("library_600x900_2x.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 60, 90),
    );
    write(
        &cache.join("440").join("library_hero.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 192, 62),
    );
    write(
        &cache.join("440").join("logo.png"),
        &image_bytes(image::ImageFormat::Png, 64, 32),
    );
    write(
        &cache
            .join("440")
            .join("0123456789abcdef0123456789abcdef01234567.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 32, 32),
    );
    write(
        &cache.join("570_library_600x900.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 60, 90),
    );
    write(
        &cache.join("570_icon.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 32, 32),
    );

    assert_eq!(f.service.pending().await.unwrap().len(), 2);
    assert_eq!(f.service.run_once(false).await.unwrap(), 6);
    let kinds = |rows: Vec<(String, String, bool)>| {
        rows.into_iter()
            .map(|(kind, provider, manual)| {
                assert_eq!(provider, "steam");
                assert!(!manual);
                kind
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        kinds(selected(&f, "g-new").await),
        ["cover", "hero", "icon", "logo"]
    );
    assert_eq!(kinds(selected(&f, "g-old").await), ["cover", "icon"]);
    // Both were tried; neither is looked at again for a week.
    assert!(f.service.pending().await.unwrap().is_empty());
    f.now.fetch_add(8 * 24 * 3_600_000, Ordering::SeqCst);
    assert_eq!(
        f.service.pending().await.unwrap(),
        [("g-old".to_owned(), "570".to_owned())]
    );
}

#[tokio::test]
async fn a_picked_image_is_never_replaced_and_nothing_runs_during_a_game() {
    let f = fixture().await;
    sqlx::query(
        "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
         VALUES('mine','g-new','steamgriddb','cover','https://cdn2.steamgriddb.com/grid/x.png','ab/cd.png','me',1,1,1)",
    )
    .execute(f.database.pool())
    .await
    .unwrap();
    let cache = f.steam.join("appcache").join("librarycache").join("440");
    write(
        &cache.join("library_600x900.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 60, 90),
    );
    write(
        &cache.join("logo.png"),
        &image_bytes(image::ImageFormat::Png, 64, 32),
    );

    assert_eq!(f.service.run_once(true).await.unwrap(), 0);
    let tried: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM artwork_attempts")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(tried, 0);

    assert_eq!(f.service.fill("g-new", "440").await.unwrap(), 1);
    let rows = selected(&f, "g-new").await;
    assert_eq!(
        rows,
        [
            ("cover".to_owned(), "steamgriddb".to_owned(), true),
            ("logo".to_owned(), "steam".to_owned(), false)
        ]
    );
}

#[test]
fn steams_public_image_addresses() {
    assert_eq!(
        cdn_url("440", "cover").unwrap(),
        "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/440/library_600x900_2x.jpg"
    );
    assert!(cdn_url("440", "hero")
        .unwrap()
        .ends_with("/440/library_hero.jpg"));
    assert!(cdn_url("440", "logo").unwrap().ends_with("/440/logo.png"));
    assert!(cdn_url("440", "screenshot").is_none());
}

#[tokio::test]
async fn the_local_pass_reads_every_cached_game_without_counting_as_a_try() {
    let f = fixture().await;
    let cache = f.steam.join("appcache").join("librarycache");
    write(
        &cache.join("440").join("library_600x900.jpg"),
        &image_bytes(image::ImageFormat::Jpeg, 60, 90),
    );
    assert_eq!(f.service.local_pass().await.unwrap(), 1);
    // No attempt was recorded, so the network pass still looks at both games.
    assert_eq!(f.service.pending().await.unwrap().len(), 2);
    // A second local pass in the same session does not read the same games again.
    assert_eq!(f.service.local_pass().await.unwrap(), 0);
}

#[tokio::test]
async fn games_on_screen_go_first_and_progress_counts_then_resets() {
    let f = fixture().await;
    f.service.prioritize(vec!["g-old".to_owned()]);
    assert_eq!(
        f.service.ordered_pending().await.unwrap()[0],
        ("g-old".to_owned(), "570".to_owned())
    );
    let (_, waiting) = f.service.network_step().await.unwrap();
    assert_eq!(waiting, 0);
    let progress = f.service.progress();
    assert_eq!(
        (progress.done, progress.total, progress.paused),
        (2, 2, false)
    );
    // Nothing left: the counter clears, so the library stops showing it.
    f.service.network_step().await.unwrap();
    assert_eq!(f.service.progress().total, 0);
    // While a game runs nothing is fetched and the library can say it is paused.
    f.now.fetch_add(8 * 24 * 3_600_000, Ordering::SeqCst);
    assert_eq!(f.service.run_once(true).await.unwrap(), 0);
    assert!(f.service.progress().paused);
}

#[test]
fn finds_art_in_the_newest_hashed_cache_layout() {
    use shadow_hub_lib::application::steam_art::local_candidates;
    let temporary = TempDir::new().unwrap();
    let steam = temporary.path();
    let hash = "064f792bf6582163f276aa5a648107830f858d5e";
    let other = "6fa28738ef8cde05390d3f0a9b942185b5763cbd";
    let folder = steam.join("appcache").join("librarycache").join("2651280");
    write(&folder.join(hash).join("library_hero.jpg"), b"hero");
    write(&folder.join(other).join("library_600x900.jpg"), b"cover");
    write(
        &folder.join("5e5e").join("library_600x900.jpg"),
        b"not a hash folder",
    );
    let cover = local_candidates(steam, "2651280", "cover");
    assert!(cover.contains(&folder.join(other).join("library_600x900.jpg")));
    assert!(!cover
        .iter()
        .any(|path| path.to_string_lossy().contains("5e5e")));
    let hero = local_candidates(steam, "2651280", "hero");
    assert!(hero.contains(&folder.join(hash).join("library_hero.jpg")));
    // The flat layouts still come first.
    assert_eq!(cover[0], folder.join("library_600x900_2x.jpg"));
}
