use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionTracking {
    pub session_id: String,
    pub game_source_id: String,
    pub state: String,
    pub last_observed_at: i64,
    pub end_reason: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportedPlaytime {
    pub game_source_id: String,
    pub reported_ms: i64,
    pub observed_at: i64,
    pub provenance: String,
    /// When the store says the game was last played (ms); null when it did not say.
    #[serde(default)]
    pub last_played_at: Option<i64>,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaytimeCorrection {
    pub id: String,
    pub game_id: String,
    pub delta_ms: i64,
    pub reason: String,
    pub created_at: i64,
    pub reverses_id: Option<String>,
}

pub const MAX_PLAYTIME_MS: i64 = 3_155_760_000_000;

#[derive(Clone)]
pub struct PlaytimeStore(pub SqlitePool);

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub id: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub game_source_id: Option<String>,
    pub state: String,
    pub end_reason: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaytimeView {
    pub local_ms: i64,
    pub corrections_ms: i64,
    pub sessions: Vec<SessionView>,
    pub reported: Vec<ReportedPlaytime>,
    pub corrections: Vec<PlaytimeCorrection>,
}
pub fn now_ms() -> Result<i64, String> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "System clock is invalid.".to_string())
        .and_then(|t| i64::try_from(t.as_millis()).map_err(|_| "System clock overflow.".into()))
}
fn database_error(_: sqlx::Error) -> String {
    "The playtime database operation failed; tracking may be incomplete.".into()
}
async fn bump(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>) -> Result<(), String> {
    sqlx::query(
        "UPDATE library_meta SET library_revision=library_revision+1,updated_at=MAX(updated_at,?)",
    )
    .bind(now_ms()?)
    .execute(&mut **tx)
    .await
    .map_err(database_error)?;
    Ok(())
}
impl PlaytimeStore {
    pub async fn start(&self, association: &str, at: i64) -> Result<String, String> {
        if at < 0 {
            return Err("Invalid session start timestamp.".into());
        }
        let mut tx = self.0.begin().await.map_err(database_error)?;
        sqlx::query("UPDATE library_meta SET library_revision=library_revision")
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        let game: String = sqlx::query_scalar("SELECT game_id FROM game_sources WHERE id=?")
            .bind(association)
            .fetch_one(&mut *tx)
            .await
            .map_err(database_error)?;
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO play_sessions VALUES(?,?,?,NULL,?)")
            .bind(&id)
            .bind(game)
            .bind(at)
            .bind(at)
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        sqlx::query("INSERT INTO session_tracking VALUES(?,?,'running',?,NULL)")
            .bind(&id)
            .bind(association)
            .bind(at)
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        bump(&mut tx).await?;
        tx.commit().await.map_err(database_error)?;
        Ok(id)
    }
    pub async fn observe(&self, session: &str, at: i64) -> Result<(), String> {
        let result=sqlx::query("UPDATE session_tracking SET last_observed_at=? WHERE session_id=? AND state='running' AND last_observed_at<=?").bind(at).bind(session).bind(at).execute(&self.0).await.map_err(database_error)?;
        if result.rows_affected() != 1 {
            return Err(
                "Tracking timestamp moved backwards or session is no longer active.".into(),
            );
        }
        Ok(())
    }
    pub async fn finish(
        &self,
        session: &str,
        interrupted: bool,
        reason: &str,
    ) -> Result<(), String> {
        let mut tx = self.0.begin().await.map_err(database_error)?;
        sqlx::query("UPDATE play_sessions SET ended_at=(SELECT last_observed_at FROM session_tracking WHERE session_id=?) WHERE id=? AND ended_at IS NULL").bind(session).bind(session).execute(&mut *tx).await.map_err(database_error)?;
        sqlx::query("UPDATE session_tracking SET state=?,end_reason=? WHERE session_id=? AND state='running'").bind(if interrupted {"interrupted"}else{"completed"}).bind(reason).bind(session).execute(&mut *tx).await.map_err(database_error)?;
        bump(&mut tx).await?;
        tx.commit().await.map_err(database_error)?;
        Ok(())
    }
    pub async fn recover(&self) -> Result<(), String> {
        let sessions: Vec<String> =
            sqlx::query_scalar("SELECT session_id FROM session_tracking WHERE state='running'")
                .fetch_all(&self.0)
                .await
                .map_err(database_error)?;
        for id in sessions {
            self.finish(&id,true,"Tracking stopped before exit was observed; time ends at the last durable observation. Correct manually if needed.").await?;
        }
        Ok(())
    }
    pub async fn view(&self, game: &str) -> Result<PlaytimeView, String> {
        let mut tx = self.0.begin().await.map_err(database_error)?;
        let duration:i64=sqlx::query_scalar("SELECT COALESCE(SUM(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at),0) FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id WHERE p.game_id=?").bind(game).fetch_one(&mut *tx).await.map_err(database_error)?;
        let corrections_ms: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(delta_ms),0) FROM playtime_corrections WHERE game_id=?",
        )
        .bind(game)
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
        let sessions=sqlx::query_as("SELECT p.id,p.started_at,p.ended_at,t.game_source_id,COALESCE(t.state,CASE WHEN p.ended_at IS NULL THEN 'interrupted' ELSE 'legacy' END) AS state,t.end_reason FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id WHERE p.game_id=? ORDER BY p.started_at DESC,p.id LIMIT 100").bind(game).fetch_all(&mut *tx).await.map_err(database_error)?;
        let reported=sqlx::query_as("SELECT r.* FROM reported_playtime r JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=? ORDER BY r.game_source_id").bind(game).fetch_all(&mut *tx).await.map_err(database_error)?;
        let corrections=sqlx::query_as("SELECT * FROM playtime_corrections WHERE game_id=? ORDER BY created_at DESC,id LIMIT 100").bind(game).fetch_all(&mut *tx).await.map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        let local_ms = duration
            .checked_add(corrections_ms)
            .ok_or("Playtime total exceeds supported range.")?;
        Ok(PlaytimeView {
            local_ms,
            corrections_ms,
            sessions,
            reported,
            corrections,
        })
    }
    pub async fn correct(
        &self,
        game: &str,
        delta: i64,
        reason: &str,
        reverse: Option<&str>,
        confirmed: bool,
    ) -> Result<(), String> {
        if !confirmed
            || delta == 0
            || delta.unsigned_abs() > MAX_PLAYTIME_MS as u64
            || reason.trim().is_empty()
            || reason.chars().count() > 512
        {
            return Err(
                "Confirm a nonzero bounded adjustment and a reason (1–512 characters).".into(),
            );
        }
        let mut tx = self.0.begin().await.map_err(database_error)?;
        sqlx::query("UPDATE library_meta SET library_revision=library_revision")
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        if let Some(id) = reverse {
            let old: PlaytimeCorrection =
                sqlx::query_as("SELECT * FROM playtime_corrections WHERE id=?")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(database_error)?;
            if old.game_id != game || old.delta_ms != -delta || old.reverses_id.is_some() {
                return Err("Invalid correction reversal.".into());
            }
        }
        let total:i64=sqlx::query_scalar("SELECT (SELECT COALESCE(SUM(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at),0) FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id WHERE p.game_id=?) + (SELECT COALESCE(SUM(delta_ms),0) FROM playtime_corrections WHERE game_id=?)").bind(game).bind(game).fetch_one(&mut *tx).await.map_err(database_error)?;
        if total
            .checked_add(delta)
            .is_none_or(|n| !(0..=MAX_PLAYTIME_MS).contains(&n))
        {
            return Err("Correction would create a negative or excessive total.".into());
        }
        sqlx::query("INSERT INTO playtime_corrections VALUES(?,?,?,?,?,?)")
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(game)
            .bind(delta)
            .bind(reason.trim())
            .bind(now_ms()?)
            .bind(reverse)
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
        bump(&mut tx).await?;
        tx.commit().await.map_err(database_error)?;
        Ok(())
    }
}
