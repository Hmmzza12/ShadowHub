//! Provenance-aware transactions. Network calls never hold a database transaction.
use super::metadata_snapshot::*;
use crate::domain::{metadata::validate_field, FieldUpdate, MetadataPatch};
use serde::Serialize;
use sqlx::{Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

#[derive(Clone)]
pub struct MetadataStore(pub SqlitePool);

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveField {
    pub field_name: String,
    pub value_json: Option<String>,
    pub provenance_kind: String,
    pub provider_id: Option<String>,
    pub updated_at: i64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDetails {
    pub game_id: String,
    pub title: String,
    pub revision: i64,
    pub collection: Option<CollectionEntry>,
    pub fields: Vec<EffectiveField>,
    pub matches: Vec<ProviderMatch>,
    pub artwork: Vec<ArtworkAsset>,
    pub refresh: Vec<RefreshState>,
    pub audit: Vec<MetadataAudit>,
}
pub fn now() -> Result<i64, String> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|t| i64::try_from(t.as_millis()).ok())
        .ok_or("The system clock is invalid.".into())
}
pub fn db_error(_: sqlx::Error) -> String {
    "The metadata transaction could not be completed.".into()
}
pub(crate) async fn bump(tx: &mut Transaction<'_, Sqlite>, now: i64) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE library_meta SET library_revision=library_revision+1,updated_at=? WHERE singleton=1").bind(now).execute(&mut **tx).await?;
    Ok(())
}
impl MetadataStore {
    async fn write(&self, expected: Option<i64>) -> Result<Transaction<'_, Sqlite>, String> {
        let mut tx = self.0.begin().await.map_err(db_error)?;
        sqlx::query("UPDATE library_meta SET library_revision=library_revision WHERE singleton=1")
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        let revision: i64 =
            sqlx::query_scalar("SELECT library_revision FROM library_meta WHERE singleton=1")
                .fetch_one(&mut *tx)
                .await
                .map_err(db_error)?;
        if expected.is_some_and(|e| e != revision) {
            return Err("The library changed. Refresh and try again.".into());
        }
        Ok(tx)
    }
    pub async fn details(&self, game: &str) -> Result<GameDetails, String> {
        let mut tx = self.0.begin().await.map_err(db_error)?;
        let title = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(game)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
        let result=GameDetails { game_id:game.into(),title,
            revision:sqlx::query_scalar("SELECT library_revision FROM library_meta WHERE singleton=1").fetch_one(&mut *tx).await.map_err(db_error)?,
            collection:sqlx::query_as("SELECT * FROM collection_entries WHERE game_id=?").bind(game).fetch_optional(&mut *tx).await.map_err(db_error)?,
            fields:sqlx::query_as("SELECT v.field_name,v.value_json,p.provenance_kind,p.provider_id,p.updated_at FROM metadata_values v JOIN field_provenance p USING(game_id,field_name) WHERE v.game_id=? ORDER BY v.field_name").bind(game).fetch_all(&mut *tx).await.map_err(db_error)?,
            matches:sqlx::query_as("SELECT * FROM provider_matches WHERE game_id=? ORDER BY provider_id").bind(game).fetch_all(&mut *tx).await.map_err(db_error)?,
            artwork:sqlx::query_as("SELECT * FROM artwork_assets WHERE game_id=? ORDER BY kind,selected DESC,id LIMIT 100").bind(game).fetch_all(&mut *tx).await.map_err(db_error)?,
            refresh:sqlx::query_as("SELECT * FROM metadata_refresh WHERE game_id=? ORDER BY provider_id").bind(game).fetch_all(&mut *tx).await.map_err(db_error)?,
            audit:sqlx::query_as("SELECT * FROM metadata_audit WHERE game_id=? ORDER BY recorded_at DESC,id LIMIT 50").bind(game).fetch_all(&mut *tx).await.map_err(db_error)?,
        };
        tx.commit().await.map_err(db_error)?;
        Ok(result)
    }
    pub async fn add_manual(&self, title: &str) -> Result<String, String> {
        if title.trim().is_empty() || title.len() > 512 || title.contains('\0') {
            return Err("Enter a title of 1–512 characters.".into());
        }
        let now = now()?;
        let id = Uuid::new_v4().to_string();
        let mut tx = self.write(None).await?;
        sqlx::query("INSERT INTO games VALUES(?,?,?,?,?)")
            .bind(&id)
            .bind(title.trim())
            .bind(title.trim().to_lowercase())
            .bind(now)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        sqlx::query("INSERT INTO field_provenance VALUES(?,'title','user',NULL,NULL,?)")
            .bind(&id)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        sqlx::query("INSERT INTO collection_entries VALUES(?,0,'wanted',0,?)")
            .bind(&id)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        bump(&mut tx, now).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(id)
    }
    pub async fn collection(&self, entry: CollectionEntry, expected: i64) -> Result<(), String> {
        if entry
            .status
            .as_deref()
            .is_some_and(|s| !matches!(s, "wanted" | "backlog" | "playing" | "completed"))
        {
            return Err("Invalid collection state.".into());
        }
        let mut tx = self.write(Some(expected)).await?;
        let now = now()?;
        sqlx::query("INSERT INTO collection_entries VALUES(?,?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET favorite=excluded.favorite,status=excluded.status,hidden=excluded.hidden,updated_at=excluded.updated_at").bind(&entry.game_id).bind(entry.favorite).bind(entry.status).bind(entry.hidden).bind(now).execute(&mut *tx).await.map_err(db_error)?;
        bump(&mut tx, now).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }
    pub async fn correct(
        &self,
        game: &str,
        field: &str,
        value: Option<&str>,
        expected: i64,
    ) -> Result<(), String> {
        if field == "title" {
            if !value.is_some_and(|s| !s.trim().is_empty() && s.len() <= 512 && !s.contains('\0')) {
                return Err("A title cannot be empty.".into());
            }
        } else {
            validate_field(field, value)?;
        }
        let mut tx = self.write(Some(expected)).await?;
        let now = now()?;
        let previous: Option<String> = if field == "title" {
            sqlx::query_scalar("SELECT title FROM games WHERE id=?")
                .bind(game)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_error)?
        } else {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT value_json FROM metadata_values WHERE game_id=? AND field_name=?",
            )
            .bind(game)
            .bind(field)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?
            .flatten()
        };
        archive(&mut tx,game,game,field,&serde_json::json!({"previous":previous,"replacement":value,"action":"user_correction"}).to_string(),now).await.map_err(db_error)?;
        set_field(&mut tx, game, field, value, None, now)
            .await
            .map_err(db_error)?;
        bump(&mut tx, now).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }
    pub async fn choose_match(
        &self,
        game: &str,
        provider: &str,
        id: Option<&str>,
        manual: bool,
        expected: Option<i64>,
    ) -> Result<ProviderMatch, String> {
        if provider.is_empty()
            || provider.len() > 128
            || id.is_some_and(|s| s.is_empty() || s.len() > 512)
            || (id.is_none() && !manual)
        {
            return Err("Invalid provider match.".into());
        }
        let mut tx = self.write(expected).await?;
        let now = now()?;
        let old: Option<ProviderMatch> =
            sqlx::query_as("SELECT * FROM provider_matches WHERE game_id=? AND provider_id=?")
                .bind(game)
                .bind(provider)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_error)?;
        if !manual && old.is_some() {
            return Err("A match decision already exists.".into());
        }
        if let Some(old) = &old {
            archive(
                &mut tx,
                game,
                game,
                "provider_match",
                &serde_json::to_string(old).map_err(|_| "Invalid match")?,
                now,
            )
            .await
            .map_err(db_error)?;
        }
        // The per-match version protects an in-flight fetch even within the same millisecond.
        let stamp = old
            .as_ref()
            .map_or(now, |o| now.max(o.updated_at.saturating_add(1)));
        sqlx::query("INSERT INTO provider_matches VALUES(?,?,?,?,?,?) ON CONFLICT(game_id,provider_id) DO UPDATE SET match_id=excluded.match_id,manual=excluded.manual,disabled=excluded.disabled,updated_at=excluded.updated_at").bind(game).bind(provider).bind(id).bind(manual).bind(id.is_none()).bind(stamp).execute(&mut *tx).await.map_err(db_error)?;
        // Identity evidence from a removed/changed match must not attach a future import.
        sqlx::query("DELETE FROM catalogue_identifiers WHERE game_id=?")
            .bind(game)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        bump(&mut tx, now).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(ProviderMatch {
            game_id: game.into(),
            provider_id: provider.into(),
            match_id: id.map(Into::into),
            manual,
            disabled: id.is_none(),
            updated_at: stamp,
        })
    }
    pub async fn apply(
        &self,
        selected: &ProviderMatch,
        patch: MetadataPatch,
    ) -> Result<(), String> {
        for (field, value) in &patch.fields {
            match value {
                FieldUpdate::Set(v) => validate_field(field, Some(v))?,
                FieldUpdate::Clear => validate_field(field, None)?,
                FieldUpdate::NoChange => {}
            }
        }
        if patch.artwork.len() > 80 || patch.identifiers.len() > 128 {
            return Err("Provider result exceeds limits.".into());
        }
        for a in &patch.artwork {
            validate_artwork_url(&a.url)?;
            if !matches!(
                a.kind.as_str(),
                "cover" | "hero" | "logo" | "icon" | "screenshot"
            ) || a.attribution.is_empty()
                || a.attribution.len() > 2048
            {
                return Err("Invalid artwork candidate.".into());
            }
        }
        let mut tx = self.write(None).await?;
        let now = now()?;
        let current: Option<ProviderMatch> =
            sqlx::query_as("SELECT * FROM provider_matches WHERE game_id=? AND provider_id=?")
                .bind(&selected.game_id)
                .bind(&selected.provider_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_error)?;
        if current.as_ref() != Some(selected) || selected.disabled {
            return Err("The selected match changed; stale result discarded.".into());
        }
        let game = &selected.game_id;
        let provider = &selected.provider_id;
        // Provider titles are suggestions; imported/user titles retain their identity context.
        for (field, update) in patch.fields {
            let value = match update {
                FieldUpdate::NoChange => continue,
                FieldUpdate::Set(v) => Some(v),
                FieldUpdate::Clear => None,
            };
            sqlx::query("INSERT INTO metadata_observations VALUES(?,?,?,?,?,?) ON CONFLICT(game_id,provider_id,field_name) DO UPDATE SET match_id=excluded.match_id,value_json=excluded.value_json,observed_at=excluded.observed_at").bind(game).bind(provider).bind(&selected.match_id).bind(&field).bind(&value).bind(now).execute(&mut *tx).await.map_err(db_error)?;
            let kind: Option<String> = sqlx::query_scalar(
                "SELECT provenance_kind FROM field_provenance WHERE game_id=? AND field_name=?",
            )
            .bind(game)
            .bind(&field)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
            if kind.as_deref() != Some("user") {
                set_field(&mut tx, game, &field, value.as_deref(), Some(provider), now)
                    .await
                    .map_err(db_error)?;
            }
        }
        // Replace only disposable candidate records after a successful fetch. Selected
        // and manual art (and every cached file) survive partial/network failures.
        if !patch.artwork.is_empty() {
            sqlx::query("DELETE FROM artwork_assets WHERE game_id=? AND provider_id=? AND selected=0 AND manual=0")
                .bind(game).bind(provider).execute(&mut *tx).await.map_err(db_error)?;
        }
        for a in patch.artwork {
            sqlx::query("INSERT OR IGNORE INTO artwork_assets VALUES(?,?,?,?,?,NULL,?,0,0,?)")
                .bind(Uuid::new_v4().to_string())
                .bind(game)
                .bind(provider)
                .bind(a.kind)
                .bind(a.url)
                .bind(a.attribution)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        // Only a source-free, confirmed catalogue record gains attachment evidence.
        let sources: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM game_sources WHERE game_id=?")
            .bind(game)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
        if sources == 0 && selected.manual {
            for id in patch.identifiers {
                if id.namespace.is_empty()
                    || id.namespace.len() > 128
                    || id.value.is_empty()
                    || id.value.len() > 512
                {
                    return Err("Invalid identity evidence.".into());
                }
                sqlx::query("INSERT OR IGNORE INTO catalogue_identifiers VALUES(?,?,?)")
                    .bind(game)
                    .bind(id.namespace)
                    .bind(id.value)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_error)?;
            }
        }
        bump(&mut tx, now).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }
    pub async fn mark_refresh(
        &self,
        game: &str,
        provider: &str,
        state: &str,
        code: Option<&str>,
    ) -> Result<(), String> {
        let now = now()?;
        sqlx::query("INSERT INTO metadata_refresh VALUES(?,?,?,?,?,?) ON CONFLICT(game_id,provider_id) DO UPDATE SET state=excluded.state,error_code=excluded.error_code,last_success_at=COALESCE(excluded.last_success_at,metadata_refresh.last_success_at),updated_at=excluded.updated_at").bind(game).bind(provider).bind(state).bind(code).bind(if state=="completed"{Some(now)}else{None}).bind(now).execute(&self.0).await.map_err(db_error)?;
        Ok(())
    }
}
pub(crate) async fn archive(
    tx: &mut Transaction<'_, Sqlite>,
    game: &str,
    original: &str,
    field: &str,
    payload: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO metadata_audit VALUES(?,?,?,?,?,?)")
        .bind(Uuid::new_v4().to_string())
        .bind(game)
        .bind(original)
        .bind(field)
        .bind(payload)
        .bind(now)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
pub(crate) async fn set_field(
    tx: &mut Transaction<'_, Sqlite>,
    game: &str,
    field: &str,
    value: Option<&str>,
    provider: Option<&str>,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO field_provenance VALUES(?,?,?,NULL,?,?) ON CONFLICT(game_id,field_name) DO UPDATE SET provenance_kind=excluded.provenance_kind,game_source_id=NULL,provider_id=excluded.provider_id,updated_at=excluded.updated_at").bind(game).bind(field).bind(if provider.is_some(){"provider"}else{"user"}).bind(provider).bind(now).execute(&mut **tx).await?;
    if field == "title" {
        let title = value.unwrap_or_default();
        sqlx::query("UPDATE games SET title=?,title_sort=?,updated_at=? WHERE id=?")
            .bind(title)
            .bind(title.to_lowercase())
            .bind(now)
            .bind(game)
            .execute(&mut **tx)
            .await?;
    } else {
        sqlx::query("INSERT INTO metadata_values VALUES(?,?,?) ON CONFLICT(game_id,field_name) DO UPDATE SET value_json=excluded.value_json").bind(game).bind(field).bind(value).execute(&mut **tx).await?;
    }
    Ok(())
}
