//! The person's profile (round 2, part 3): a name of 1 to 32 characters, a round picture, a banner, up to
//! three pinned games and real numbers. Local to this PC; the person's own images survive "Clear picture
//! cache"; a merge of two games keeps the pins.
use shadow_hub_lib::{
    application::{
        picture_cache::PictureCache, profile_service::ProfileService, stats_service::StatsService,
        steam_art::SteamArtService,
    },
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{identity::IdentityStore, Database},
};
use std::{path::PathBuf, sync::Arc};
use tempfile::TempDir;

const HOUR: i64 = 3_600_000;

struct Fixture {
    _temporary: TempDir,
    database: Database,
    cache: ArtworkCache,
    profile: ProfileService,
    steam_root: PathBuf,
}

fn png(width: u32, height: u32, shade: u8) -> Vec<u8> {
    let image = image::RgbImage::from_pixel(width, height, image::Rgb([shade, 60, 160]));
    let mut bytes = std::io::Cursor::new(Vec::new());
    image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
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
    let stats = StatsService::new(database.pool().clone(), Arc::new(|| 5_000_000_000), root);
    let profile = ProfileService::new(
        database.pool().clone(),
        cache.clone(),
        stats,
        Arc::new(|| 7),
    );
    Fixture {
        steam_root: temporary.path().join("Steam"),
        _temporary: temporary,
        database,
        cache,
        profile,
    }
}

async fn run(f: &Fixture, sql: &str) {
    sqlx::query(sqlx::AssertSqlSafe(sql.to_owned()))
        .execute(f.database.pool())
        .await
        .unwrap();
}

async fn game(f: &Fixture, id: &str, title: &str, app: Option<&str>) {
    run(f, &format!("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('{id}','{title}','{}',1,1)", title.to_lowercase())).await;
    if let Some(app) = app {
        run(f, &format!("INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-{id}','{id}','steam-main','{app}','owned',1,1)")).await;
    }
}

async fn art(f: &Fixture, game: &str, provider: &str, kind: &str, shade: u8) -> String {
    let path = f.cache.store_converted(png(60, 90, shade)).unwrap();
    let id = format!("{game}-{kind}");
    run(f, &format!(
        "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
         VALUES('{id}','{game}','{provider}','{kind}','https://shared.cloudflare.steamstatic.com/{id}',\
         '{path}','x',1,0,1)"
    )).await;
    id
}

async fn base(f: &Fixture) {
    run(f, "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)").await;
}

#[tokio::test]
async fn a_name_is_one_to_thirty_two_characters_and_none_goes_back_to_this_pc() {
    let f = fixture().await;
    let view = f.profile.view().await.unwrap();
    assert_eq!(view.name, None);
    assert_eq!(view.avatar.kind, "initials");
    assert_eq!(view.banner.kind, "none");
    assert!(view.showcase.is_empty());

    let named = f.profile.set_name(Some("  Shadow  ".into())).await.unwrap();
    assert_eq!(named.name.as_deref(), Some("Shadow"));
    // 32 characters fit (counted as characters, not bytes); 33 do not; control characters never.
    let thirty_two: String = "é".repeat(32);
    assert_eq!(
        f.profile
            .set_name(Some(thirty_two.clone()))
            .await
            .unwrap()
            .name,
        Some(thirty_two)
    );
    assert!(f.profile.set_name(Some("x".repeat(33))).await.is_err());
    assert!(f.profile.set_name(Some("a\nb".into())).await.is_err());
    assert_eq!(
        f.profile
            .view()
            .await
            .unwrap()
            .name
            .unwrap()
            .chars()
            .count(),
        32
    );
    // Nothing, or only spaces, is no name.
    assert_eq!(
        f.profile.set_name(Some("   ".into())).await.unwrap().name,
        None
    );
}

