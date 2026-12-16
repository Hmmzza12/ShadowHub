//! Round 3C: Wide and Square picks, SteamGridDB credits, artwork preferences, and how they survive a
//! library snapshot and a reset. Synthetic games and a generated picture only; nothing reaches the network.

use shadow_hub_lib::{
    application::media_editor::MediaEditor,
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{metadata_snapshot::MetadataSnapshot, Database},
};
use tempfile::TempDir;

async fn setup() -> (TempDir, Database, MediaEditor, std::path::PathBuf) {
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
    sqlx::raw_sql("INSERT INTO games VALUES('g','Synthetic Game','synthetic game',1,1);")
        .execute(db.pool())
        .await
        .unwrap();
    let editor = MediaEditor::new(db.pool().clone(), ArtworkCache::new(&root).unwrap());
    // A generated landscape picture standing in for a person's own file.
    let picture = temp.path().join("wide.png");
    image::ImageBuffer::from_fn(460, 215, |x, y| {
        image::Rgb([(x % 255) as u8, (y % 255) as u8, 90])
    })
    .save(&picture)
    .unwrap();
    (temp, db, editor, picture)
}

async fn count(db: &Database, sql: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
        .fetch_one(db.pool())
        .await
        .unwrap()
}

#[tokio::test]
async fn the_migration_adds_preferences_with_safe_defaults() {
    let (_temp, db, _editor, _picture) = setup().await;
    let row: (String, bool, bool, bool) = sqlx::query_as(
        "SELECT animated,show_nsfw,show_humor,show_epilepsy FROM artwork_preferences WHERE singleton=1",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(row, ("hover".into(), false, false, false));
    // Only the three animation choices, and only the two new kinds.
    assert!(
        sqlx::query("UPDATE artwork_preferences SET animated='sometimes'")
            .execute(db.pool())
            .await
            .is_err()
    );
    assert!(sqlx::query(
        "INSERT INTO artwork_variants VALUES('g','cover','images/x.png','https://cdn2.steamgriddb.com/x.png','x',1)"
    )
    .execute(db.pool())
    .await
    .is_err());
    assert!(sqlx::query(
        "INSERT INTO artwork_credits VALUES('g','screenshot','steamgriddb',1,NULL,NULL,'https://cdn2.steamgriddb.com/x.png',NULL,1)"
    )
    .execute(db.pool())
    .await
    .is_err());
}

#[tokio::test]
async fn wide_and_square_picks_are_stored_apart_and_reset_to_the_default() {
    let (_temp, db, editor, picture) = setup().await;
    editor.set_from_file("g", "wide", &picture).await.unwrap();
    editor.set_from_file("g", "square", &picture).await.unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM artwork_variants WHERE game_id='g'"
        )
        .await,
        2
    );
    // Nothing went into the four-kind artwork table.
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM artwork_assets WHERE game_id='g'").await,
        0
    );
    assert!(!editor.variant_bytes("g", "wide").await.unwrap().is_empty());
    // A second pick replaces the first.
    editor.set_from_file("g", "wide", &picture).await.unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM artwork_variants WHERE kind='wide'"
        )
        .await,
        1
    );
    // Reset: the default (background or cover) shows again.
    editor.reset("g", "wide").await.unwrap();
    assert!(editor.variant("g", "wide").await.unwrap().is_none());
    assert!(editor.variant_bytes("g", "wide").await.unwrap().is_empty());
    assert!(editor.variant("g", "square").await.unwrap().is_some());
    assert!(editor.variant("g", "screenshot").await.is_err());
}

#[tokio::test]
async fn a_credit_is_kept_with_its_pick_and_cleared_by_another_pick_or_a_reset() {
    let (_temp, db, editor, picture) = setup().await;
    for kind in ["cover", "square"] {
        sqlx::query(
            "INSERT INTO artwork_credits VALUES('g',?,'steamgriddb',4242,'Fixture Artist','76561198000000000','https://cdn2.steamgriddb.com/grid/a.png',NULL,5)",
        )
        .bind(kind)
        .execute(db.pool())
        .await
        .unwrap();
    }
    let credits = editor.credits("g").await.unwrap();
    assert_eq!(credits.len(), 2);
    assert_eq!(credits[0].artist_name.as_deref(), Some("Fixture Artist"));
    assert_eq!(credits[0].image_id, 4242);
    // A file the person picks for the cover has no SteamGridDB credit: the old one goes.
    editor.set_from_file("g", "cover", &picture).await.unwrap();
    let kinds: Vec<_> = editor
        .credits("g")
        .await
        .unwrap()
        .into_iter()
        .map(|c| c.kind)
        .collect();
    assert_eq!(kinds, ["square"]);
    // A reset clears the credit too.
    editor.reset("g", "square").await.unwrap();
    assert!(editor.credits("g").await.unwrap().is_empty());
}

#[tokio::test]
async fn variants_and_credits_survive_a_library_snapshot() {
    let (_temp, db, editor, picture) = setup().await;
    editor.set_from_file("g", "wide", &picture).await.unwrap();
    sqlx::query(
        "INSERT INTO artwork_credits VALUES('g','wide','steamgriddb',7,'Fixture Artist',NULL,'https://cdn2.steamgriddb.com/grid/w.png',NULL,5)",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let mut tx = db.pool().begin().await.unwrap();
    let snapshot = MetadataSnapshot::export(&mut tx).await.unwrap();
    assert_eq!(snapshot.artwork_variants.len(), 1);
    assert_eq!(snapshot.artwork_credits.len(), 1);
    MetadataSnapshot::clear(&mut tx).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM artwork_variants")
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        0
    );
    snapshot.insert(&mut tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM artwork_variants").await, 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM artwork_credits").await, 1);
    // An older snapshot without these lists still reads.
    let json = serde_json::to_value(&snapshot).unwrap();
    let mut older = json.as_object().unwrap().clone();
    older.remove("artworkVariants");
    older.remove("artworkCredits");
    let restored: MetadataSnapshot = serde_json::from_value(older.into()).unwrap();
    assert!(restored.artwork_variants.is_empty() && restored.artwork_credits.is_empty());
}
