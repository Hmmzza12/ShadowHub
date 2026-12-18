//! What the person tracks themselves (Round 3A): their own "Custom" achievements for a game with no
//! official list, the unlocks they tick ("Manual" for an official list of a game bought elsewhere,
//! "Custom" for their own), which unlocks were already announced, the per-game summary the library,
//! profile and stats read, and which Steam account's own files are read. Official evidence is never
//! changed here: manual ticks live apart and are kept when a game later syncs.
use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

/// The small built-in icon set for custom achievements (drawn by the page).
pub const BUILTIN_ICONS: &[&str] = &[
    "trophy", "star", "heart", "shield", "clock", "puzzle", "check", "pad", "moon", "cloud", "pin",
    "layers", "lock", "chart", "play", "user",
];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAchievement {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub hidden: bool,
    pub icon_kind: String,
    pub icon_ref: Option<String>,
    pub position: i64,
    pub unlocked_at: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct CustomInput {
    pub name: String,
    pub description: Option<String>,
    pub hidden: bool,
    /// "none", "builtin" (one of `BUILTIN_ICONS`) or "file" (a picture in the picture cache).
    pub icon_kind: String,
    pub icon_ref: Option<String>,
}

#[derive(FromRow)]
struct CustomRow {
    achievement_id: String,
    display_name: String,
    description: Option<String>,
    hidden: bool,
    icon_kind: String,
    icon_ref: Option<String>,
    position: i64,
    unlocked_at: Option<i64>,
}

/// Where a game's shown achievements come from, for the summary and its badge.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SummarySource {
    Official,
    Local,
    Manual,
    Custom,
}

impl SummarySource {
    pub fn text(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Local => "local",
            Self::Manual => "manual",
            Self::Custom => "custom",
        }
    }
}

/// Where a ticked unlock belongs.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TickSource {
    /// An official list the person tracks by hand.
    Manual,
    /// The person's own achievements.
    Custom,
}

impl TickSource {
    fn text(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Custom => "custom",
        }
    }
}

#[derive(Clone)]
pub struct AchievementTracking {
    pool: SqlitePool,
}

const MAX_CUSTOM: i64 = 500;
/// A date may not be set more than a day ahead of now (clocks differ a little between PCs).
const FUTURE_SLACK_MS: i64 = 86_400_000;

impl AchievementTracking {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn customs(&self, game_id: &str) -> Result<Vec<CustomAchievement>, String> {
        let rows = sqlx::query_as::<_, CustomRow>(
            "SELECT c.achievement_id,c.display_name,c.description,c.hidden,c.icon_kind,c.icon_ref,c.position,u.unlocked_at \
             FROM achievement_custom_definitions c LEFT JOIN achievement_manual_unlocks u \
               ON u.game_id=c.game_id AND u.source='custom' AND u.achievement_id=c.achievement_id \
             WHERE c.game_id=? ORDER BY c.position,c.achievement_id",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(rows
            .into_iter()
            .map(|row| CustomAchievement {
                id: row.achievement_id,
                name: row.display_name,
                description: row.description,
                hidden: row.hidden,
                icon_kind: row.icon_kind,
                icon_ref: row.icon_ref,
                position: row.position,
                unlocked_at: row.unlocked_at,
            })
            .collect())
    }