#[tokio::test]
async fn the_picture_is_an_initial_on_a_theme_colour_an_image_file_or_a_games_icon_or_cover() {
    let f = fixture().await;
    base(&f).await;
    game(&f, "g1", "One", Some("440")).await;
    game(&f, "g2", "Two", Some("570")).await;
    let cover = art(&f, "g1", "steam", "cover", 1).await;
    let icon = art(&f, "g1", "steam", "icon", 2).await;

    // A colour of the theme, by name; nothing else.
    let view = f
        .profile
        .set_avatar("initials", None, "saves")
        .await
        .unwrap();
    assert_eq!(
        (view.avatar.kind.as_str(), view.avatar.color.as_str()),
        ("initials", "saves")
    );
    assert!(f
        .profile
        .set_avatar("initials", None, "#ff0000")
        .await
        .is_err());
    // An image needs a file first.
    assert!(f.profile.set_avatar("image", None, "accent").await.is_err());
    let picked = f
        .profile
        .set_image("avatar", png(300, 200, 3))
        .await
        .unwrap();
    assert_eq!(picked.avatar.kind, "image");
    assert!(picked.avatar.version > view.avatar.version);
    assert!(!f.profile.image_bytes("avatar").await.unwrap().is_empty());
    // The colour can still change while the image stays.
    let recoloured = f
        .profile
        .set_avatar("image", None, "warning")
        .await
        .unwrap();
    assert_eq!(
        (
            recoloured.avatar.kind.as_str(),
            recoloured.avatar.color.as_str()
        ),
        ("image", "warning")
    );

    // A game's cover or icon: a live reference to the library's own art.
    let by_cover = f
        .profile
        .set_avatar("game_cover", Some("g1".into()), "accent")
        .await
        .unwrap();
    assert_eq!(by_cover.avatar.art_id.as_deref(), Some(cover.as_str()));
    let by_icon = f
        .profile
        .set_avatar("game_icon", Some("g1".into()), "accent")
        .await
        .unwrap();
    assert_eq!(by_icon.avatar.art_id.as_deref(), Some(icon.as_str()));
    // A game with no such picture, or not in the library, is refused with a reason.
    let missing = f
        .profile
        .set_avatar("game_icon", Some("g2".into()), "accent")
        .await
        .unwrap_err();
    assert!(missing.contains("no icon"), "{missing}");
    assert!(f
        .profile
        .set_avatar("game_cover", Some("nope".into()), "accent")
        .await
        .is_err());
    // Back to the initial: the game and the image are let go.
    let back = f
        .profile
        .set_avatar("initials", None, "accent")
        .await
        .unwrap();
    assert!(back.avatar.art_id.is_none() && back.avatar.game_id.is_none());
    assert!(f.profile.image_bytes("avatar").await.is_err());
}

#[tokio::test]
async fn the_banner_is_none_a_games_background_or_an_image_file() {
    let f = fixture().await;
    base(&f).await;
    game(&f, "g1", "One", Some("440")).await;
    game(&f, "g2", "Two", Some("570")).await;
    let hero = art(&f, "g1", "steam", "hero", 4).await;
    let by_game = f
        .profile
        .set_banner("game", Some("g1".into()))
        .await
        .unwrap();
    assert_eq!(by_game.banner.art_id.as_deref(), Some(hero.as_str()));
    assert!(
        f.profile
            .set_banner("game", Some("g2".into()))
            .await
            .is_err(),
        "no background yet"
    );
    assert!(f.profile.set_banner("image", None).await.is_err());
    let by_file = f
        .profile
        .set_image("banner", png(640, 200, 5))
        .await
        .unwrap();
    assert_eq!(by_file.banner.kind, "image");
    assert!(by_file.banner.game_id.is_none());
    assert!(!f.profile.image_bytes("banner").await.unwrap().is_empty());
    let none = f.profile.set_banner("none", None).await.unwrap();
    assert_eq!(none.banner.kind, "none");
    assert!(f.profile.image_bytes("banner").await.is_err());
    // A file that is not a picture is refused by the cache's own check, like a cover.
    assert!(f
        .profile
        .set_image("banner", b"not an image".to_vec())
        .await
        .is_err());
}

