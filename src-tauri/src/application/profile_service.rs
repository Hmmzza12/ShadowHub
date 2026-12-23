//! The person's own profile (round 2, part 3): a name, a round picture, a banner, up to three pinned
//! games and the numbers that already exist. Local to this PC and free: nothing here is uploaded, written to
//! diagnostics or tied to an account. The numbers are the Stats page's own (hours include what Steam
//! recorded, counted once per game), the library's game count and the achievements of the provider each
//! game uses; nothing is invented.
//!
//! The picture and the banner are a file the person chose (checked and re-encoded like a cover, kept in the
//! picture cache and never cleared with it) or a live reference to a game's own art, which follows the
//! library and comes back by itself when the picture cache is cleared.

use crate::{application::stats_service::StatsService, infrastructure::artwork::ArtworkCache};
use serde::Serialize;
use sqlx::{Row, SqlitePool};

pub const NAME_LIMIT: usize = 32;
pub const BIO_LIMIT: usize = 120;
const COLORS: [&str; 5] = ["accent", "saves", "warning", "problems", "neutral"];
const SHOWCASE_LIMIT: usize = 3;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarView {
    pub kind: String,
    pub color: String,
    pub game_id: Option<String>,
    pub art_id: Option<String>,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BannerView {
    pub kind: String,
    pub game_id: Option<String>,
    pub art_id: Option<String>,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowcaseGame {
    pub game_id: String,
    pub title: String,
    pub cover_id: Option<String>,
    pub played_ms: i64,
    pub achievement_unlocked: i64,
    pub achievement_total: i64,
    /// Where those come from; "manual" and "custom" are ticked by the person, never official.
    pub achievement_source: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RarestAchievement {
    pub game_id: String,
    pub game_title: String,
    pub name: String,
    /// The achievement's own picture in the picture cache, when it has one.
    pub icon_path: Option<String>,
    /// The share of players that unlocked it, in percent.
    pub percent: f64,
    /// Where the unlock comes from, as the game's page tags it (STEAM, RA, RPCS3, LOCAL, BY YOU).
    pub source: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStats {
    pub hours_ms: i64,
    pub games: i64,
    pub completed: i64,
    pub achievements_unlocked: i64,
    /// How many of those the person ticked by hand (manual tracking or their own custom ones).
    pub achievements_by_hand: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    pub name: Option<String>,
    /// One line under the name, up to 120 characters.
    pub bio: Option<String>,
    /// The three rarest achievements the person has unlocked (by the share of players that have them).
    pub rarest: Vec<RarestAchievement>,
    pub avatar: AvatarView,
    pub banner: BannerView,
    pub showcase: Vec<ShowcaseGame>,
    pub stats: ProfileStats,
}

/// Game id, game title, achievement name, icon, share of players, and who gave the unlock.
type RarestRow = (String, String, String, Option<String>, f64, Option<String>);

#[derive(Clone)]
pub struct ProfileService {
    pool: SqlitePool,
    cache: ArtworkCache,
    stats: StatsService,
    clock: std::sync::Arc<dyn Fn() -> i64 + Send + Sync>,
    /// Achievement lists that add their unlocks to the list a game shows (local achievement files).
    overlays: Vec<String>,
}

/// One game's selected art of a kind, with a picture in the cache.
async fn art_of(pool: &SqlitePool, game: &str, kind: &str) -> Option<String> {
    sqlx::query_scalar(
        "SELECT id FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1 AND relative_path IS NOT NULL LIMIT 1",
    )
    .bind(game)
    .bind(kind)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
}

fn selection_cte(games: &str) -> String {
    format!(
        "WITH requested_games AS (SELECT games.id FROM games WHERE {games}),          achievement_selection AS (            SELECT rg.id AS game_id, COALESCE(pref.provider_id, (              SELECT d.provider_id FROM achievement_definitions d              JOIN achievement_providers p ON p.id=d.provider_id              WHERE d.game_id=rg.id              GROUP BY d.provider_id,p.provider_kind              ORDER BY CASE p.provider_kind WHEN 'official' THEN 0 ELSE 1 END,d.provider_id LIMIT 1            )) AS provider_id            FROM requested_games rg            LEFT JOIN achievement_provider_preferences pref ON pref.game_id=rg.id          ) "
    )
}

/// The state an achievement has now: the person's own correction if there is one, else what the provider saw.
const STATE: &str = "COALESCE((      SELECT correction.unlock_state FROM achievement_user_corrections correction      WHERE correction.game_id=definition.game_id AND correction.provider_id=definition.provider_id        AND correction.achievement_id=definition.achievement_id        AND NOT EXISTS(SELECT 1 FROM achievement_user_corrections reversal WHERE reversal.reverses_id=correction.id)      ORDER BY correction.created_at DESC,correction.id DESC LIMIT 1    ),observation.unlock_state)";

const JOINS: &str = "FROM achievement_selection selected      JOIN achievement_definitions definition ON definition.game_id=selected.game_id AND definition.provider_id=selected.provider_id      JOIN achievement_providers provider ON provider.id=definition.provider_id      LEFT JOIN achievement_observations observation ON observation.game_id=definition.game_id        AND observation.provider_id=definition.provider_id AND observation.achievement_id=definition.achievement_id        AND observation.evidence_kind=provider.provider_kind";

/// The achievements each game shows: what the achievement service last worked out for it (its chosen
/// list, merged times, manual or custom ticks) when it has, else the provider the person chose, else the
/// first official one, else a local one; a correction the person made counts. One row per game with
/// achievements, with where its counts come from ("manual" and "custom" are ticked by hand).
fn achievements_sql(games: &str) -> String {
    format!(
        "{}, base AS (SELECT selected.game_id, COUNT(definition.achievement_id) AS total,          COALESCE(SUM(CASE WHEN {STATE}='unlocked' THEN 1 ELSE 0 END),0) AS unlocked          {JOINS} GROUP BY selected.game_id)          SELECT rg.id, COALESCE(summary.total,base.total,0), COALESCE(summary.unlocked,base.unlocked,0),            COALESCE(summary.source,'official')          FROM requested_games rg LEFT JOIN base ON base.game_id=rg.id          LEFT JOIN achievement_game_summary summary ON summary.game_id=rg.id          WHERE base.game_id IS NOT NULL OR summary.game_id IS NOT NULL",
        selection_cte(games)
    )
}

/// The three rarest unlocked achievements of the games in `games`, each game counted by the provider it uses.
/// An achievement a list that adds to others (`overlays`: local achievement files) has unlocked counts too,
/// as it does on the game's page.
fn rarest_sql(games: &str, overlays: &[String]) -> String {
    // The second part is the picture: such an unlock's colour one may be stored with the list that unlocked it.
    let (overlaid, picture) = if overlays.is_empty() {
        (String::new(), "definition.icon_path".to_owned())
    } else {
        let ids = overlays
            .iter()
            .map(|id| format!("'{}'", id.replace('\'', "''")))
            .collect::<Vec<_>>()
            .join(",");
        (format!(
            " OR EXISTS(SELECT 1 FROM achievement_observations overlay              WHERE overlay.game_id=definition.game_id AND overlay.achievement_id=definition.achievement_id                AND overlay.provider_id IN ({ids}) AND overlay.unlock_state='unlocked')"
        ), format!(
            "COALESCE(definition.icon_path,(SELECT other.icon_path FROM achievement_definitions other \
             WHERE other.game_id=definition.game_id AND other.achievement_id=definition.achievement_id \
               AND other.provider_id IN ({ids}) AND other.icon_path IS NOT NULL LIMIT 1))"
        ))
    };
    format!(
        "{} SELECT definition.game_id, g.title, definition.display_name, {picture}, definition.global_percent,            CASE WHEN COALESCE({STATE},'')<>'unlocked' THEN 'overlay' WHEN observation.unlock_state='unlocked' THEN definition.provider_id ELSE 'corrected' END          {JOINS} JOIN games g ON g.id=definition.game_id          WHERE definition.global_percent IS NOT NULL AND ({STATE}='unlocked'{overlaid})          ORDER BY definition.global_percent ASC, g.title, definition.achievement_id LIMIT 3",
        selection_cte(games)
    )
}

/// The tag of where an unlock comes from, the same words as on a game's achievement list. A list without a
/// tag of its own (a rule pack) has none.
fn source_tag(from: Option<&str>) -> Option<&'static str> {
    use crate::{providers, sources::ps3};
    match from {
        // Unlocked only by a list that adds to the one the game shows: local achievement files.
        None | Some("overlay") => Some("LOCAL"),
        Some("corrected") => Some("BY YOU"),
        Some(providers::achievement_files::PROVIDER_ID) => Some("LOCAL"),
        Some(providers::retroachievements::PROVIDER_ID) => Some("RA"),
        Some(ps3::provider::PROVIDER_ID) => Some("RPCS3"),
        Some(
            providers::steam_achievements::PROVIDER_ID
            | providers::steam_local_achievements::PROVIDER_ID
            | providers::steam_public_list::PROVIDER_ID,
        ) => Some("STEAM"),
        Some(_) => None,
    }
}

/// Games the library lists: not hidden by the person (and so not removed).
const VISIBLE: &str =
    "NOT EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.hidden=1)";

impl ProfileService {
    pub fn new(
        pool: SqlitePool,
        cache: ArtworkCache,
        stats: StatsService,
        clock: std::sync::Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            cache,
            stats,
            clock,
            overlays: Vec::new(),
        }
    }

    /// The achievement lists that add their unlocks to the list a game shows, so the profile counts them.
    pub fn with_overlay_lists(mut self, overlays: Vec<String>) -> Self {
        self.overlays = overlays;
        self
    }

    fn db(_: sqlx::Error) -> String {
        "Your profile could not be saved.".to_owned()
    }

    pub async fn view(&self) -> Result<ProfileView, String> {
        let row = sqlx::query(
            "SELECT display_name, bio, avatar_kind, avatar_color, avatar_game_id, banner_kind, banner_game_id, version \
             FROM user_profile WHERE singleton=1",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "Your profile could not be read.".to_owned())?;
        let get = |name: &str| row.try_get::<Option<String>, _>(name).ok().flatten();
        let version: i64 = row.try_get("version").unwrap_or(0);
        let avatar_kind = get("avatar_kind").unwrap_or_else(|| "initials".into());
        let avatar_game = get("avatar_game_id");
        let avatar_art = match (avatar_kind.as_str(), &avatar_game) {
            ("game_icon", Some(game)) => art_of(&self.pool, game, "icon").await,
            ("game_cover", Some(game)) => art_of(&self.pool, game, "cover").await,
            _ => None,
        };
        let banner_kind = get("banner_kind").unwrap_or_else(|| "none".into());
        let banner_game = get("banner_game_id");
        let banner_art = match (banner_kind.as_str(), &banner_game) {
            ("game", Some(game)) => art_of(&self.pool, game, "hero").await,
            _ => None,
        };
        let showcase = self.showcase().await?;
        let stats = self.stats().await?;
        let rarest = self.rarest().await?;
        Ok(ProfileView {
            name: get("display_name"),
            bio: get("bio"),
            rarest,
            avatar: AvatarView {
                kind: avatar_kind,
                color: get("avatar_color").unwrap_or_else(|| "accent".into()),
                game_id: avatar_game,
                art_id: avatar_art,
                version,
            },
            banner: BannerView {
                kind: banner_kind,
                game_id: banner_game,
                art_id: banner_art,
                version,
            },
            showcase,
            stats,
        })
    }

    /// The three rarest achievements the person has unlocked (nothing is made up: none when none has a figure).
    async fn rarest(&self) -> Result<Vec<RarestAchievement>, String> {
        let rows: Vec<RarestRow> =
            sqlx::query_as(sqlx::AssertSqlSafe(rarest_sql(VISIBLE, &self.overlays)))
                .fetch_all(&self.pool)
                .await
                .map_err(|_| "Your rarest achievements could not be read.".to_owned())?;
        Ok(rows
            .into_iter()
            .map(
                |(game_id, game_title, name, icon_path, percent, from)| RarestAchievement {
                    game_id,
                    game_title,
                    name,
                    icon_path,
                    percent,
                    source: source_tag(from.as_deref()).map(str::to_owned),
                },
            )
            .collect())
    }

    async fn showcase(&self) -> Result<Vec<ShowcaseGame>, String> {
        let err = |_| "Your profile could not be read.".to_owned();
        let pinned: Vec<(String, String)> = sqlx::query_as(
            "SELECT p.game_id, g.title FROM profile_showcase p JOIN games g ON g.id=p.game_id ORDER BY p.position",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(err)?;
        let mut games = Vec::new();
        for (game_id, title) in pinned {
            let played: i64 = sqlx::query_scalar(
                "SELECT MAX( \
                   (SELECT COALESCE(SUM(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at),0) \
                      FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id WHERE p.game_id=?1) \
                   + (SELECT COALESCE(SUM(delta_ms),0) FROM playtime_corrections pc WHERE pc.game_id=?1), \
                   (SELECT COALESCE(SUM(r.reported_ms),0) FROM reported_playtime r \
                      JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=?1))",
            )
            .bind(&game_id)
            .fetch_one(&self.pool)
            .await
            .map_err(err)?;
            let counts: Option<(String, i64, i64, String)> =
                sqlx::query_as(sqlx::AssertSqlSafe(achievements_sql("games.id=?1")))
                    .bind(&game_id)
                    .fetch_optional(&self.pool)
                    .await
                    .map_err(err)?;
            let (total, unlocked, source) = counts
                .map_or((0, 0, None), |(_, total, unlocked, source)| {
                    (total, unlocked, Some(source))
                });
            games.push(ShowcaseGame {
                cover_id: art_of(&self.pool, &game_id, "cover").await,
                game_id,
                title,
                played_ms: played,
                achievement_unlocked: unlocked,
                achievement_total: total,
                achievement_source: source,
            });
        }
        Ok(games)
    }

    /// The numbers: the Stats page's all-time hours (Steam's included, once per game) and completed games,
    /// the games the library lists, and the achievements unlocked across them.
    async fn stats(&self) -> Result<ProfileStats, String> {
        let err = |_| "Your numbers could not be read.".to_owned();
        let all = self.stats.stats("all", None).await?;
        let games: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*) FROM games WHERE {VISIBLE}"
        )))
        .fetch_one(&self.pool)
        .await
        .map_err(err)?;
        let unlocked: Vec<(String, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(achievements_sql(VISIBLE)))
                .fetch_all(&self.pool)
                .await
                .map_err(err)?;
        // Ticks that count: on the list each game shows now (not ones kept on another list or put aside with
        // an earlier Steam match), and not ones that list has since unlocked itself. Each game's summary
        // holds that count, written with the list it shows.
        let by_hand: i64 =
            sqlx::query_scalar("SELECT COALESCE(SUM(by_hand),0) FROM achievement_game_summary")
                .fetch_one(&self.pool)
                .await
                .map_err(err)?;
        Ok(ProfileStats {
            hours_ms: all.played_ms + all.store_extra_ms,
            games,
            completed: all.completed,
            achievements_unlocked: unlocked.iter().map(|(_, _, unlocked, _)| unlocked).sum(),
            achievements_by_hand: by_hand,
        })
    }

    async fn touch(&self, set: &str, binds: Vec<Option<String>>) -> Result<(), String> {
        let sql = format!(
            "UPDATE user_profile SET {set}, version=version+1, updated_at=? WHERE singleton=1"
        );
        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
        for value in binds {
            query = query.bind(value);
        }
        query
            .bind((self.clock)())
            .execute(&self.pool)
            .await
            .map_err(Self::db)?;
        Ok(())
    }

    /// 1 to 32 characters, or none to go back to "This PC".
    pub async fn set_name(&self, name: Option<String>) -> Result<ProfileView, String> {
        let name = name.map(|n| n.trim().to_owned()).filter(|n| !n.is_empty());
        if let Some(name) = &name {
            if name.chars().count() > NAME_LIMIT || name.chars().any(char::is_control) {
                return Err(format!("Choose a name of 1 to {NAME_LIMIT} characters."));
            }
        }
        self.touch("display_name=?", vec![name]).await?;
        self.view().await
    }

    /// One line of up to 120 characters under the name, or none.
    pub async fn set_bio(&self, bio: Option<String>) -> Result<ProfileView, String> {
        let bio = bio.map(|b| b.trim().to_owned()).filter(|b| !b.is_empty());
        if let Some(bio) = &bio {
            if bio.chars().count() > BIO_LIMIT || bio.chars().any(char::is_control) {
                return Err(format!("Write one line of up to {BIO_LIMIT} characters."));
            }
        }
        self.touch("bio=?", vec![bio]).await?;
        self.view().await
    }

    async fn game_exists(&self, game: &str) -> Result<bool, String> {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM games WHERE id=?)")
            .bind(game)
            .fetch_one(&self.pool)
            .await
            .map_err(Self::db)
    }

    /// The round picture: the initial on a colour, the image the person chose, or a game's icon or cover.
    pub async fn set_avatar(
        &self,
        kind: &str,
        game: Option<String>,
        color: &str,
    ) -> Result<ProfileView, String> {
        if !COLORS.contains(&color) {
            return Err("That colour is not one of the theme's.".into());
        }
        match kind {
            "initials" => {
                self.touch(
                    "avatar_kind='initials', avatar_color=?, avatar_game_id=NULL, avatar_image=NULL",
                    vec![Some(color.to_owned())],
                )
                .await?
            }
            "image" => {
                let has: bool = sqlx::query_scalar(
                    "SELECT avatar_image IS NOT NULL FROM user_profile WHERE singleton=1",
                )
                .fetch_one(&self.pool)
                .await
                .map_err(Self::db)?;
                if !has {
                    return Err("Choose an image file first.".into());
                }
                self.touch("avatar_color=?", vec![Some(color.to_owned())])
                    .await?
            }
            "game_icon" | "game_cover" => {
                let game = game.ok_or("Choose a game first.")?;
                if !self.game_exists(&game).await? {
                    return Err("That game is not in the library.".into());
                }
                let (art, what) = if kind == "game_icon" {
                    ("icon", "icon")
                } else {
                    ("cover", "cover")
                };
                if art_of(&self.pool, &game, art).await.is_none() {
                    return Err(format!(
                        "That game has no {what} yet. Choose another game, or its {} instead.",
                        if kind == "game_icon" { "cover" } else { "icon" }
                    ));
                }
                self.touch(
                    "avatar_kind=?, avatar_color=?, avatar_game_id=?, avatar_image=NULL",
                    vec![Some(kind.to_owned()), Some(color.to_owned()), Some(game)],
                )
                .await?
            }
            _ => return Err("That is not a kind of picture.".into()),
        }
        self.view().await
    }

    /// The banner: none, a game's background (it follows the library), or the image the person chose.
    pub async fn set_banner(
        &self,
        kind: &str,
        game: Option<String>,
    ) -> Result<ProfileView, String> {
        match kind {
            "none" => {
                self.touch(
                    "banner_kind='none', banner_game_id=NULL, banner_image=NULL",
                    vec![],
                )
                .await?
            }
            // An image file is chosen with `set_image`; here it can only stay as it is.
            "image" => {
                let has: bool = sqlx::query_scalar(
                    "SELECT banner_image IS NOT NULL FROM user_profile WHERE singleton=1",
                )
                .fetch_one(&self.pool)
                .await
                .map_err(Self::db)?;
                if !has {
                    return Err("Choose an image file first.".into());
                }
            }
            "game" => {
                let game = game.ok_or("Choose a game first.")?;
                if !self.game_exists(&game).await? {
                    return Err("That game is not in the library.".into());
                }
                if art_of(&self.pool, &game, "hero").await.is_none() {
                    return Err(
                        "That game has no background picture yet. Choose another game.".into(),
                    );
                }
                self.touch(
                    "banner_kind='game', banner_game_id=?, banner_image=NULL",
                    vec![Some(game)],
                )
                .await?
            }
            _ => return Err("That is not a kind of banner.".into()),
        }
        self.view().await
    }

    /// Uses an image file for the picture or the banner. `bytes` are what `read_cover` made of the file
    /// (PNG, JPEG or WebP, up to 20 MB, checked and re-encoded like a cover).
    pub async fn set_image(&self, target: &str, bytes: Vec<u8>) -> Result<ProfileView, String> {
        // Checked and re-encoded again, so whatever reaches here is a picture the cache would make.
        let bytes = crate::infrastructure::artwork::convert(&bytes, 20 * 1024 * 1024)
            .map_err(|_| "Choose a PNG, JPEG or WebP image.".to_owned())?;
        let relative = self.cache.store_converted(bytes)?;
        match target {
            "avatar" => {
                self.touch(
                    "avatar_kind='image', avatar_image=?, avatar_game_id=NULL",
                    vec![Some(relative)],
                )
                .await?
            }
            "banner" => {
                self.touch(
                    "banner_kind='image', banner_image=?, banner_game_id=NULL",
                    vec![Some(relative)],
                )
                .await?
            }
            _ => return Err("That is not a place for a picture.".into()),
        }
        self.view().await
    }

    /// The picture file the person chose, for the page.
    pub async fn image_bytes(&self, target: &str) -> Result<Vec<u8>, String> {
        let column = match target {
            "avatar" => "avatar_image",
            "banner" => "banner_image",
            _ => return Err("That is not a place for a picture.".into()),
        };
        let path: Option<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT {column} FROM user_profile WHERE singleton=1"
        )))
        .fetch_one(&self.pool)
        .await
        .map_err(Self::db)?;
        self.cache.read(&path.ok_or("No picture was chosen.")?)
    }

    /// Up to three games, in the order given; each must be in the library.
    pub async fn set_showcase(&self, games: Vec<String>) -> Result<ProfileView, String> {
        let mut chosen: Vec<String> = Vec::new();
        for game in games {
            if !chosen.contains(&game) {
                chosen.push(game);
            }
        }
        if chosen.len() > SHOWCASE_LIMIT {
            return Err(format!("Show up to {SHOWCASE_LIMIT} games."));
        }
        for game in &chosen {
            if !self.game_exists(game).await? {
                return Err("That game is not in the library.".into());
            }
        }
        let mut tx = self.pool.begin().await.map_err(Self::db)?;
        sqlx::query("DELETE FROM profile_showcase")
            .execute(&mut *tx)
            .await
            .map_err(Self::db)?;
        for (position, game) in chosen.iter().enumerate() {
            sqlx::query("INSERT INTO profile_showcase(position, game_id) VALUES(?,?)")
                .bind(position as i64)
                .bind(game)
                .execute(&mut *tx)
                .await
                .map_err(Self::db)?;
        }
        tx.commit().await.map_err(Self::db)?;
        self.view().await
    }

    /// Back to nothing chosen: no name, the initial, no banner, nothing pinned.
    pub async fn reset(&self) -> Result<ProfileView, String> {
        let mut tx = self.pool.begin().await.map_err(Self::db)?;
        sqlx::query("DELETE FROM profile_showcase")
            .execute(&mut *tx)
            .await
            .map_err(Self::db)?;
        sqlx::query(
            "UPDATE user_profile SET display_name=NULL, bio=NULL, avatar_kind='initials', avatar_color='accent', \
             avatar_game_id=NULL, avatar_image=NULL, banner_kind='none', banner_game_id=NULL, banner_image=NULL, \
             version=version+1, updated_at=? WHERE singleton=1",
        )
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(Self::db)?;
        tx.commit().await.map_err(Self::db)?;
        self.view().await
    }
}
