use std::collections::BTreeSet;

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use crate::domain::{
    AchievementProviderKind, AchievementSnapshot, AchievementUnlockState, GameIdentity,
    SourceGameRef, SteamApp,
};

#[derive(Clone)]
pub struct AchievementStore {
    pool: SqlitePool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AchievementSyncView {
    pub state: String,
    pub completeness: String,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub last_attempt_at: Option<i64>,
    pub last_success_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AchievementItemView {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub hidden: bool,
    pub state: String,
    pub evidence_kind: String,
    pub user_corrected: bool,
    pub unlocked_at: Option<i64>,
    pub global_percent: Option<f64>,
    pub progress_current: Option<f64>,
    pub progress_target: Option<f64>,
    pub icon_path: Option<String>,
    pub icon_locked_path: Option<String>,
    /// A custom achievement's icon from the built-in set (drawn by the page).
    pub builtin_icon: Option<String>,
    /// A trophy's grade (platinum, gold, silver, bronze), when its list has grades.
    pub grade: Option<String>,
    /// What the achievement is worth, when its list has points.
    pub points: Option<i64>,
    /// When it was unlocked in hardcore mode, when its list tells hardcore apart.
    pub hardcore_unlocked_at: Option<i64>,
    /// The tag this row shows when it differs from its list's (LOCAL: unlocked by a local achievement file
    /// added to the list); worked out when the page is built, never stored.
    pub badge: Option<String>,
}

#[derive(FromRow)]
struct ItemRow {
    achievement_id: String,
    display_name: String,
    description: Option<String>,
    hidden: bool,
    provider_kind: String,
    unlock_state: Option<String>,
    unlocked_at: Option<i64>,
    progress_current: Option<f64>,
    progress_target: Option<f64>,
    global_percent: Option<f64>,
    icon_path: Option<String>,
    icon_locked_path: Option<String>,
    correction_state: Option<String>,
    grade: Option<String>,
    points: Option<i64>,
    hardcore_unlocked_at: Option<i64>,
}

impl AchievementStore {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn register_provider(
        &self,
        id: &str,
        display_name: &str,
        kind: AchievementProviderKind,
        now: i64,
    ) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO achievement_providers(id,display_name,provider_kind,updated_at) VALUES(?,?,?,?) \
             ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,provider_kind=excluded.provider_kind,updated_at=excluded.updated_at",
        )
        .bind(id)
        .bind(display_name)
        .bind(kind_text(kind))
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub async fn game_identity(&self, game_id: &str) -> Result<GameIdentity, String> {
        let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games WHERE id=?")
            .bind(game_id)
            .fetch_one(&self.pool)
            .await
            .map_err(db_error)?;
        if exists != 1 {
            return Err("Game was not found.".into());
        }
        let sources = sqlx::query_as::<_, (String, String)>(
            "SELECT source_instance_id,external_id FROM game_sources WHERE game_id=? ORDER BY source_instance_id,external_id",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?
        .into_iter()
        .map(|(source_instance_id, source_game_id)| SourceGameRef {
            source_instance_id: source_instance_id.as_str().into(),
            source_game_id,
        })
        .collect();
        let steam_app = self.steam_app(game_id).await?;
        let identifiers = sqlx::query_as::<_, (String, String)>(
            "SELECT DISTINCT si.namespace,si.value FROM source_identifiers si \
             JOIN game_sources gs ON gs.id=si.game_source_id WHERE gs.game_id=? \
             ORDER BY si.namespace,si.value LIMIT 64",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?
        .into_iter()
        .map(|(namespace, value)| crate::domain::ExternalIdentifier { namespace, value })
        .collect::<Vec<_>>();
        // The system an emulator game is for (from its ROM folder): for providers only, never stored as
        // an identifier (two games of one system must not merge).
        let mut identifiers = identifiers;
        identifiers.extend(
            sqlx::query_scalar::<_, String>(
                "SELECT DISTINCT rs.platform FROM game_sources gs JOIN rom_groups g ON g.id=gs.external_id \
                 JOIN rom_sources rs ON rs.id=g.rom_source_id WHERE gs.game_id=? AND gs.source_instance_id=? LIMIT 8",
            )
            .bind(game_id)
            .bind(crate::sources::emulation::SOURCE_INSTANCE_ID)
            .fetch_all(&self.pool)
            .await
            .map_err(db_error)?
            .into_iter()
            .map(|value| crate::domain::ExternalIdentifier {
                namespace: crate::domain::EMULATION_PLATFORM.into(),
                value,
            }),
        );
        Ok(GameIdentity {
            canonical_id: game_id.into(),
            sources,
            steam_app,
            identifiers,
        })
    }

    /// The one Steam app a game is: from any Steam library source (whatever its source instance), else
    /// from the Store match the person linked to a game they added. Two different apps: none.
    pub async fn steam_app(&self, game_id: &str) -> Result<Option<SteamApp>, String> {
        let library: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id              WHERE gs.game_id=? AND si.source_type_id='steam' ORDER BY gs.external_id",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?;
        let parsed: BTreeSet<u32> = library
            .iter()
            .filter_map(|id| id.trim().parse::<u32>().ok())
            .filter(|id| *id > 0)
            .collect();
        if parsed.len() == 1 {
            return Ok(parsed.into_iter().next().map(|app_id| SteamApp {
                app_id,
                in_library: true,
            }));
        }
        if !parsed.is_empty() {
            return Ok(None);
        }
        let Some(matched) = self.matched_app(game_id).await? else {
            return Ok(None);
        };
        // A DLC has no achievements of its own: they are in its full game's list.
        let full: Option<String> = sqlx::query_scalar(
            "SELECT json_extract(payload_json,'$.fullGame') FROM game_info_cache WHERE app_id=?",
        )
        .bind(matched.to_string())
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?
        .flatten();
        Ok(Some(SteamApp {
            app_id: full
                .and_then(|id| id.parse::<u32>().ok())
                .filter(|id| *id > 0)
                .unwrap_or(matched),
            in_library: false,
        }))
    }

    /// The Steam app a game is matched to, exactly as matched (a DLC stays the DLC).
    pub async fn matched_app(&self, game_id: &str) -> Result<Option<u32>, String> {
        let matched: Option<String> = sqlx::query_scalar(
            "SELECT store_app_id FROM art_matches WHERE game_id=? AND linked=1 LIMIT 1",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(matched
            .and_then(|id| id.trim().parse::<u32>().ok())
            .filter(|id| *id > 0))
    }

    /// Whether any provider has ever stored achievements for this game.
    /// Whether anything that can know the person's unlocks was read before. Steam's public list cannot,
    /// so after it alone the first real read still only records.
    pub async fn has_definitions(&self, game_id: &str) -> Result<bool, String> {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM achievement_definitions WHERE game_id=? AND provider_id<>'steam-public-list')")
            .bind(game_id)
            .fetch_one(&self.pool)
            .await
            .map_err(db_error)
    }

    /// Whether the person removed the game from the library: its achievements are not read any more.
    pub async fn removed(&self, game_id: &str) -> bool {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM removed_games WHERE game_id=?")
            .bind(game_id)
            .fetch_one(&self.pool)
            .await
            .is_ok_and(|count| count > 0)
    }

    pub async fn game_title(&self, game_id: &str) -> Result<String, String> {
        sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)
            .map(|title: Option<String>| title.unwrap_or_else(|| "Game".into()))
    }

    pub async fn preference(&self, game_id: &str) -> Result<Option<String>, String> {
        sqlx::query_scalar(
            "SELECT provider_id FROM achievement_provider_preferences WHERE game_id=?",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)
        .map(Option::flatten)
    }

    pub async fn set_preference(
        &self,
        game_id: &str,
        provider_id: Option<&str>,
        now: i64,
    ) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO achievement_provider_preferences(game_id,provider_id,updated_at) VALUES(?,?,?) \
             ON CONFLICT(game_id) DO UPDATE SET provider_id=excluded.provider_id,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(provider_id)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub async fn begin_sync(
        &self,
        game_id: &str,
        provider_id: &str,
        now: i64,
    ) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO achievement_sync_state(game_id,provider_id,state,completeness,error_code,error_message,last_attempt_at,last_success_at,updated_at) \
             VALUES(?,?,'running','none',NULL,NULL,?,NULL,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET state='running',completeness='none',error_code=NULL,error_message=NULL,last_attempt_at=excluded.last_attempt_at,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(provider_id)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub async fn finish_without_snapshot(
        &self,
        game_id: &str,
        provider_id: &str,
        state: &str,
        code: Option<&str>,
        message: Option<&str>,
        now: i64,
    ) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO achievement_sync_state(game_id,provider_id,state,completeness,error_code,error_message,last_attempt_at,last_success_at,updated_at) \
             VALUES(?,?,?,'none',?,?,?,NULL,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET state=excluded.state,completeness='none',error_code=excluded.error_code,error_message=excluded.error_message,last_attempt_at=excluded.last_attempt_at,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(provider_id)
        .bind(state)
        .bind(code)
        .bind(message.map(truncate_message))
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub async fn apply(
        &self,
        game_id: &str,
        provider_id: &str,
        kind: AchievementProviderKind,
        snapshot: &AchievementSnapshot,
        complete: bool,
        message: Option<&str>,
    ) -> Result<(), String> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        Self::apply_in_transaction(
            &mut tx,
            game_id,
            provider_id,
            kind,
            snapshot,
            complete,
            message,
        )
        .await?;
        tx.commit().await.map_err(db_error)?;
        Ok(())
    }

    pub async fn apply_in_transaction(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        game_id: &str,
        provider_id: &str,
        kind: AchievementProviderKind,
        snapshot: &AchievementSnapshot,
        complete: bool,
        message: Option<&str>,
    ) -> Result<(), String> {
        validate_snapshot(snapshot)?;
        for definition in &snapshot.definitions {
            sqlx::query(
                "INSERT INTO achievement_definitions(game_id,provider_id,achievement_id,display_name,description,hidden,icon_url,icon_locked_url,icon_path,icon_locked_path,global_percent,observed_at) \
                 VALUES(?,?,?,?,?,?,?,?,NULL,NULL,?,?) \
                 ON CONFLICT(game_id,provider_id,achievement_id) DO UPDATE SET \
                 display_name=excluded.display_name,description=excluded.description,hidden=excluded.hidden, \
                 icon_path=CASE WHEN achievement_definitions.icon_url IS excluded.icon_url THEN achievement_definitions.icon_path ELSE NULL END, \
                 icon_locked_path=CASE WHEN achievement_definitions.icon_locked_url IS excluded.icon_locked_url THEN achievement_definitions.icon_locked_path ELSE NULL END, \
                 icon_url=excluded.icon_url,icon_locked_url=excluded.icon_locked_url, \
                 global_percent=COALESCE(excluded.global_percent,achievement_definitions.global_percent),observed_at=excluded.observed_at",
            )
            .bind(game_id)
            .bind(provider_id)
            .bind(&definition.id)
            .bind(&definition.display_name)
            .bind(&definition.description)
            .bind(definition.hidden)
            .bind(&definition.icon_url)
            .bind(&definition.icon_locked_url)
            .bind(definition.global_percent)
            .bind(snapshot.observed_at)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        }
        let definition_ids: BTreeSet<_> = snapshot.definitions.iter().map(|row| &row.id).collect();
        for observation in &snapshot.observations {
            if !definition_ids.contains(&observation.id) {
                return Err("Provider returned an observation without a definition.".into());
            }
            let (progress_current, progress_target) = observation.progress.unzip();
            let state = state_text(observation.state);
            sqlx::query(
                "INSERT INTO achievement_observations(game_id,provider_id,achievement_id,evidence_kind,unlock_state,unlocked_at,progress_current,progress_target,observed_at) \
                 VALUES(?,?,?,?,?,?,?,?,?) \
                 ON CONFLICT(game_id,provider_id,achievement_id,evidence_kind) DO UPDATE SET \
                 unlock_state=CASE WHEN achievement_observations.unlock_state='unlocked' THEN 'unlocked' ELSE excluded.unlock_state END, \
                 unlocked_at=COALESCE(achievement_observations.unlocked_at,excluded.unlocked_at), \
                 progress_current=CASE WHEN achievement_observations.unlock_state='unlocked' THEN achievement_observations.progress_current ELSE excluded.progress_current END, \
                 progress_target=CASE WHEN achievement_observations.unlock_state='unlocked' THEN achievement_observations.progress_target ELSE excluded.progress_target END, \
                 observed_at=MAX(achievement_observations.observed_at,excluded.observed_at)",
            )
            .bind(game_id)
            .bind(provider_id)
            .bind(&observation.id)
            .bind(kind_text(kind))
            .bind(state)
            .bind(observation.unlocked_at)
            .bind(progress_current)
            .bind(progress_target)
            .bind(snapshot.observed_at)
            .execute(&mut **tx)
            .await
            .map_err(db_error)?;
        }
        let state = if complete { "completed" } else { "incomplete" };
        let completeness = if complete { "complete" } else { "partial" };
        sqlx::query(
            "INSERT INTO achievement_sync_state(game_id,provider_id,state,completeness,error_code,error_message,last_attempt_at,last_success_at,updated_at) \
             VALUES(?,?,?,?,NULL,?,?,?,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET state=excluded.state,completeness=excluded.completeness,error_code=NULL,error_message=excluded.error_message,last_attempt_at=excluded.last_attempt_at,last_success_at=CASE WHEN excluded.state='completed' THEN excluded.last_success_at ELSE achievement_sync_state.last_success_at END,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(provider_id)
        .bind(state)
        .bind(completeness)
        .bind(message.map(truncate_message))
        .bind(snapshot.observed_at)
        .bind(complete.then_some(snapshot.observed_at))
        .bind(snapshot.observed_at)
        .execute(&mut **tx)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    /// Locks again what one provider said was unlocked for a game, when its evidence is gone. A read never
    /// does this by itself ([`Self::apply`] keeps an unlock). Corrections, ticks by hand and every other
    /// provider's unlocks stay.
    pub async fn clear_unlocks(
        &self,
        game_id: &str,
        provider_id: &str,
        now: i64,
    ) -> Result<u64, String> {
        sqlx::query(
            "UPDATE achievement_observations SET unlock_state='locked',unlocked_at=NULL, \
             progress_current=NULL,progress_target=NULL,observed_at=MAX(observed_at,?) \
             WHERE game_id=? AND provider_id=? AND unlock_state='unlocked'",
        )
        .bind(now)
        .bind(game_id)
        .bind(provider_id)
        .execute(&self.pool)
        .await
        .map(|done| done.rows_affected())
        .map_err(db_error)
    }

    pub async fn set_icon_path(
        &self,
        game_id: &str,
        provider_id: &str,
        achievement_id: &str,
        locked: bool,
        relative_path: &str,
    ) -> Result<(), String> {
        if locked {
            sqlx::query("UPDATE achievement_definitions SET icon_locked_path=? WHERE game_id=? AND provider_id=? AND achievement_id=?")
                .bind(relative_path)
                .bind(game_id)
                .bind(provider_id)
                .bind(achievement_id)
                .execute(&self.pool)
                .await
                .map_err(db_error)?;
        } else {
            sqlx::query("UPDATE achievement_definitions SET icon_path=? WHERE game_id=? AND provider_id=? AND achievement_id=?")
                .bind(relative_path)
                .bind(game_id)
                .bind(provider_id)
                .bind(achievement_id)
                .execute(&self.pool)
                .await
                .map_err(db_error)?;
        }
        Ok(())
    }

    /// Where each achievement's pictures come from: its id, the colour one and the grey one.
    pub async fn icon_urls(
        &self,
        game_id: &str,
        provider_id: &str,
    ) -> Result<Vec<(String, Option<String>, Option<String>)>, String> {
        sqlx::query_as(
            "SELECT achievement_id,icon_url,icon_locked_url FROM achievement_definitions WHERE game_id=? AND provider_id=?",
        )
        .bind(game_id)
        .bind(provider_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)
    }

    pub async fn items(
        &self,
        game_id: &str,
        provider_id: &str,
    ) -> Result<Vec<AchievementItemView>, String> {
        let rows = sqlx::query_as::<_, ItemRow>(
            "SELECT d.achievement_id,d.display_name,d.description,d.hidden,p.provider_kind, \
             o.unlock_state,o.unlocked_at,o.progress_current,o.progress_target,d.global_percent,d.icon_path,d.icon_locked_path, \
             (SELECT c.unlock_state FROM achievement_user_corrections c WHERE c.game_id=d.game_id AND c.provider_id=d.provider_id AND c.achievement_id=d.achievement_id AND NOT EXISTS(SELECT 1 FROM achievement_user_corrections r WHERE r.reverses_id=c.id) ORDER BY c.created_at DESC,c.id DESC LIMIT 1) AS correction_state, \
             x.grade,x.points,x.hardcore_unlocked_at \
             FROM achievement_definitions d JOIN achievement_providers p ON p.id=d.provider_id \
             LEFT JOIN achievement_observations o ON o.game_id=d.game_id AND o.provider_id=d.provider_id AND o.achievement_id=d.achievement_id AND o.evidence_kind=p.provider_kind \
             LEFT JOIN achievement_item_extras x ON x.game_id=d.game_id AND x.provider_id=d.provider_id AND x.achievement_id=d.achievement_id \
             WHERE d.game_id=? AND d.provider_id=? ORDER BY d.hidden,d.display_name COLLATE NOCASE,d.achievement_id",
        )
        .bind(game_id)
        .bind(provider_id)
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(rows
            .into_iter()
            .map(|row| {
                let corrected = row.correction_state.is_some();
                AchievementItemView {
                    id: row.achievement_id,
                    name: row.display_name,
                    description: row.description,
                    hidden: row.hidden,
                    state: row
                        .correction_state
                        .or(row.unlock_state)
                        .unwrap_or_else(|| "unknown".into()),
                    evidence_kind: if corrected {
                        "user".into()
                    } else {
                        row.provider_kind
                    },
                    user_corrected: corrected,
                    unlocked_at: row.unlocked_at,
                    global_percent: row.global_percent,
                    progress_current: row.progress_current,
                    progress_target: row.progress_target,
                    icon_path: row.icon_path,
                    icon_locked_path: row.icon_locked_path,
                    builtin_icon: None,
                    grade: row.grade,
                    points: row.points,
                    hardcore_unlocked_at: row.hardcore_unlocked_at,
                    badge: None,
                }
            })
            .collect())
    }

    pub async fn sync_view(
        &self,
        game_id: &str,
        provider_id: &str,
    ) -> Result<Option<AchievementSyncView>, String> {
        sqlx::query_as::<_, (String, String, Option<String>, Option<String>, Option<i64>, Option<i64>)>(
            "SELECT state,completeness,error_code,error_message,last_attempt_at,last_success_at FROM achievement_sync_state WHERE game_id=? AND provider_id=?",
        )
        .bind(game_id)
        .bind(provider_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)
        .map(|row| row.map(|(state, completeness, error_code, error_message, last_attempt_at, last_success_at)| AchievementSyncView { state, completeness, error_code, error_message, last_attempt_at, last_success_at }))
    }

    pub async fn correct(
        &self,
        game_id: &str,
        provider_id: &str,
        achievement_id: &str,
        unlocked: bool,
        reason: &str,
        now: i64,
    ) -> Result<(), String> {
        let reason = reason.trim();
        if reason.is_empty() || reason.len() > 512 {
            return Err("A correction reason between 1 and 512 characters is required.".into());
        }
        let kind: Option<String> = sqlx::query_scalar(
            "SELECT p.provider_kind FROM achievement_definitions d JOIN achievement_providers p ON p.id=d.provider_id WHERE d.game_id=? AND d.provider_id=? AND d.achievement_id=?",
        )
        .bind(game_id)
        .bind(provider_id)
        .bind(achievement_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        if kind.as_deref() != Some("local") {
            return Err("Achievements from a store can’t be changed by hand.".into());
        }
        sqlx::query("INSERT INTO achievement_user_corrections(id,game_id,provider_id,achievement_id,unlock_state,reason,created_at,reverses_id) VALUES(?,?,?,?,?,?,?,NULL)")
            .bind(Uuid::new_v4().to_string())
            .bind(game_id)
            .bind(provider_id)
            .bind(achievement_id)
            .bind(if unlocked { "unlocked" } else { "locked" })
            .bind(reason)
            .bind(now)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }
}

fn validate_snapshot(snapshot: &AchievementSnapshot) -> Result<(), String> {
    if snapshot.observed_at < 0
        || snapshot.definitions.len() > 10_000
        || snapshot.observations.len() > 10_000
    {
        return Err("Provider returned an invalid or oversized achievement snapshot.".into());
    }
    let mut ids = BTreeSet::new();
    for definition in &snapshot.definitions {
        if definition.id.trim().is_empty()
            || definition.id.len() > 512
            || definition.display_name.trim().is_empty()
            || definition.display_name.len() > 512
            || definition
                .description
                .as_ref()
                .is_some_and(|value| value.len() > 4096)
            || definition
                .global_percent
                .is_some_and(|value| !value.is_finite() || !(0.0..=100.0).contains(&value))
            || !ids.insert(definition.id.as_str())
        {
            return Err("Provider returned an invalid achievement definition.".into());
        }
        for url in [
            definition.icon_url.as_deref(),
            definition.icon_locked_url.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            crate::persistence::metadata_snapshot::validate_artwork_url(url)
                .map_err(|_| "Provider returned an unsafe achievement icon URL.".to_owned())?;
        }
    }
    let mut observations = BTreeSet::new();
    for observation in &snapshot.observations {
        if !ids.contains(observation.id.as_str())
            || !observations.insert(observation.id.as_str())
            || observation.unlocked_at.is_some_and(|value| value < 0)
            || (observation.unlocked_at.is_some()
                && observation.state != AchievementUnlockState::Unlocked)
            || observation.progress.is_some_and(|(current, target)| {
                !current.is_finite()
                    || !target.is_finite()
                    || current < 0.0
                    || target <= 0.0
                    || current > target
            })
        {
            return Err("Provider returned an invalid achievement observation.".into());
        }
    }
    Ok(())
}

fn kind_text(kind: AchievementProviderKind) -> &'static str {
    match kind {
        AchievementProviderKind::Official => "official",
        AchievementProviderKind::Local => "local",
    }
}

fn state_text(state: AchievementUnlockState) -> &'static str {
    match state {
        AchievementUnlockState::Unknown => "unknown",
        AchievementUnlockState::Locked => "locked",
        AchievementUnlockState::Unlocked => "unlocked",
    }
}

fn truncate_message(message: &str) -> String {
    message.chars().take(1024).collect()
}

fn db_error(_: sqlx::Error) -> String {
    "Achievement data could not be read or written.".into()
}