#[tokio::test]
async fn the_showcase_pins_up_to_three_games_with_their_hours_and_achievements() {
    let f = fixture().await;
    base(&f).await;
    for (id, title, app) in [
        ("g1", "One", "1"),
        ("g2", "Two", "2"),
        ("g3", "Three", "3"),
        ("g4", "Four", "4"),
    ] {
        game(&f, id, title, Some(app)).await;
    }
    let cover = art(&f, "g1", "steam", "cover", 6).await;
    run(&f, &format!("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('s-g1',{},1,'platform')", 10 * HOUR)).await;
    run(&f, "INSERT INTO achievement_providers(id,display_name,provider_kind,updated_at) VALUES('steam-local','Steam','official',1)").await;
    for (n, state) in [("A", "unlocked"), ("B", "unlocked"), ("C", "locked")] {
        run(&f, &format!("INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,hidden,observed_at) VALUES('g1','steam-local','{n}','{n}',0,1)")).await;
        run(&f, &format!("INSERT INTO achievement_observations(game_id,provider_id,achievement_id,evidence_kind,unlock_state,observed_at) VALUES('g1','steam-local','{n}','official','{state}',1)")).await;
    }

    let view = f
        .profile
        .set_showcase(vec!["g1".into(), "g2".into(), "g1".into()])
        .await
        .unwrap();
    // A game once; the order is the order given.
    assert_eq!(
        view.showcase
            .iter()
            .map(|g| g.game_id.as_str())
            .collect::<Vec<_>>(),
        ["g1", "g2"]
    );
    let first = &view.showcase[0];
    assert_eq!(first.title, "One");
    assert_eq!(first.cover_id.as_deref(), Some(cover.as_str()));
    assert_eq!(first.played_ms, 10 * HOUR);
    assert_eq!(
        (first.achievement_unlocked, first.achievement_total),
        (2, 3)
    );
    // A game with no achievements says none, not "0 of 0".
    assert_eq!(
        (
            view.showcase[1].achievement_unlocked,
            view.showcase[1].achievement_total
        ),
        (0, 0)
    );
    assert_eq!(view.showcase[1].played_ms, 0);

    assert!(f
        .profile
        .set_showcase(vec!["g1".into(), "g2".into(), "g3".into(), "g4".into()])
        .await
        .is_err());
    assert!(f
        .profile
        .set_showcase(vec!["missing".into()])
        .await
        .is_err());
    assert_eq!(
        f.profile.view().await.unwrap().showcase.len(),
        2,
        "a refused change changes nothing"
    );
    assert!(f
        .profile
        .set_showcase(vec![])
        .await
        .unwrap()
        .showcase
        .is_empty());
}

#[tokio::test]
async fn the_numbers_are_the_real_ones_hours_games_completed_and_achievements_once_per_game() {
    let f = fixture().await;
    base(&f).await;
    for (id, title, app) in [
        ("a", "Alpha", "1"),
        ("b", "Beta", "2"),
        ("c", "Hidden", "3"),
    ] {
        game(&f, id, title, Some(app)).await;
    }
    // Alpha: Steam says 10 h and no session of ours. Beta: 2 h of our own sessions, Steam says 1 h (not
    // added again). Hidden: 5 h, hidden by the person.
    run(&f, &format!("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('s-a',{},1,'platform')", 10 * HOUR)).await;
    run(&f, &format!("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('s-b',{HOUR},1,'platform')")).await;
    run(&f, &format!("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance) VALUES('s-c',{},1,'platform')", 5 * HOUR)).await;
    run(&f, &format!("INSERT INTO play_sessions(id,game_id,started_at,ended_at,created_at) VALUES('p1','b',1000,{},1000)", 1000 + 2 * HOUR)).await;
    run(&f, "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('a',0,'completed',0,1)").await;
    run(&f, "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('c',0,NULL,1,1)").await;
    // Alpha has achievements from two providers: they count once, from the one it uses (the first
    // official one by name), not both.
    for (provider, name) in [("steam-key", "Steam (key)"), ("steam-local", "Steam")] {
        run(&f, &format!("INSERT INTO achievement_providers(id,display_name,provider_kind,updated_at) VALUES('{provider}','{name}','official',1)")).await;
    }
    for provider in ["steam-key", "steam-local"] {
        for n in ["A", "B", "C"] {
            run(&f, &format!("INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,hidden,observed_at) VALUES('a','{provider}','{n}','{n}',0,1)")).await;
            run(&f, &format!("INSERT INTO achievement_observations(game_id,provider_id,achievement_id,evidence_kind,unlock_state,observed_at) VALUES('a','{provider}','{n}','official','unlocked',1)")).await;
        }
    }
    // The hidden game's achievements are not counted.
    run(&f, "INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,hidden,observed_at) VALUES('c','steam-local','Z','Z',0,1)").await;
    run(&f, "INSERT INTO achievement_observations(game_id,provider_id,achievement_id,evidence_kind,unlock_state,observed_at) VALUES('c','steam-local','Z','official','unlocked',1)").await;

    let stats = f.profile.view().await.unwrap().stats;
    // 10 h (Steam only) + 2 h (ours; Steam's 1 h is inside it) + 5 h = 17 h, each game once.
    assert_eq!(stats.hours_ms, 17 * HOUR);
    assert_eq!(
        stats.games, 2,
        "a hidden game is not in the library's count"
    );
    assert_eq!(stats.completed, 1);
    assert_eq!(
        stats.achievements_unlocked, 3,
        "once per game, from one provider"
    );
}