    pub async fn create_custom(
        &self,
        game_id: &str,
        input: &CustomInput,
        now: i64,
    ) -> Result<String, String> {
        let input = validate(input)?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games WHERE id=?")
            .bind(game_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
        if exists != 1 {
            return Err("Game was not found.".into());
        }
        let (count, next): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*),COALESCE(MAX(position)+1,0) FROM achievement_custom_definitions WHERE game_id=?",
        )
        .bind(game_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
        if count >= MAX_CUSTOM {
            return Err("A game can have up to 500 custom achievements.".into());
        }
        let id = format!("custom-{}", uuid::Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO achievement_custom_definitions(game_id,achievement_id,display_name,description,hidden,icon_kind,icon_ref,position,created_at,updated_at) \
             VALUES(?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(game_id)
        .bind(&id)
        .bind(&input.name)
        .bind(&input.description)
        .bind(input.hidden)
        .bind(&input.icon_kind)
        .bind(&input.icon_ref)
        .bind(next)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(id)
    }

    pub async fn update_custom(
        &self,
        game_id: &str,
        achievement_id: &str,
        input: &CustomInput,
        now: i64,
    ) -> Result<(), String> {
        let input = validate(input)?;
        let changed = sqlx::query(
            "UPDATE achievement_custom_definitions SET display_name=?,description=?,hidden=?,icon_kind=?,icon_ref=?,updated_at=MAX(created_at,?) \
             WHERE game_id=? AND achievement_id=?",
        )
        .bind(&input.name)
        .bind(&input.description)
        .bind(input.hidden)
        .bind(&input.icon_kind)
        .bind(&input.icon_ref)
        .bind(now)
        .bind(game_id)
        .bind(achievement_id)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        if changed.rows_affected() != 1 {
            return Err("That custom achievement was not found.".into());
        }
        Ok(())
    }

    /// Removes one custom achievement and its tick; the others keep their order.
    pub async fn delete_custom(&self, game_id: &str, achievement_id: &str) -> Result<(), String> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        sqlx::query(
            "DELETE FROM achievement_manual_unlocks WHERE game_id=? AND source='custom' AND achievement_id=?",
        )
        .bind(game_id)
        .bind(achievement_id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        let removed = sqlx::query(
            "DELETE FROM achievement_custom_definitions WHERE game_id=? AND achievement_id=?",
        )
        .bind(game_id)
        .bind(achievement_id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        if removed.rows_affected() != 1 {
            return Err("That custom achievement was not found.".into());
        }
        tx.commit().await.map_err(db_error)?;
        Ok(())
    }

    /// Puts a game's custom achievements in the given order: every one of them, each once.
    pub async fn reorder_custom(
        &self,
        game_id: &str,
        order: &[String],
        now: i64,
    ) -> Result<(), String> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let existing: BTreeSet<String> = sqlx::query_scalar(
            "SELECT achievement_id FROM achievement_custom_definitions WHERE game_id=?",
        )
        .bind(game_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?
        .into_iter()
        .collect();
        let wanted: BTreeSet<String> = order.iter().cloned().collect();
        if wanted.len() != order.len() || wanted != existing {
            return Err("The new order must list every custom achievement once.".into());
        }
        for (position, id) in order.iter().enumerate() {
            sqlx::query(
                "UPDATE achievement_custom_definitions SET position=?,updated_at=MAX(created_at,?) WHERE game_id=? AND achievement_id=?",
            )
            .bind(position as i64)
            .bind(now)
            .bind(game_id)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        }
        tx.commit().await.map_err(db_error)?;
        Ok(())
    }

    /// Ticks (with a date, by default now) or unticks one achievement. A custom tick needs the custom
    /// achievement to exist; a manual tick is checked against the official list by the caller.
    pub async fn set_unlock(
        &self,
        game_id: &str,
        source: TickSource,
        achievement_id: &str,
        unlocked: bool,
        at: Option<i64>,
        now: i64,
    ) -> Result<(), String> {
        if achievement_id.trim().is_empty() || achievement_id.len() > 512 {
            return Err("That achievement was not found.".into());
        }
        if source == TickSource::Custom {
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM achievement_custom_definitions WHERE game_id=? AND achievement_id=?",
            )
            .bind(game_id)
            .bind(achievement_id)
            .fetch_one(&self.pool)
            .await
            .map_err(db_error)?;
            if exists != 1 {
                return Err("That custom achievement was not found.".into());
            }
        }
        if !unlocked {
            sqlx::query(
                "DELETE FROM achievement_manual_unlocks WHERE game_id=? AND source=? AND achievement_id=?",
            )
            .bind(game_id)
            .bind(source.text())
            .bind(achievement_id)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
            return Ok(());
        }
        let at = at.unwrap_or(now);
        if at < 0 || at > now.saturating_add(FUTURE_SLACK_MS) {
            return Err("The unlock date can't be in the future.".into());
        }
        sqlx::query(
            "INSERT INTO achievement_manual_unlocks(game_id,source,achievement_id,unlocked_at,created_at,updated_at) VALUES(?,?,?,?,?,?) \
             ON CONFLICT(game_id,source,achievement_id) DO UPDATE SET unlocked_at=excluded.unlocked_at,updated_at=MAX(achievement_manual_unlocks.created_at,excluded.updated_at)",
        )
        .bind(game_id)
        .bind(source.text())
        .bind(achievement_id)
        .bind(at)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    /// The ticks of one kind for a game: achievement → when.
    pub async fn unlocks(
        &self,
        game_id: &str,
        source: TickSource,
    ) -> Result<BTreeMap<String, i64>, String> {
        Ok(sqlx::query_as::<_, (String, i64)>(
            "SELECT achievement_id,unlocked_at FROM achievement_manual_unlocks WHERE game_id=? AND source=?",
        )
        .bind(game_id)
        .bind(source.text())
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?
        .into_iter()
        .collect())
    }

    /// Records unlocks as announced; returns the ones that were not announced before.
    pub async fn record_notices(
        &self,
        game_id: &str,
        achievement_ids: &[String],
        now: i64,
    ) -> Result<Vec<String>, String> {
        let mut fresh = Vec::new();
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        for id in achievement_ids {
            let inserted = sqlx::query(
                "INSERT OR IGNORE INTO achievement_unlock_notices(game_id,achievement_id,notified_at) VALUES(?,?,?)",
            )
            .bind(game_id)
            .bind(id)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
            if inserted.rows_affected() == 1 {
                fresh.push(id.clone());
            }
        }
        tx.commit().await.map_err(db_error)?;
        Ok(fresh)
    }

    pub async fn set_summary(
        &self,
        game_id: &str,
        source: SummarySource,
        total: usize,
        unlocked: usize,
        by_hand: usize,
        now: i64,
    ) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO achievement_game_summary(game_id,source,total,unlocked,by_hand,updated_at) VALUES(?,?,?,?,?,?) \
             ON CONFLICT(game_id) DO UPDATE SET source=excluded.source,total=excluded.total,unlocked=excluded.unlocked,by_hand=excluded.by_hand,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(source.text())
        .bind(total as i64)
        .bind(unlocked.min(total) as i64)
        .bind(by_hand.min(unlocked).min(total) as i64)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub async fn clear_summary(&self, game_id: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM achievement_game_summary WHERE game_id=?")
            .bind(game_id)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }

    /// The Steam account chosen for achievements on this PC (none: the most recent login).
    pub async fn steam_account(&self) -> Result<Option<u64>, String> {
        let value: Option<Option<i64>> = sqlx::query_scalar(
            "SELECT steam_account_id FROM achievement_settings WHERE singleton=1",
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(value.flatten().and_then(|id| u64::try_from(id).ok()))
    }

    /// Records whose Steam files are about to be read. When it is another account than last time, what
    /// `provider` read before belongs to someone else: those results are forgotten (the files still have
    /// them) and every game is due again. Ticks and corrections the person made are never touched.
    /// True when the account changed.
    pub async fn note_files_account(
        &self,
        provider: &str,
        account: u64,
        now: i64,
    ) -> Result<bool, String> {
        let account = i64::try_from(account).map_err(|_| "That Steam account is not valid.")?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let last: Option<i64> = sqlx::query_scalar::<_, Option<i64>>(
            "SELECT files_account_id FROM achievement_settings WHERE singleton=1",
        )
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?
        .flatten();
        if last == Some(account) {
            return Ok(false);
        }
        let changed = last.is_some();
        if changed {
            sqlx::query("DELETE FROM achievement_observations WHERE provider_id=?")
                .bind(provider)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            sqlx::query(
                "UPDATE achievement_sync_state SET last_attempt_at=NULL WHERE provider_id=?",
            )
            .bind(provider)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        }
        sqlx::query(
            "INSERT INTO achievement_settings(singleton,files_account_id,updated_at) VALUES(1,?,?) \
             ON CONFLICT(singleton) DO UPDATE SET files_account_id=excluded.files_account_id,updated_at=excluded.updated_at",
        )
        .bind(account)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(changed)
    }

    pub async fn set_steam_account(&self, account: Option<u64>, now: i64) -> Result<(), String> {
        let account = match account {
            Some(id) if id == 0 || id > u64::from(u32::MAX) => {
                return Err("That Steam account is not valid.".into())
            }
            Some(id) => Some(id as i64),
            None => None,
        };
        sqlx::query(
            "INSERT INTO achievement_settings(singleton,steam_account_id,updated_at) VALUES(1,?,?) \
             ON CONFLICT(singleton) DO UPDATE SET steam_account_id=excluded.steam_account_id,updated_at=excluded.updated_at",
        )
        .bind(account)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }
}

fn validate(input: &CustomInput) -> Result<CustomInput, String> {
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err("A custom achievement needs a name of up to 120 characters.".into());
    }
    let description = input
        .description
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    if description
        .as_deref()
        .is_some_and(|text| text.chars().count() > 500)
    {
        return Err("A description can be up to 500 characters.".into());
    }
    let icon_ref = match input.icon_kind.as_str() {
        "none" => None,
        "builtin" => {
            let name = input.icon_ref.as_deref().unwrap_or_default();
            if !BUILTIN_ICONS.contains(&name) {
                return Err("That icon is not one of the built-in icons.".into());
            }
            Some(name.to_owned())
        }
        "file" => {
            let path = input.icon_ref.as_deref().unwrap_or_default();
            if path.is_empty()
                || path.len() > 256
                || path.contains("..")
                || path.contains(':')
                || path.starts_with(['/', '\\'])
            {
                return Err("That picture could not be used.".into());
            }
            Some(path.to_owned())
        }
        _ => return Err("That icon is not supported.".into()),
    };
    Ok(CustomInput {
        name: name.to_owned(),
        description,
        hidden: input.hidden,
        icon_kind: input.icon_kind.clone(),
        icon_ref,
    })
}

fn db_error(_: sqlx::Error) -> String {
    "Achievement data could not be read or written.".into()
}
