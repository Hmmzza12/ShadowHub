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

const KINDS: [&str; 4] = ["cover", "hero", "logo", "icon"];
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

fn db(_: sqlx::Error) -> String {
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
        self.adopt(game_id, kind, relative, None, "Your image")
            .await
    }

    /// Uses a picture from one of the sources the artwork picker lists (Steam's store, a link on Steam's or
    /// SteamGridDB's own hosts), checked and converted like any other picture, for one kind.
    pub async fn set_from_url(&self, game_id: &str, kind: &str, url: &str) -> Result<(), String> {
        Self::check(kind)?;
        self.game_exists(game_id).await?;
        let relative = self.cache.download_for_page(url).await?;
        let attribution = if url.contains("steamgriddb") {
            "SteamGridDB"
        } else {
            "Steam store"
        };
        self.adopt(game_id, kind, relative, Some(url), attribution)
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
        self.adopt(game_id, kind, relative, None, "Your image")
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
        sqlx::query(
            "UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind=? AND selected=1",
        )
        .bind(game_id)
        .bind(kind)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,'manual',?,?,?,?,1,1,?)",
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