#[tokio::test]
async fn clearing_the_picture_cache_keeps_the_avatar_and_banner_files_and_a_games_art_comes_back() {
    let f = fixture().await;
    base(&f).await;
    game(&f, "g1", "One", Some("440")).await;
    // Steam's own cache has the game's cover and background.
    let library = f
        .steam_root
        .join("appcache")
        .join("librarycache")
        .join("440");
    std::fs::create_dir_all(&library).unwrap();
    std::fs::write(library.join("library_600x900_2x.jpg"), png(60, 90, 11)).unwrap();
    std::fs::write(library.join("library_hero.jpg"), png(192, 62, 12)).unwrap();
    let local = f.steam_root.clone();
    let steam_art = SteamArtService::new(
        f.database.pool().clone(),
        f.cache.clone(),
        Arc::new(move || Some(local.clone())),
        false,
        Arc::new(|| 1_000_000),
    );
    steam_art.run_once(false).await.unwrap();
    let pictures = PictureCache::new(
        f.database.pool().clone(),
        f.cache.clone(),
        Arc::new(|| 2_000_000),
    )
    .with_steam_art(steam_art.clone())
    .without_downloads();

    // The avatar is the game's cover, the banner an image file the person chose.
    let view = f
        .profile
        .set_avatar("game_cover", Some("g1".into()), "accent")
        .await
        .unwrap();
    assert!(view.avatar.art_id.is_some());
    f.profile
        .set_image("banner", png(640, 200, 21))
        .await
        .unwrap();
    let banner_file: String = sqlx::query_scalar("SELECT banner_image FROM user_profile")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    // A file the person chose is never part of what is cleared.
    let cleared = pictures.clear().await.unwrap();
    assert_eq!(
        cleared.pictures, 2,
        "the game's cover and background, not the banner file"
    );
    assert!(f.cache.exists(&banner_file));
    assert!(!f.profile.image_bytes("banner").await.unwrap().is_empty());
    // The game's art is gone for now, and comes back from Steam's own cache by itself.
    assert!(f.profile.view().await.unwrap().avatar.art_id.is_none());
    steam_art.run_once(false).await.unwrap();
    let back = f.profile.view().await.unwrap();
    assert!(
        back.avatar.art_id.is_some(),
        "the avatar follows the game's art again"
    );
    assert_eq!(back.avatar.game_id.as_deref(), Some("g1"));
    // The usage line names the file as the person's own.
    let usage = pictures.usage().await.unwrap();
    assert!(usage.kept_pictures >= 1);
}

#[tokio::test]
async fn a_merge_of_two_games_keeps_the_pins_and_the_games_chosen_for_the_picture() {
    let f = fixture().await;
    base(&f).await;
    game(&f, "a", "Game", Some("1")).await;
    game(&f, "b", "Game", Some("2")).await;
    game(&f, "c", "Other", Some("3")).await;
    art(&f, "b", "steam", "cover", 31).await;
    f.profile
        .set_showcase(vec!["b".into(), "c".into()])
        .await
        .unwrap();
    f.profile
        .set_avatar("game_cover", Some("b".into()), "accent")
        .await
        .unwrap();
    f.profile.set_banner("none", None).await.unwrap();

    let revision: i64 =
        sqlx::query_scalar("SELECT library_revision FROM library_meta WHERE singleton=1")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    let identity = IdentityStore::new(f.database.pool().clone());
    identity
        .merge(vec!["a".into(), "b".into()], revision as u64)
        .await
        .unwrap();
    let view = f.profile.view().await.unwrap();
    // The pinned loser is now the survivor, in the same place; the picture's game followed it.
    assert_eq!(
        view.showcase
            .iter()
            .map(|g| g.game_id.as_str())
            .collect::<Vec<_>>(),
        ["a", "c"]
    );
    assert_eq!(view.avatar.game_id.as_deref(), Some("a"));
}

#[tokio::test]
async fn a_reset_leaves_nothing_chosen_and_the_profile_never_leaves_this_pc() {
    let f = fixture().await;
    base(&f).await;
    game(&f, "g1", "One", Some("1")).await;
    f.profile.set_name(Some("Shadow".into())).await.unwrap();
    f.profile.set_showcase(vec!["g1".into()]).await.unwrap();
    f.profile
        .set_image("avatar", png(64, 64, 41))
        .await
        .unwrap();
    let reset = f.profile.reset().await.unwrap();
    assert_eq!(reset.name, None);
    assert_eq!(
        (reset.avatar.kind.as_str(), reset.banner.kind.as_str()),
        ("initials", "none")
    );
    assert!(reset.showcase.is_empty());

    // Where data leaves the PC or goes into a report, the profile is not named: not in a diagnostics file,
    // the Cloud library, the library snapshot, or the logs of a session.
    for (place, source) in [
        ("diagnostics", include_str!("../src/diagnostics_export.rs")),
        (
            "cloud library",
            include_str!("../src/cloud/library/collect.rs"),
        ),
        (
            "cloud document",
            include_str!("../src/cloud/library/document.rs"),
        ),
        (
            "library snapshot",
            include_str!("../src/persistence/snapshot.rs"),
        ),
    ] {
        assert!(
            !source.contains("user_profile") && !source.contains("profile_showcase"),
            "{place} must not carry the profile"
        );
    }
}

