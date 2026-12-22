//! The media editor's changes (D55, `LibraryTools.html` H2): a game's cover, background, logo or
//! icon from the person's own image file, and "Back to automatic". Choosing among the images a
//! store or launcher supplied is `choose_artwork`; this adds only what the editor needs beyond it.
//!
//! The person's image replaces what is in use, but the supplied images stay in the list, so
//! resetting simply puts the best supplied image back (or the generated title tile when there is
//! none, and then the automatic providers are allowed to try again).

use crate::{
    application::manual_games::{read_cover, read_cover_bytes},
    infrastructure::artwork::ArtworkCache,
};
use sqlx::SqlitePool;
use std::path::Path;

const KINDS: [&str; 6] = ["cover", "hero", "logo", "icon", "wide", "square"];
/// Kinds kept in `artwork_variants` (the artwork table lists only the first four).
const VARIANTS: [&str; 2] = ["wide", "square"];

/// The largest a picked picture is kept for each kind (width, height): bigger ones are scaled down to
/// fit, smaller ones are kept as they are.
pub fn fit(kind: &str) -> (u32, u32) {
    match kind {
        "cover" => (1200, 1800),
        "wide" => (1920, 1080),
        "square" => (1024, 1024),
        "hero" => (2560, 1440),
        "icon" => (512, 512),
        _ => (1600, 1600),
    }
}

/// A SteamGridDB picture the person picked in the artwork picker (Round 3C).
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SgdbPick {
    pub image_id: u64,
    pub url: String,
    pub thumb: String,
    pub mime: String,
    pub animated: bool,
    pub artist: Option<String>,
    pub artist_id: Option<String>,
}

/// Where a kind's picture came from, for "Art by ... · SteamGridDB".
#[derive(Clone, Debug, serde::Serialize, sqlx::FromRow, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkCredit {
    pub kind: String,
    pub image_id: i64,
    pub artist_name: Option<String>,
    pub original_url: String,
    pub animated_path: Option<String>,
}
/// Own images kept per kind (older ones are dropped so the list never grows without end).
const KEEP_OWN: i64 = 5;

#[derive(Clone)]
pub struct MediaEditor {
    pool: SqlitePool,
    cache: ArtworkCache,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Restored {
    /// A store's or launcher's own image is in use again.
    Supplied,
    /// Nothing was supplied: the generated title tile shows, and the providers will look again.
    Generated,
}

fn db(error: sqlx::Error) -> String {
    // The database's own words name the rule and its columns, never the values: kept in the log so a
    // failed save can be traced.
    tracing::warn!(event = "artwork_save_failed", error = %error, "Artwork could not be saved");
    "The artwork could not be saved.".to_owned()
}

impl MediaEditor {
    pub fn new(pool: SqlitePool, cache: ArtworkCache) -> Self {
        Self { pool, cache }
    }

    fn check(kind: &str) -> Result<(), String> {
        KINDS
            .contains(&kind)
            .then_some(())
            .ok_or_else(|| "That kind of image is not supported.".to_owned())
    }

    /// Uses an image file from this PC for one kind. The file is checked and converted exactly as
    /// a manual game's cover is (PNG, JPEG or WebP, 20 MB at most).
    pub async fn set_from_file(
        &self,
        game_id: &str,
        kind: &str,
        path: &Path,
    ) -> Result<(), String> {
        Self::check(kind)?;
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM games WHERE id=?)")
            .bind(game_id)
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
        if !exists {
            return Err("That game is not in the library.".into());
        }
        let file = path.to_path_buf();
        let bytes = tokio::task::spawn_blocking(move || read_cover(&file))
            .await
            .map_err(|_| "This image could not be opened.".to_owned())??;
        let relative = self.cache.store_converted(bytes)?;
        self.place(game_id, kind, relative, None, "Your image")
            .await
    }

