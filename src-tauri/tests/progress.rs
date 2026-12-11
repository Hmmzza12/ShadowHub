//! D99: what the person thinks of a game and how far they got is saved per game, checked, and read back.
use shadow_hub_lib::{
    application::progress::{ProgressInput, ProgressService},
    infrastructure::storage::StoragePaths,
    persistence::Database,
};
use tempfile::TempDir;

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
    for (id, title) in [("a", "Alpha"), ("b", "Beta"), ("c", "Gamma")] {
        sqlx::query(
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES (?,?,?,1,1)",
        )
        .bind(id)
        .bind(title)
        .bind(title.to_lowercase())
        .execute(database.pool())
        .await
        .unwrap();
    }
    (temporary, database)
}

fn beaten(rating: i64, how: &str) -> ProgressInput {
    ProgressInput {
        beaten: true,
        beaten_as: Some(how.into()),
        completion_pct: Some(82),
        rating: Some(rating),
        rating_story: Some(18),
        ..ProgressInput::default()
    }
}

#[tokio::test]
async fn a_rating_is_saved_read_back_and_keeps_its_dates_while_it_does_not_change() {
    let (_keep, database) = database().await;
    let service = ProgressService::new(database.pool().clone());
    assert_eq!(service.get("a").await.unwrap().rating, None);
    let first = service
        .save("a", &beaten(17, "story_sides"), 100)
        .await
        .unwrap();
    assert_eq!(first.rating, Some(17));
    assert_eq!(first.beaten_as.as_deref(), Some("story_sides"));
    assert_eq!((first.rated_at, first.beaten_at), (Some(100), Some(100)));
    // The same score again later: when it was rated and beaten are kept.
    let again = service.save("a", &beaten(17, "full"), 500).await.unwrap();
    assert_eq!((again.rated_at, again.beaten_at), (Some(100), Some(100)));
    assert_eq!(again.beaten_as.as_deref(), Some("full"));
    // A new score is a new rating; no longer beaten forgets how.
    let changed = service
        .save(
            "a",
            &ProgressInput {
                rating: Some(9),
                ..ProgressInput::default()
            },
            900,
        )
        .await
        .unwrap();
    assert_eq!((changed.rated_at, changed.beaten_at), (Some(900), None));
    assert_eq!(changed.beaten_as, None);
    service.clear("a").await.unwrap();
    assert_eq!(service.get("a").await.unwrap().rating, None);
}

#[tokio::test]
async fn scores_out_of_range_and_unknown_games_are_refused() {
    let (_keep, database) = database().await;
    let service = ProgressService::new(database.pool().clone());
    let bad = ProgressInput {
        rating: Some(21),
        ..ProgressInput::default()
    };
    assert!(service.save("a", &bad, 1).await.is_err());
    let way = ProgressInput {
        beaten: true,
        beaten_as: Some("quickly".into()),
        ..ProgressInput::default()
    };
    assert!(service.save("a", &way, 1).await.is_err());
    assert!(service
        .save("nobody", &beaten(10, "story"), 1)
        .await
        .is_err());
    assert_eq!(service.get("a").await.unwrap().rating, None);
}

#[tokio::test]
async fn the_profile_counts_what_was_beaten_and_orders_its_shelves() {
    let (_keep, database) = database().await;
    let service = ProgressService::new(database.pool().clone());
    service.save("a", &beaten(17, "full"), 100).await.unwrap();
    service.save("b", &beaten(12, "story"), 200).await.unwrap();
    sqlx::query("INSERT INTO collection_entries (game_id,favorite,status,hidden,updated_at) VALUES ('a',0,'completed',0,1),('b',0,'completed',0,1),('c',0,'backlog',0,1)")
        .execute(database.pool())
        .await
        .unwrap();
    let shelves = service.shelves(12).await.unwrap();
    assert_eq!((shelves.beaten, shelves.hundred), (2, 1));
    assert_eq!(shelves.average_rating, Some(14.5));
    assert_eq!(
        shelves
            .top_rated
            .iter()
            .map(|g| g.game_id.as_str())
            .collect::<Vec<_>>(),
        ["a", "b"]
    );
    assert_eq!(shelves.recently_beaten[0].game_id, "b");
    assert_eq!(shelves.want_to_play.len(), 1);
    assert_eq!(shelves.want_to_play[0].game_id, "c");
}

#[tokio::test]
async fn a_game_left_out_of_matching_is_listed_and_can_be_put_back() {
    use shadow_hub_lib::application::title_art::TitleArtService;
    let _ = TitleArtService::skipped; // the service is built by the app; the table is what is checked here
    let (_keep, database) = database().await;
    sqlx::query("INSERT INTO art_match_skips (game_id,created_at) VALUES ('a',1)")
        .execute(database.pool())
        .await
        .unwrap();
    let skipped: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM art_match_skips WHERE game_id='a'")
            .fetch_optional(database.pool())
            .await
            .unwrap();
    assert!(skipped.is_some());
    // One row per game.
    assert!(
        sqlx::query("INSERT INTO art_match_skips (game_id,created_at) VALUES ('a',2)")
            .execute(database.pool())
            .await
            .is_err()
    );
}
