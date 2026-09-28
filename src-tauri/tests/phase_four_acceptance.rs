//! Explicit opt-in synthetic fixture; never reads the user's dataset or credentials.
use shadow_hub_lib::{
    domain::{FieldUpdate, MetadataPatch},
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{metadata::MetadataStore, Database},
};
use std::path::PathBuf;

#[tokio::test]
#[ignore = "creates a fresh isolated 5000-game portable fixture for native visual acceptance"]
async fn prepare_offline_metadata_library() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("phase-four-smoke-{}", uuid::Uuid::new_v4()));
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let paths = StoragePaths {
        root: data.clone(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    let store = MetadataStore(db.pool().clone());
    let cache = ArtworkCache::new(&data).unwrap();
    let game = store
        .add_manual("Aster Vale — Offline Fixture")
        .await
        .unwrap();
    let matched = store
        .choose_match(&game, "igdb", Some("999999999"), true, None)
        .await
        .unwrap();
    let mut patch = MetadataPatch::default();
    for (name,value) in [
        ("summary",serde_json::json!("Synthetic acceptance fixture, not a real game. Explore a quiet valley and restore its observatory. All text and artwork are local test data; no provider request was made.")),
        ("release_date",serde_json::json!(1735689600)),
        ("genres",serde_json::json!(["Adventure","Exploration"])),
        ("developers",serde_json::json!(["Fixture Studio"])),
        ("publishers",serde_json::json!(["Synthetic Publisher"])),
        ("franchises",serde_json::json!(["Acceptance fixtures"])),
        ("metrics",serde_json::json!([{"kind":"rating","provider":"synthetic-fixture","value":84,"scale":100,"observedAt":1},{"kind":"review_count","provider":"synthetic-fixture","value":125,"scale":null,"observedAt":1}])),
        ("completion_times",serde_json::json!({"mainMinutes":480,"extrasMinutes":720,"completionistMinutes":960,"source":"Manual synthetic fixture","observedAt":1})),
        ("controller",serde_json::json!({"level":"full","xinput":true,"dualsense":null,"adaptiveTriggers":null})),
        ("languages",serde_json::json!({"interface":["en-US","fr-FR"],"subtitles":["en-US","fr-FR","ja-JP"],"audio":["en-US"]})),
        ("requirements",serde_json::json!({"minimum":{"os":"Windows 10 64-bit","cpu":"Synthetic CPU requirement","ram":"8 GB","gpu":"Synthetic GPU","storage":"10 GB","originalText":"Fixture minimum; not real hardware requirements."},"recommended":{"os":"Windows 11","ram":"16 GB","originalText":"Fixture recommendation only."}})),
    ] {patch.fields.insert(name.into(),FieldUpdate::Set(value.to_string()));}
    store.apply(&matched, patch).await.unwrap();
    let mut images = Vec::new();
    for variant in 0..4u32 {
        let image = image::ImageBuffer::from_fn(400, 600, |x, y| {
            let ridge = 300 + ((x as f32 / 53.0 + variant as f32).sin() * 65.0) as u32;
            if y > ridge {
                image::Rgb([
                    25 + (variant * 10) as u8,
                    60 + (x / 12) as u8,
                    70 + (y / 12) as u8,
                ])
            } else {
                image::Rgb([
                    150 + (y / 10) as u8,
                    180 + (variant * 10) as u8,
                    185 + (x / 20) as u8,
                ])
            }
        });
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        images.push(cache.store_bytes(bytes.get_ref()).unwrap());
    }
    for (index, kind) in ["cover", "hero", "logo", "icon", "screenshot"]
        .iter()
        .enumerate()
    {
        sqlx::query("INSERT INTO artwork_assets VALUES(?,?,'fixture',?,?,?,'Original synthetic test pattern',1,1,1)").bind(format!("fixture-art-{index}")).bind(&game).bind(kind).bind(format!("https://images.igdb.com/fixture-{index}.png")).bind(&images[index%4]).execute(db.pool()).await.unwrap();
    }
    let mut tx = db.pool().begin().await.unwrap();
    for i in 1..5000 {
        let id = format!("fixture-{i:05}");
        let title = format!("Collection Fixture {i:05}");
        sqlx::query("INSERT INTO games VALUES(?,?,?,?,?)")
            .bind(&id)
            .bind(&title)
            .bind(title.to_lowercase())
            .bind(1)
            .bind(1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO collection_entries VALUES(?,?,'wanted',0,1)")
            .bind(&id)
            .bind(i % 7 == 0)
            .execute(&mut *tx)
            .await
            .unwrap();
        if i < 40 {
            sqlx::query("INSERT INTO artwork_assets VALUES(?,?,'fixture','cover',?,?,'Original synthetic test pattern',1,1,1)").bind(format!("cover-{i}")).bind(&id).bind(format!("https://images.igdb.com/fixture-{i}.png")).bind(&images[i as usize%4]).execute(&mut *tx).await.unwrap();
        }
    }
    tx.commit().await.unwrap();
    db.pool().close().await;
    std::fs::write(
        root.join("portable.txt"),
        "Isolated Phase 4 synthetic offline acceptance",
    )
    .unwrap();
    println!("PHASE_FOUR_SMOKE_ROOT={}", root.display());
}