#[tokio::test]
async fn a_bio_is_one_line_of_up_to_120_characters_and_a_reset_clears_it() {
    let f = fixture().await;
    assert_eq!(f.profile.view().await.unwrap().bio, None);
    let set = f
        .profile
        .set_bio(Some("  Plays slowly, finishes rarely.  ".into()))
        .await
        .unwrap();
    assert_eq!(set.bio.as_deref(), Some("Plays slowly, finishes rarely."));
    let longest = "é".repeat(120);
    assert_eq!(
        f.profile.set_bio(Some(longest.clone())).await.unwrap().bio,
        Some(longest)
    );
    assert!(f.profile.set_bio(Some("x".repeat(121))).await.is_err());
    assert!(f.profile.set_bio(Some("two\nlines".into())).await.is_err());
    // Refused changes change nothing; spaces only is no bio.
    assert_eq!(
        f.profile.view().await.unwrap().bio.unwrap().chars().count(),
        120
    );
    assert_eq!(
        f.profile.set_bio(Some("   ".into())).await.unwrap().bio,
        None
    );
    f.profile.set_bio(Some("Back soon".into())).await.unwrap();
    assert_eq!(f.profile.reset().await.unwrap().bio, None);
}

#[tokio::test]
async fn the_rarest_achievements_are_the_three_rarest_the_person_unlocked_from_real_figures() {
    let f = fixture().await;
    base(&f).await;
    game(&f, "a", "Alpha", Some("1")).await;
    game(&f, "b", "Beta", Some("2")).await;
    game(&f, "h", "Hidden", Some("3")).await;
    run(&f, "INSERT INTO achievement_providers(id,display_name,provider_kind,updated_at) VALUES('steam-local','Steam','official',1)").await;
    let icon = f.cache.store_converted(png(40, 40, 51)).unwrap();
    // (game, id, percent, unlocked)
    for (g, id, percent, unlocked) in [
        ("a", "A1", Some(40.0), true),
        ("a", "A2", Some(1.8), true),
        ("a", "A3", Some(0.5), false), // rarer, but not unlocked: not shown
        ("b", "B1", Some(6.4), true),
        ("b", "B2", Some(12.0), true),
        ("b", "B3", None, true),      // no figure: nothing to rank by
        ("h", "H1", Some(0.1), true), // a hidden game is not in the library
    ] {
        let pct = percent.map_or("NULL".to_owned(), |p: f64| p.to_string());
        let path = if id == "A2" {
            format!("'{icon}'")
        } else {
            "NULL".to_owned()
        };
        run(&f, &format!("INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,hidden,icon_path,global_percent,observed_at) VALUES('{g}','steam-local','{id}','Name {id}',0,{path},{pct},1)")).await;
        run(&f, &format!("INSERT INTO achievement_observations(game_id,provider_id,achievement_id,evidence_kind,unlock_state,observed_at) VALUES('{g}','steam-local','{id}','official','{}',1)", if unlocked { "unlocked" } else { "locked" })).await;
    }
    run(&f, "INSERT INTO collection_entries(game_id,favorite,status,hidden,updated_at) VALUES('h',0,NULL,1,1)").await;

    let rarest = f.profile.view().await.unwrap().rarest;
    let shown: Vec<(&str, &str, f64)> = rarest
        .iter()
        .map(|r| (r.name.as_str(), r.game_title.as_str(), r.percent))
        .collect();
    assert_eq!(
        shown,
        [
            ("Name A2", "Alpha", 1.8),
            ("Name B1", "Beta", 6.4),
            ("Name B2", "Beta", 12.0)
        ]
    );
    assert_eq!(rarest[0].icon_path.as_deref(), Some(icon.as_str()));
    assert!(rarest[1].icon_path.is_none());
    // The person corrects one to locked: it leaves the list and the next rarest comes in.
    run(&f, "INSERT INTO achievement_user_corrections(id,game_id,provider_id,achievement_id,unlock_state,reason,created_at) VALUES('c1','a','steam-local','A2','locked','mine',2)").await;
    let after = f.profile.view().await.unwrap().rarest;
    assert_eq!(
        after.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
        ["Name B1", "Name B2", "Name A1"]
    );
    // With nothing unlocked and measured there is nothing to show (the page hides the card).
    let none = fixture().await;
    assert!(none.profile.view().await.unwrap().rarest.is_empty());
}
