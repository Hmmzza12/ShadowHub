//! D99: Rate & progress. What the person thinks of a game (a score of 0 to 10 in half points, and four optional
//! sub-scores) and how far they got ("dropped", how it was beaten, how far). The status itself (Want to play,
//! Playing, Beaten) stays in the collection entries; this holds what that cannot.
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};

/// 0 to 20: a score of 0 to 10 in half points.
const MAX_HALVES: i64 = 20;
const BEATEN_AS: [&str; 4] = ["story", "story_sides", "full", "unknown"];

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub dropped: bool,
    pub beaten_as: Option<String>,
    pub completion_pct: Option<i64>,
    /// The overall score in half points (17 is 8.5).
    pub rating: Option<i64>,
    pub rating_story: Option<i64>,
    pub rating_gameplay: Option<i64>,
    pub rating_level_design: Option<i64>,
    pub rating_side_quests: Option<i64>,
    pub rated_at: Option<i64>,
    pub beaten_at: Option<i64>,
}

/// What the sheet saves. `beaten` says the status is now Beaten, so the date it was beaten is kept.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProgressInput {
    pub dropped: bool,
    pub beaten: bool,
    pub beaten_as: Option<String>,
    pub completion_pct: Option<i64>,
    pub rating: Option<i64>,
    pub rating_story: Option<i64>,
    pub rating_gameplay: Option<i64>,
    pub rating_level_design: Option<i64>,
    pub rating_side_quests: Option<i64>,
}

/// One game on the profile's shelves.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfGame {
    pub game_id: String,
    pub title: String,
    pub cover_id: Option<String>,
    pub rating: Option<i64>,
    pub beaten_as: Option<String>,
    pub beaten_at: Option<i64>,
}

/// The numbers and shelves of the profile (design 03).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileShelves {
    pub beaten: i64,
    pub hundred: i64,
    /// The average of the overall scores, in half points (a figure of 15.6 is 7.8).
    pub average_rating: Option<f64>,
    pub top_rated: Vec<ShelfGame>,
    pub recently_beaten: Vec<ShelfGame>,
    pub want_to_play: Vec<ShelfGame>,
    pub want_to_play_total: i64,
}

/// The cover a game shows, as a column.
macro_rules! cover {
    () => {
        "(SELECT a.id FROM artwork_assets a WHERE a.game_id=g.id AND a.kind='cover' AND a.selected=1 \
         AND a.relative_path IS NOT NULL LIMIT 1)"
    };
}
const TOP_RATED: &str = concat!(
    "SELECT g.id,g.title,",
    cover!(),
    ",p.rating,p.beaten_as,p.beaten_at FROM game_progress p JOIN games g ON g.id=p.game_id \
     WHERE p.rating IS NOT NULL ORDER BY p.rating DESC,p.rated_at DESC LIMIT ?"
);
const RECENTLY_BEATEN: &str = concat!(
    "SELECT g.id,g.title,",
    cover!(),
    ",p.rating,p.beaten_as,p.beaten_at FROM game_progress p JOIN games g ON g.id=p.game_id \
     WHERE p.beaten_at IS NOT NULL ORDER BY p.beaten_at DESC LIMIT ?"
);
const WANT_TO_PLAY: &str = concat!(
    "SELECT g.id,g.title,",
    cover!(),
    ",NULL,NULL,NULL FROM collection_entries c JOIN games g ON g.id=c.game_id \
     WHERE c.status='backlog' ORDER BY g.title_sort LIMIT ?"
);

#[derive(Clone)]
pub struct ProgressService {
    pool: SqlitePool,
}

fn halves(value: Option<i64>, what: &str) -> Result<Option<i64>, String> {
    match value {
        Some(v) if !(0..=MAX_HALVES).contains(&v) => {
            Err(format!("The {what} has to be between 0 and 10."))
        }
        other => Ok(other),
    }
}