    /// Uses a picture from one of the sources the artwork picker lists (Steam's store, a link on Steam's or
    /// SteamGridDB's own hosts), checked and converted like any other picture, for one kind.
    pub async fn set_from_url(&self, game_id: &str, kind: &str, url: &str) -> Result<(), String> {
        Self::check(kind)?;
        self.game_exists(game_id).await?;
        let relative = self.cache.download_pick(url, fit(kind)).await?;
        let host = reqwest::Url::parse(url)
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned))
            .unwrap_or_default();
        let attribution = if host.ends_with("steamgriddb.com") {
            "SteamGridDB"
        } else if host == "cdn1.epicgames.com" {
            "Epic Games Store"
        } else if host.ends_with(".gog-statics.com") {
            "GOG"
        } else {
            "Steam store"
        };
        self.place(game_id, kind, relative, Some(url), attribution)
            .await
    }

    /// A picture the picker offers, as it would be kept for this kind: the large preview before Apply, and
    /// the reason it cannot be used when it cannot.
    pub async fn preview(&self, kind: &str, url: &str) -> Result<Vec<u8>, String> {
        Self::check(kind)?;
        let relative = self.cache.download_pick(url, fit(kind)).await?;
        self.cache.read(&relative)
    }

    /// Uses a picture the person picked from a web search (or a link to another site): downloaded from the
    /// public internet by the caller, then checked, converted and scaled like any pick. It is kept on this
    /// PC only, like a file the person chose (never synced); the site's name is its attribution.
    pub async fn set_from_web(
        &self,
        game_id: &str,
        kind: &str,
        bytes: Vec<u8>,
        domain: &str,
    ) -> Result<(), String> {
        Self::check(kind)?;
        self.game_exists(game_id).await?;
        let size = fit(kind);
        let cache = self.cache.clone();
        let relative = tokio::task::spawn_blocking(move || {
            cache.store_converted(crate::infrastructure::artwork::convert_pick(&bytes, size)?)
        })
        .await
        .map_err(|_| "This picture could not be opened.".to_owned())??;
        let domain: String = domain
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
            .take(80)
            .collect();
        let attribution = if domain.is_empty() {
            "Web".to_owned()
        } else {
            format!("Web · {domain}")
        };
        self.place(game_id, kind, relative, None, &attribution)
            .await
    }

    /// Uses a picture pasted from the clipboard for one kind: checked and converted like a file.
    pub async fn set_from_bytes(
        &self,
        game_id: &str,
        kind: &str,
        bytes: Vec<u8>,
    ) -> Result<(), String> {
        Self::check(kind)?;
        self.game_exists(game_id).await?;
        let converted = tokio::task::spawn_blocking(move || read_cover_bytes(&bytes))
            .await
            .map_err(|_| "This image could not be opened.".to_owned())??;
        let relative = self.cache.store_converted(converted)?;
        self.place(game_id, kind, relative, None, "Your image")
            .await
    }

    async fn game_exists(&self, game_id: &str) -> Result<(), String> {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM games WHERE id=?)")
            .bind(game_id)
            .fetch_one(&self.pool)
            .await
            .map_err(db)?;
        exists
            .then_some(())
            .ok_or_else(|| "That game is not in the library.".to_owned())
    }

    /// The person's pick for any kind: Wide and Square go to their own table, the rest to the artwork table.
    async fn place(
        &self,
        game_id: &str,
        kind: &str,
        relative: String,
        source: Option<&str>,
        attribution: &str,
    ) -> Result<(), String> {
        if VARIANTS.contains(&kind) {
            self.set_variant(game_id, kind, relative, source, attribution)
                .await
        } else {
            self.adopt(game_id, kind, relative, source, attribution)
                .await
        }
    }

    async fn set_variant(
        &self,
        game_id: &str,
        kind: &str,
        relative: String,
        source: Option<&str>,
        attribution: &str,
    ) -> Result<(), String> {
        let now = crate::persistence::playtime::now_ms().unwrap_or(0);
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("DELETE FROM artwork_credits WHERE game_id=? AND kind=?")
            .bind(game_id)
            .bind(kind)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query(
            "INSERT INTO artwork_variants(game_id,kind,relative_path,source_url,attribution,updated_at) VALUES(?,?,?,?,?,?) \
             ON CONFLICT(game_id,kind) DO UPDATE SET relative_path=excluded.relative_path,source_url=excluded.source_url,attribution=excluded.attribution,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(kind)
        .bind(&relative)
        .bind(
            source
                .map(str::to_owned)
                .unwrap_or_else(|| format!("local://file/{}", uuid::Uuid::new_v4())),
        )
        .bind(attribution)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        bump(&mut tx).await?;
        tx.commit().await.map_err(db)?;
        crate::events::notify("artwork");
        Ok(())
    }

    /// Uses a SteamGridDB picture for a kind. The still picture is converted as always (for a moving one,
    /// SteamGridDB's still preview, else its first frame); a moving original is kept beside it, and the
    /// credit (image, artist, original address) is recorded.
    pub async fn set_from_sgdb(
        &self,
        game_id: &str,
        kind: &str,
        pick: &SgdbPick,
    ) -> Result<(), String> {
        Self::check(kind)?;
        self.game_exists(game_id).await?;
        let validate = |url: &str| {
            crate::persistence::metadata_snapshot::validate_artwork_url(url)
                .map_err(|_| "That picture's address is not on SteamGridDB.".to_owned())
        };
        validate(&pick.url)?;
        validate(&pick.thumb)?;
        if !pick.url.contains("steamgriddb.com") {
            return Err("That picture's address is not on SteamGridDB.".into());
        }
        let moving =
            pick.animated || crate::application::sgdb_browser::is_animated(&pick.mime, &pick.url);
        let (relative, animated_path) = if moving {
            let original = self.cache.download_animated(&pick.url).await?;
            let still = match self.cache.download_for_pick(&pick.thumb).await {
                Ok(still) => still,
                Err(_) => {
                    let (bytes, mime) = self.cache.read_animated(&original)?;
                    if mime == "video/webm" {
                        return Err("No still picture could be made for this animated art.".into());
                    }
                    let cache = self.cache.clone();
                    tokio::task::spawn_blocking(move || cache.store_bytes(&bytes))
                        .await
                        .map_err(|_| "This image could not be opened.".to_owned())??
                }
            };
            (still, Some(original))
        } else {
            (self.cache.download_pick(&pick.url, fit(kind)).await?, None)
        };
        let artist = pick
            .artist
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(|name| name.chars().take(64).collect::<String>());
        let attribution = format!(
            "SteamGridDB{}",
            artist
                .as_deref()
                .map(|name| format!(" · {name}"))
                .unwrap_or_default()
        );
        self.place(game_id, kind, relative, Some(&pick.url), &attribution)
            .await?;
        let artist_id = pick.artist_id.as_deref().filter(|id| {
            !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_digit())
        });
        sqlx::query(
            "INSERT INTO artwork_credits(game_id,kind,source,image_id,artist_name,artist_id,original_url,animated_path,applied_at) \
             VALUES(?,?,'steamgriddb',?,?,?,?,?,?) \
             ON CONFLICT(game_id,kind) DO UPDATE SET image_id=excluded.image_id,artist_name=excluded.artist_name,artist_id=excluded.artist_id, \
             original_url=excluded.original_url,animated_path=excluded.animated_path,applied_at=excluded.applied_at",
        )
        .bind(game_id)
        .bind(kind)
        .bind(i64::try_from(pick.image_id).map_err(|_| "That picture is not valid.".to_owned())?)
        .bind(&artist)
        .bind(artist_id)
        .bind(&pick.url)
        .bind(&animated_path)
        .bind(crate::persistence::playtime::now_ms().unwrap_or(0))
        .execute(&self.pool)
        .await
        .map_err(db)?;
        crate::events::notify("artwork");
        Ok(())
    }

    /// The address of the picture in use for a kind (the one its picker shows as "In use"), when it came from
    /// an address; a file or pasted picture has none.
    pub async fn in_use(&self, game_id: &str, kind: &str) -> Result<Option<String>, String> {
        Self::check(kind)?;
        let sql = if VARIANTS.contains(&kind) {
            "SELECT source_url FROM artwork_variants WHERE game_id=? AND kind=?"
        } else {
            "SELECT source_url FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1"
        };
        let url: Option<String> = sqlx::query_scalar(sql)
            .bind(game_id)
            .bind(kind)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| "The picture in use could not be read.".to_owned())?;
        Ok(url.filter(|url| url.starts_with("https://")))
    }

    /// The credits of a game's SteamGridDB pictures, by kind.
    pub async fn credits(&self, game_id: &str) -> Result<Vec<ArtworkCredit>, String> {
        sqlx::query_as(
            "SELECT kind,image_id,artist_name,original_url,animated_path FROM artwork_credits WHERE game_id=? ORDER BY kind",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db)
    }

    /// The bytes of a game's Wide or Square picture (empty when none was picked).
    pub async fn variant_bytes(&self, game_id: &str, kind: &str) -> Result<Vec<u8>, String> {
        match self.variant(game_id, kind).await? {
            Some(relative) => self.cache.read(&relative),
            None => Ok(Vec::new()),
        }
    }

    /// The games whose icon is at least `min` pixels both ways, each with the icon to show. Only the pictures'
    /// headers are read.
    pub async fn large_icons(&self, min: u32) -> Result<Vec<(String, String)>, String> {
        let icons: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT game_id, id, relative_path FROM artwork_assets \
             WHERE kind='icon' AND selected=1 AND relative_path IS NOT NULL ORDER BY game_id",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db)?;
        let cache = self.cache.clone();
        tokio::task::spawn_blocking(move || {
            icons
                .into_iter()
                .filter(|(_, _, path)| {
                    cache
                        .dimensions(path)
                        .is_some_and(|(width, height)| width.min(height) >= min)
                })
                .map(|(game, id, _)| (game, id))
                .collect()
        })
        .await
        .map_err(|_| "The pictures could not be listed.".to_owned())
    }

    /// An animated original kept for a SteamGridDB pick.
    pub fn animated_bytes(&self, relative: &str) -> Result<Vec<u8>, String> {
        self.cache.read_animated(relative).map(|(bytes, _)| bytes)
    }

    /// The Wide or Square picture of a game, when the person picked one.
    pub async fn variant(&self, game_id: &str, kind: &str) -> Result<Option<String>, String> {
        if !VARIANTS.contains(&kind) {
            return Err("That kind of image is not supported.".into());
        }
        sqlx::query_scalar("SELECT relative_path FROM artwork_variants WHERE game_id=? AND kind=?")
            .bind(game_id)
            .bind(kind)
            .fetch_optional(&self.pool)
            .await
            .map_err(db)
    }

    /// Makes a stored picture the one in use for a kind; it is the person's pick, so refreshes never replace it.
    async fn adopt(
        &self,
        game_id: &str,
        kind: &str,
        relative: String,
        source: Option<&str>,
        attribution: &str,
    ) -> Result<(), String> {
        let id = uuid::Uuid::new_v4().to_string();
        let now = crate::persistence::playtime::now_ms().unwrap_or(0);
        let mut tx = self.pool.begin().await.map_err(db)?;
        // A new pick has its own credit (or none): the previous one goes.
        sqlx::query("DELETE FROM artwork_credits WHERE game_id=? AND kind=?")
            .bind(game_id)
            .bind(kind)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query(
            "UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind=? AND selected=1",
        )
        .bind(game_id)
        .bind(kind)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        // A picture picked before (the one in use, or one of the earlier picks kept) is the same row
        // picked again: it becomes the newest and the one in use, instead of a second copy.
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,'manual',?,?,?,?,1,1,?) \
             ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path, \
             attribution=excluded.attribution,selected=1,manual=1,updated_at=excluded.updated_at",
        )
        .bind(&id)
        .bind(game_id)
        .bind(kind)
        .bind(source.map(str::to_owned).unwrap_or_else(|| format!("local://file/{id}")))
        .bind(&relative)
        .bind(attribution)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "DELETE FROM artwork_assets WHERE game_id=? AND kind=? AND provider_id='manual' AND selected=0 \
             AND id NOT IN (SELECT id FROM artwork_assets WHERE game_id=? AND kind=? AND provider_id='manual' \
                            ORDER BY updated_at DESC, id DESC LIMIT ?)",
        )
        .bind(game_id)
        .bind(kind)
        .bind(game_id)
        .bind(kind)
        .bind(KEEP_OWN)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        bump(&mut tx).await?;
        tx.commit().await.map_err(db)?;
        crate::events::notify("artwork");
        Ok(())
    }

    /// "Back to automatic" for one kind: the person's images go, and the newest supplied image
    /// (if any) is in use again.
    pub async fn reset(&self, game_id: &str, kind: &str) -> Result<Restored, String> {
        Self::check(kind)?;
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("DELETE FROM artwork_credits WHERE game_id=? AND kind=?")
            .bind(game_id)
            .bind(kind)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        if VARIANTS.contains(&kind) {
            // Wide and Square have no supplied picture: the default (the background, or the cover) shows again.
            sqlx::query("DELETE FROM artwork_variants WHERE game_id=? AND kind=?")
                .bind(game_id)
                .bind(kind)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
            bump(&mut tx).await?;
            tx.commit().await.map_err(db)?;
            crate::events::notify("artwork");
            return Ok(Restored::Supplied);
        }
        sqlx::query("DELETE FROM artwork_assets WHERE game_id=? AND kind=? AND (manual=1 OR provider_id='manual')")
            .bind(game_id)
            .bind(kind)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        sqlx::query(
            "UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind=? AND selected=1",
        )
        .bind(game_id)
        .bind(kind)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        let supplied: Option<String> = sqlx::query_scalar(
            "SELECT id FROM artwork_assets WHERE game_id=? AND kind=? AND relative_path IS NOT NULL \
             ORDER BY updated_at DESC, id DESC LIMIT 1",
        )
        .bind(game_id)
        .bind(kind)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?;
        let restored = match supplied {
            Some(id) => {
                sqlx::query("UPDATE artwork_assets SET selected=1 WHERE id=?")
                    .bind(id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
                Restored::Supplied
            }
            None => {
                // Nothing supplied: let every provider look again instead of waiting a week.
                sqlx::query("DELETE FROM artwork_attempts WHERE game_id=?")
                    .bind(game_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
                Restored::Generated
            }
        };
        bump(&mut tx).await?;
        tx.commit().await.map_err(db)?;
        crate::events::notify("artwork");
        Ok(restored)
    }
}

async fn bump(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>) -> Result<(), String> {
    sqlx::query("UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1")
        .execute(&mut **tx)
        .await
        .map_err(db)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{infrastructure::storage::StoragePaths, persistence::Database};

    fn png(colour: u8) -> Vec<u8> {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(40, 20, image::Rgb([colour, 20, 30]))
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    /// A SteamGridDB picture picked again (an earlier pick, or the one in use) is the same row picked
    /// again, not a second copy the database refuses ("The artwork could not be saved.").
    #[tokio::test]
    async fn picking_a_stored_picture_again_selects_it_instead_of_failing() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("data");
        std::fs::create_dir_all(root.join("backups")).unwrap();
        let paths = StoragePaths {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root: root.clone(),
        };
        let database = Database::initialize(&paths).await.unwrap();
        sqlx::query("INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g','Game','game',1,1)")
            .execute(database.pool())
            .await
            .unwrap();
        let cache = ArtworkCache::new(&root).unwrap();
        let editor = MediaEditor::new(database.pool().clone(), cache.clone());
        let first = "https://cdn2.steamgriddb.com/hero/first.png";
        let second = "https://cdn2.steamgriddb.com/hero/second.png";
        let pick = |url: &'static str, colour: u8| {
            let editor = &editor;
            let cache = cache.clone();
            async move {
                let relative = cache.store_bytes(&png(colour)).unwrap();
                editor
                    .adopt("g", "hero", relative, Some(url), "SteamGridDB")
                    .await
            }
        };
        let in_use = || async {
            let rows: Vec<(String, bool)> = sqlx::query_as(
                "SELECT source_url,selected FROM artwork_assets WHERE game_id='g' AND kind='hero' ORDER BY source_url",
            )
            .fetch_all(database.pool())
            .await
            .unwrap();
            rows
        };
        pick(first, 1).await.unwrap();
        pick(second, 2).await.unwrap();
        // The earlier pick, chosen again.
        pick(first, 1).await.unwrap();
        assert_eq!(
            in_use().await,
            vec![(first.to_owned(), true), (second.to_owned(), false)]
        );
        // The one in use, chosen again.
        pick(first, 1).await.unwrap();
        assert_eq!(
            in_use().await,
            vec![(first.to_owned(), true), (second.to_owned(), false)]
        );
    }
}
