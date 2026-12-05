use shadow_hub_lib::{
    application::media_editor::{MediaEditor, Restored},
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{metadata_snapshot::validate_artwork_source, Database},
};
use std::path::Path;
use tempfile::TempDir;

struct Fixture {
    temporary: TempDir,
    database: Database,
    editor: MediaEditor,
    cache: ArtworkCache,
}

fn picture(path: &Path, width: u32, height: u32, format: image::ImageFormat) {
    image::RgbImage::from_pixel(width, height, image::Rgb([200, 60, 90]))
        .save_with_format(path, format)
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
    sqlx::query("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g','Game','game',1,1)")
        .execute(database.pool())
        .await
        .unwrap();
    let cache = ArtworkCache::new(&root).unwrap();
    let editor = MediaEditor::new(database.pool().clone(), cache.clone());
    Fixture {
        temporary,
        database,
        editor,
        cache,
    }
}

/// A supplied image for `kind`, selected the way a provider selects it.
async fn supplied(f: &Fixture, kind: &str, provider: &str) -> String {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(30, 45, image::Rgb([10, 20, 30]))
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    let relative = f.cache.store_bytes(bytes.get_ref()).unwrap();
    sqlx::query(
        "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
         VALUES(?,'g',?,?,'https://cdn1.epicgames.com/a.jpg',?,'Epic Games Launcher',1,0,5)",
    )
    .bind(format!("{provider}-{kind}"))
    .bind(provider)
    .bind(kind)
    .bind(&relative)
    .execute(f.database.pool())
    .await
    .unwrap();
    relative
}

async fn rows(f: &Fixture, kind: &str) -> Vec<(String, bool, bool)> {
    sqlx::query_as(
        "SELECT provider_id, selected, manual FROM artwork_assets WHERE game_id='g' AND kind=? ORDER BY updated_at, id",
    )
    .bind(kind)
    .fetch_all(f.database.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn an_own_image_takes_over_and_back_to_automatic_restores_the_supplied_one() {
    let f = fixture().await;
    supplied(&f, "cover", "epic").await;
    let file = f.temporary.path().join("mine.jpg");
    picture(&file, 400, 600, image::ImageFormat::Jpeg);
    f.editor.set_from_file("g", "cover", &file).await.unwrap();
    let after = rows(&f, "cover").await;
    assert_eq!(after.len(), 2);
    assert_eq!(after.iter().filter(|r| r.1).count(), 1, "one selected");
    let selected = after.iter().find(|r| r.1).unwrap();
    assert_eq!((selected.0.as_str(), selected.2), ("manual", true));
    // The record is a valid one for library snapshots.
    let url: String =
        sqlx::query_scalar("SELECT source_url FROM artwork_assets WHERE provider_id='manual'")
            .fetch_one(f.database.pool())
            .await
            .unwrap();
    assert!(validate_artwork_source(&url).is_ok(), "{url}");
    // Other kinds are untouched.
    assert!(rows(&f, "hero").await.is_empty());
    // Back to automatic: the person's image is gone and the supplied one is in use again.
    assert_eq!(
        f.editor.reset("g", "cover").await.unwrap(),
        Restored::Supplied
    );
    let reset = rows(&f, "cover").await;
    assert_eq!(reset, vec![("epic".to_owned(), true, false)]);
}

#[tokio::test]
async fn resetting_with_nothing_supplied_shows_the_generated_tile_and_lets_providers_look_again() {
    let f = fixture().await;
    sqlx::query(
        "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES('g','steam',1)",
    )
    .execute(f.database.pool())
    .await
    .unwrap();
    let file = f.temporary.path().join("mine.png");
    picture(&file, 300, 450, image::ImageFormat::Png);
    f.editor.set_from_file("g", "logo", &file).await.unwrap();
    assert_eq!(
        f.editor.reset("g", "logo").await.unwrap(),
        Restored::Generated
    );
    assert!(rows(&f, "logo").await.is_empty());
    let attempts: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM artwork_attempts")
        .fetch_one(f.database.pool())
        .await
        .unwrap();
    assert_eq!(attempts, 0);
}

#[tokio::test]
async fn refuses_unusable_files_kinds_and_games_and_keeps_only_a_few_own_images() {
    let f = fixture().await;
    let text = f.temporary.path().join("notes.png");
    std::fs::write(&text, b"not an image").unwrap();
    assert!(f.editor.set_from_file("g", "cover", &text).await.is_err());
    assert!(f
        .editor
        .set_from_file("g", "cover", &f.temporary.path().join("missing.png"))
        .await
        .is_err());
    let ok = f.temporary.path().join("ok.png");
    picture(&ok, 60, 90, image::ImageFormat::Png);
    assert!(f
        .editor
        .set_from_file("g", "screenshot", &ok)
        .await
        .is_err());
    assert!(f
        .editor
        .set_from_file("nobody", "cover", &ok)
        .await
        .is_err());
    assert!(f.editor.reset("g", "wallpaper").await.is_err());
    // Different images, one after another: at most five of the person's own are kept per kind.
    for n in 0..8u32 {
        let file = f.temporary.path().join(format!("p{n}.png"));
        picture(&file, 60 + n, 90, image::ImageFormat::Png);
        f.editor.set_from_file("g", "hero", &file).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    }
    let own = rows(&f, "hero").await;
    assert_eq!(own.len(), 5);
    assert_eq!(own.iter().filter(|r| r.1).count(), 1);
}