impl ProgressService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn get(&self, game: &str) -> Result<Progress, String> {
        let row = sqlx::query(
            "SELECT dropped,beaten_as,completion_pct,rating,rating_story,rating_gameplay,rating_level_design, \
             rating_side_quests,rated_at,beaten_at FROM game_progress WHERE game_id=?",
        )
        .bind(game)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "Your rating could not be read.".to_owned())?;
        Ok(row
            .map(|row| Progress {
                dropped: row.try_get(0).unwrap_or(false),
                beaten_as: row.try_get(1).unwrap_or(None),
                completion_pct: row.try_get(2).unwrap_or(None),
                rating: row.try_get(3).unwrap_or(None),
                rating_story: row.try_get(4).unwrap_or(None),
                rating_gameplay: row.try_get(5).unwrap_or(None),
                rating_level_design: row.try_get(6).unwrap_or(None),
                rating_side_quests: row.try_get(7).unwrap_or(None),
                rated_at: row.try_get(8).unwrap_or(None),
                beaten_at: row.try_get(9).unwrap_or(None),
            })
            .unwrap_or_default())
    }

    /// Saves the sheet. The time a game was rated is kept while its score does not change, and the time it was
    /// beaten is kept while it stays beaten.
    pub async fn save(
        &self,
        game: &str,
        input: &ProgressInput,
        now: i64,
    ) -> Result<Progress, String> {
        if let Some(kind) = input.beaten_as.as_deref() {
            if !BEATEN_AS.contains(&kind) {
                return Err("That is not a way of beating a game.".into());
            }
        }
        if input
            .completion_pct
            .is_some_and(|v| !(0..=100).contains(&v))
        {
            return Err("Completion has to be between 0 and 100.".into());
        }
        let rating = halves(input.rating, "score")?;
        let subs = [
            halves(input.rating_story, "story score")?,
            halves(input.rating_gameplay, "gameplay score")?,
            halves(input.rating_level_design, "level design score")?,
            halves(input.rating_side_quests, "side quests score")?,
        ];
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM games WHERE id=?")
            .bind(game)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| "Your rating could not be saved.".to_owned())?;
        if exists.is_none() {
            return Err("That game is not in the library.".into());
        }
        let before = self.get(game).await?;
        let rated_at = match rating {
            None => None,
            Some(_) if before.rating == rating => before.rated_at.or(Some(now)),
            Some(_) => Some(now),
        };
        let beaten_at = if input.beaten {
            before.beaten_at.or(Some(now))
        } else {
            None
        };
        let beaten_as = if input.beaten {
            input.beaten_as.clone()
        } else {
            None
        };
        sqlx::query(
            "INSERT INTO game_progress (game_id,dropped,beaten_as,completion_pct,rating,rating_story,rating_gameplay, \
             rating_level_design,rating_side_quests,rated_at,beaten_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) \
             ON CONFLICT(game_id) DO UPDATE SET dropped=excluded.dropped, beaten_as=excluded.beaten_as, \
             completion_pct=excluded.completion_pct, rating=excluded.rating, rating_story=excluded.rating_story, \
             rating_gameplay=excluded.rating_gameplay, rating_level_design=excluded.rating_level_design, \
             rating_side_quests=excluded.rating_side_quests, rated_at=excluded.rated_at, \
             beaten_at=excluded.beaten_at, updated_at=excluded.updated_at",
        )
        .bind(game)
        .bind(input.dropped)
        .bind(beaten_as)
        .bind(input.completion_pct)
        .bind(rating)
        .bind(subs[0])
        .bind(subs[1])
        .bind(subs[2])
        .bind(subs[3])
        .bind(rated_at)
        .bind(beaten_at)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(|_| "Your rating could not be saved.".to_owned())?;
        self.get(game).await
    }

    /// Forgets everything the person said about a game (the sheet's Clear).
    pub async fn clear(&self, game: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM game_progress WHERE game_id=?")
            .bind(game)
            .execute(&self.pool)
            .await
            .map_err(|_| "Your rating could not be cleared.".to_owned())?;
        Ok(())
    }

    pub async fn first_play_sets_playing(&self) -> Result<bool, String> {
        sqlx::query_scalar(
            "SELECT first_play_sets_playing FROM progress_settings WHERE singleton=1",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "The setting could not be read.".to_owned())
    }

    pub async fn set_first_play_sets_playing(&self, on: bool) -> Result<(), String> {
        sqlx::query("UPDATE progress_settings SET first_play_sets_playing=? WHERE singleton=1")
            .bind(on)
            .execute(&self.pool)
            .await
            .map_err(|_| "The setting could not be saved.".to_owned())?;
        Ok(())
    }

    async fn shelf(&self, sql: &'static str, limit: i64) -> Result<Vec<ShelfGame>, String> {
        let rows = sqlx::query(sql)
            .bind(limit.clamp(1, 60))
            .fetch_all(&self.pool)
            .await
            .map_err(|_| "Your ratings could not be read.".to_owned())?;
        Ok(rows
            .into_iter()
            .map(|row| ShelfGame {
                game_id: row.try_get(0).unwrap_or_default(),
                title: row.try_get(1).unwrap_or_default(),
                cover_id: row.try_get(2).unwrap_or(None),
                rating: row.try_get(3).unwrap_or(None),
                beaten_as: row.try_get(4).unwrap_or(None),
                beaten_at: row.try_get(5).unwrap_or(None),
            })
            .collect())
    }

    /// The profile's numbers and shelves.
    pub async fn shelves(&self, limit: i64) -> Result<ProfileShelves, String> {
        let failed = |_| "Your ratings could not be read.".to_owned();
        let beaten: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM collection_entries c JOIN games g ON g.id=c.game_id WHERE c.status='completed'",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(failed)?;
        let hundred: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM game_progress WHERE beaten_as='full'")
                .fetch_one(&self.pool)
                .await
                .map_err(failed)?;
        let average: Option<f64> =
            sqlx::query_scalar("SELECT AVG(rating) FROM game_progress WHERE rating IS NOT NULL")
                .fetch_one(&self.pool)
                .await
                .map_err(failed)?;
        let top_rated = self.shelf(TOP_RATED, limit).await?;
        let recently_beaten = self.shelf(RECENTLY_BEATEN, limit).await?;
        let want_to_play = self.shelf(WANT_TO_PLAY, limit).await?;
        let want_to_play_total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM collection_entries c JOIN games g ON g.id=c.game_id WHERE c.status='backlog'",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(failed)?;
        Ok(ProfileShelves {
            beaten,
            hundred,
            average_rating: average,
            top_rated,
            recently_beaten,
            want_to_play,
            want_to_play_total,
        })
    }
}
