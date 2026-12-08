//! Transactional canonical identity operations. No source/platform branches.
use sqlx::{Row, Sqlite, Transaction};
use std::collections::BTreeSet;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

#[derive(Clone)]
pub struct IdentityStore {
    pool: sqlx::SqlitePool,
}
#[derive(Debug, thiserror::Error)]
pub enum IdentityError {
    #[error("{0}")]
    Rejected(&'static str),
    #[error("The identity change could not be committed.")]
    Database(#[from] sqlx::Error),
}
impl IdentityStore {
    pub async fn preferred(
        &self,
        game: &str,
        source: Option<&str>,
        expected: u64,
    ) -> Result<(), IdentityError> {
        let mut tx = self.transaction(expected).await?;
        if let Some(source) = source {
            let valid: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM game_sources WHERE game_id=? AND id=?")
                    .bind(game)
                    .bind(source)
                    .fetch_one(&mut *tx)
                    .await?;
            if valid != 1 {
                return Err(IdentityError::Rejected(
                    "The preferred source must belong to this game.",
                ));
            }
            sqlx::query("INSERT INTO preferred_game_sources VALUES(?,?) ON CONFLICT(game_id) DO UPDATE SET game_source_id=excluded.game_source_id").bind(game).bind(source).execute(&mut *tx).await?;
        } else {
            sqlx::query("DELETE FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .execute(&mut *tx)
                .await?;
        }
        bump_revision(&mut tx, timestamp()?).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn split(
        &self,
        game: &str,
        selected: Vec<String>,
        expected: u64,
    ) -> Result<String, IdentityError> {
        let selected: BTreeSet<String> = {
            let unique: BTreeSet<_> = selected.iter().cloned().collect();
            if unique.is_empty() || unique.len() != selected.len() || unique.len() > 128 {
                return Err(IdentityError::Rejected(
                    "Select distinct source associations to split.",
                ));
            }
            unique
        };
        let mut tx = self.transaction(expected).await?;
        let all = associations(&mut tx, game).await?;
        let extra: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM field_provenance p WHERE game_id=? AND field_name!='title' AND NOT EXISTS(SELECT 1 FROM metadata_values v WHERE v.game_id=p.game_id AND v.field_name=p.field_name)",
        )
        .bind(game)
        .fetch_one(&mut *tx)
        .await?;
        if extra > 0 {
            return Err(IdentityError::Rejected(
                "Unsupported provenance fields prevent a safe split.",
            ));
        }
        if selected.len() >= all.len() || selected.iter().any(|id| !all.iter().any(|a| &a.id == id))
        {
            return Err(IdentityError::Rejected(
                "Select some, but not all, associations belonging to this game.",
            ));
        }
        let now = timestamp()?;
        let new_game = Uuid::new_v4().to_string();
        let first = selected.first().expect("non-empty selection");
        let original=sqlx::query("SELECT g.title,COALESCE(fp.provenance_kind,'system') AS kind,fp.game_source_id FROM games g LEFT JOIN field_provenance fp ON fp.game_id=g.id AND fp.field_name='title' WHERE g.id=?").bind(game).fetch_one(&mut *tx).await?;
        let kind: String = original.try_get("kind")?;
        let original_title: String = original.try_get("title")?;
        let provenance_source: Option<String> = original.try_get("game_source_id")?;
        let reported: Option<String> =
            sqlx::query_scalar("SELECT reported_title FROM game_sources WHERE id=?")
                .bind(first)
                .fetch_one(&mut *tx)
                .await?;
        let title = if kind == "user" {
            original_title.clone()
        } else {
            reported.unwrap_or_else(|| original_title.clone())
        };
        sqlx::query("INSERT INTO games VALUES(?,?,?,?,?)")
            .bind(&new_game)
            .bind(&title)
            .bind(title.to_lowercase())
            .bind(now)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        let preferred: Option<String> =
            sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .fetch_optional(&mut *tx)
                .await?;
        if preferred.as_ref().is_some_and(|id| selected.contains(id)) {
            sqlx::query("DELETE FROM preferred_game_sources WHERE game_id=?")
                .bind(game)
                .execute(&mut *tx)
                .await?;
        }
        for id in &selected {
            for other in all.iter().filter(|a| !selected.contains(&a.id)) {
                let (l, r) = ordered(id, &other.id);
                sqlx::query("INSERT INTO association_decisions VALUES(?,?,'separate','user','Explicit manual split',?) ON CONFLICT(left_id,right_id) DO UPDATE SET decision='separate',origin='user',reason=excluded.reason,decided_at=excluded.decided_at").bind(l).bind(r).bind(now).execute(&mut *tx).await?;
            }
            sqlx::query("UPDATE game_sources SET game_id=? WHERE id=?")
                .bind(&new_game)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE save_profiles SET game_id=?,active=0 WHERE game_source_id=?")
                .bind(&new_game)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        if provenance_source
            .as_ref()
            .is_some_and(|id| selected.contains(id))
        {
            sqlx::query("INSERT INTO merge_preserved_fields SELECT ?,?,?,'title',?,provenance_kind,game_source_id,provider_id,? FROM field_provenance WHERE game_id=? AND field_name='title'").bind(Uuid::new_v4().to_string()).bind(game).bind(game).bind(&original_title).bind(now).bind(game).execute(&mut *tx).await?;
            sqlx::query("UPDATE field_provenance SET provenance_kind='system',game_source_id=NULL,provider_id=NULL,updated_at=? WHERE game_id=? AND field_name='title'").bind(now).bind(game).execute(&mut *tx).await?;
        }
        sqlx::query("INSERT INTO field_provenance VALUES(?,'title',?,?,NULL,?)")
            .bind(&new_game)
            .bind(if kind == "user" { "user" } else { "source" })
            .bind(if kind == "user" { None } else { Some(first) })
            .bind(now)
            .execute(&mut *tx)
            .await?;
        if let Some(id) = preferred.filter(|id| selected.contains(id)) {
            sqlx::query("INSERT INTO preferred_game_sources VALUES(?,?)")
                .bind(&new_game)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        // Installations stay attached to associations. Ambiguous sessions and archived
        // user conflicts stay with the original game; never guess ownership.
        bump_revision(&mut tx, now).await?;
        tx.commit().await?;
        Ok(new_game)
    }
    pub fn new(pool: sqlx::SqlitePool) -> Self {
        Self { pool }
    }
    async fn transaction(&self, expected: u64) -> Result<Transaction<'_, Sqlite>, IdentityError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("UPDATE library_meta SET library_revision=library_revision WHERE singleton=1")
            .execute(&mut *tx)
            .await?;
        let revision: i64 =
            sqlx::query_scalar("SELECT library_revision FROM library_meta WHERE singleton=1")
                .fetch_one(&mut *tx)
                .await?;
        if u64::try_from(revision).ok() != Some(expected) {
            return Err(IdentityError::Rejected(
                "The library changed. Refresh the selection and try again.",
            ));
        }
        Ok(tx)
    }
    pub async fn merge(&self, games: Vec<String>, expected: u64) -> Result<String, IdentityError> {
        if games.len() < 2
            || games.len() > 32
            || games.iter().collect::<BTreeSet<_>>().len() != games.len()
        {
            return Err(IdentityError::Rejected(
                "Select between 2 and 32 distinct games.",
            ));
        }
        let mut tx = self.transaction(expected).await?;
        let mut count = 0;
        let mut local_profiles = BTreeSet::new();
        for game in &games {
            let scopes = sqlx::query_as::<_, (String, String)>(
                "SELECT pack_id,profile FROM local_bindings WHERE game_id=?",
            )
            .bind(game)
            .fetch_all(&mut *tx)
            .await?;
            for scope in scopes {
                if !local_profiles.insert(scope) {
                    return Err(IdentityError::Rejected("These games have separate local achievement histories for the same pack/profile. Merge is blocked to preserve both histories; disabling a pack does not erase its history."));
                }
            }
            let source_count = associations(&mut tx, game).await?.len();
            let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games WHERE id=?")
                .bind(game)
                .fetch_one(&mut *tx)
                .await?;
            if exists == 0 {
                return Err(IdentityError::Rejected("A selected game no longer exists."));
            }
            count += source_count;
        }
        if count > 128 {
            return Err(IdentityError::Rejected(
                "This merge has too many source associations.",
            ));
        }
        let now = timestamp()?;
        merge_records(&mut tx, &games, "user", "Explicit manual merge", now).await?;
        bump_revision(&mut tx, now).await?;
        tx.commit().await?;
        Ok(games[0].clone())
    }
}
fn timestamp() -> Result<i64, IdentityError> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .ok_or(IdentityError::Rejected("The system clock is invalid."))
}
async fn bump_revision(tx: &mut Transaction<'_, Sqlite>, now: i64) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE library_meta SET library_revision=library_revision+1,updated_at=? WHERE singleton=1").bind(now).execute(&mut **tx).await?;
    Ok(())
}

pub fn matching_key(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .filter(|c| !matches!(c, '™' | '®' | '©'))
        .collect();
    cleaned
        .nfkc()
        .flat_map(char::to_lowercase)
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace("game of the year edition", "goty edition")
}

pub(crate) async fn prepare_evidence(tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
    let rows=sqlx::query_as::<_,(String,String)>("SELECT id,reported_title FROM game_sources WHERE matching_key IS NULL AND reported_title IS NOT NULL").fetch_all(&mut **tx).await?;
    for (id, title) in rows {
        sqlx::query("UPDATE game_sources SET matching_key=? WHERE id=?")
            .bind(matching_key(&title))
            .bind(id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Association {
    id: String,
    source_instance_id: String,
    matching_key: Option<String>,
}
async fn associations(
    tx: &mut Transaction<'_, Sqlite>,
    game: &str,
) -> Result<Vec<Association>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id,source_instance_id,matching_key FROM game_sources WHERE game_id=? ORDER BY id",
    )
    .bind(game)
    .fetch_all(&mut **tx)
    .await
}

async fn compatible(
    tx: &mut Transaction<'_, Sqlite>,
    left: &str,
    right: &str,
) -> Result<bool, sqlx::Error> {
    let a = associations(tx, left).await?;
    let b = associations(tx, right).await?;
    let mut instances = BTreeSet::new();
    if a.iter()
        .chain(&b)
        .any(|a| !instances.insert(&a.source_instance_id))
    {
        return Ok(false);
    }
    for a in &a {
        for b in &b {
            let conflicting=sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM source_identifiers a JOIN source_identifiers b ON a.namespace=b.namespace AND a.value!=b.value WHERE a.game_source_id=? AND b.game_source_id=?").bind(&a.id).bind(&b.id).fetch_one(&mut **tx).await?;
            if conflicting > 0 {
                return Ok(false);
            }
            let (l, r) = ordered(&a.id, &b.id);
            let separated=sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM association_decisions WHERE left_id=? AND right_id=? AND decision='separate'").bind(l).bind(r).fetch_one(&mut **tx).await?;
            if separated > 0 {
                return Ok(false);
            }
            let shared=sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM source_identifiers a JOIN source_identifiers b ON a.namespace=b.namespace AND a.value=b.value WHERE a.game_source_id=? AND b.game_source_id=?").bind(&a.id).bind(&b.id).fetch_one(&mut **tx).await?;
            if shared > 0 {
                continue;
            }
            if a.matching_key.as_deref().is_none_or(str::is_empty)
                || a.matching_key != b.matching_key
            {
                return Ok(false);
            }
            let paths_a=sqlx::query_scalar::<_,String>("SELECT install_path FROM installations WHERE game_source_id=? AND state='installed' AND install_path IS NOT NULL").bind(&a.id).fetch_all(&mut **tx).await?;
            let paths_b=sqlx::query_scalar::<_,String>("SELECT install_path FROM installations WHERE game_source_id=? AND state='installed' AND install_path IS NOT NULL").bind(&b.id).fetch_all(&mut **tx).await?;
            let same = paths_a
                .iter()
                .any(|a| paths_b.iter().any(|b| path_key(a) == path_key(b)));
            if !same {
                return Ok(false);
            }
        }
    }
    Ok(!a.is_empty() && !b.is_empty())
}
fn path_key(path: &str) -> String {
    path.replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}
fn ordered<'a>(a: &'a str, b: &'a str) -> (&'a str, &'a str) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

pub(crate) async fn reconcile(
    tx: &mut Transaction<'_, Sqlite>,
    changed: &[(String, String)],
    now: i64,
) -> Result<bool, sqlx::Error> {
    prepare_evidence(tx).await?;
    let mut merged = false;
    for (instance, external) in changed {
        let game: String = sqlx::query_scalar(
            "SELECT game_id FROM game_sources WHERE source_instance_id=? AND external_id=?",
        )
        .bind(instance)
        .bind(external)
        .fetch_one(&mut **tx)
        .await?;
        let game = super::metadata_identity::attach_catalogue(tx, &game, now).await?;
        let candidates=sqlx::query_scalar::<_,String>("SELECT DISTINCT b.game_id FROM game_sources a JOIN game_sources b ON b.matching_key=a.matching_key WHERE a.game_id=? AND b.game_id!=a.game_id UNION SELECT DISTINCT b.game_id FROM game_sources a JOIN source_identifiers ai ON ai.game_source_id=a.id JOIN source_identifiers bi ON bi.namespace=ai.namespace AND bi.value=ai.value JOIN game_sources b ON b.id=bi.game_source_id WHERE a.game_id=? AND b.game_id!=a.game_id ORDER BY 1 LIMIT 51")
            .bind(&game).bind(&game).fetch_all(&mut **tx).await?;
        if candidates.len() > 50 {
            continue;
        }
        let mut instances = BTreeSet::new();
        let mut ambiguous = false;
        for candidate in std::iter::once(&game).chain(candidates.iter()) {
            for association in associations(tx, candidate).await? {
                if !instances.insert(association.source_instance_id) {
                    ambiguous = true;
                }
            }
        }
        if ambiguous {
            continue;
        }
        let mut group = vec![game];
        for candidate in candidates {
            if compatible(tx, &group[0], &candidate).await? {
                group.push(candidate);
            }
        }
        if group.len() < 2 {
            continue;
        }
        // Every pair must agree. Ambiguous candidates are left separate rather than greedily picked.
        let mut safe = true;
        for i in 0..group.len() {
            for j in i + 1..group.len() {
                if !compatible(tx, &group[i], &group[j]).await? {
                    safe = false;
                }
            }
        }
        if !safe {
            continue;
        }
        group.sort();
        merge_records(
            tx,
            &group,
            "automatic",
            "Trusted shared identifier (100), or matching title plus identical installed path (90)",
            now,
        )
        .await?;
        merged = true;
    }
    Ok(merged)
}

/// First requested game survives. A displaced user title takes precedence over a non-user title.
pub(crate) async fn merge_records(
    tx: &mut Transaction<'_, Sqlite>,
    games: &[String],
    origin: &str,
    reason: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    let winner = &games[0];
    let mut all = Vec::new();
    for game in games {
        all.extend(associations(tx, game).await?);
    }
    for i in 0..all.len() {
        for j in i + 1..all.len() {
            let (l, r) = ordered(&all[i].id, &all[j].id);
            sqlx::query("INSERT INTO association_decisions VALUES(?,?,'merge',?,?,?) ON CONFLICT(left_id,right_id) DO UPDATE SET decision='merge',origin=excluded.origin,reason=excluded.reason,decided_at=excluded.decided_at WHERE excluded.origin='user' OR association_decisions.origin!='user'").bind(l).bind(r).bind(origin).bind(reason).bind(now).execute(&mut **tx).await?;
        }
    }
    let mut preferred: Option<String> =
        sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
            .bind(winner)
            .fetch_optional(&mut **tx)
            .await?;
    for loser in &games[1..] {
        let fields=sqlx::query("SELECT g.title,COALESCE(fp.provenance_kind,'system') AS kind,fp.game_source_id,fp.provider_id FROM games g LEFT JOIN field_provenance fp ON fp.game_id=g.id AND fp.field_name='title' WHERE g.id=?").bind(loser).fetch_one(&mut **tx).await?;
        let title: String = fields.try_get("title")?;
        let kind: String = fields.try_get("kind")?;
        let source: Option<String> = fields.try_get("game_source_id")?;
        let provider: Option<String> = fields.try_get("provider_id")?;
        sqlx::query("INSERT INTO merge_preserved_fields VALUES(?,?,?,'title',?,?,?,?,?)")
            .bind(Uuid::new_v4().to_string())
            .bind(loser)
            .bind(winner)
            .bind(&title)
            .bind(&kind)
            .bind(&source)
            .bind(&provider)
            .bind(now)
            .execute(&mut **tx)
            .await?;
        let winner_kind: Option<String> = sqlx::query_scalar(
            "SELECT provenance_kind FROM field_provenance WHERE game_id=? AND field_name='title'",
        )
        .bind(winner)
        .fetch_optional(&mut **tx)
        .await?;
        if kind == "user" && winner_kind.as_deref() != Some("user") {
            sqlx::query("INSERT INTO merge_preserved_fields SELECT ?,g.id,g.id,'title',g.title,COALESCE(fp.provenance_kind,'system'),fp.game_source_id,fp.provider_id,? FROM games g LEFT JOIN field_provenance fp ON fp.game_id=g.id AND fp.field_name='title' WHERE g.id=?").bind(Uuid::new_v4().to_string()).bind(now).bind(winner).execute(&mut **tx).await?;
            sqlx::query("UPDATE games SET title=?,title_sort=?,updated_at=? WHERE id=?")
                .bind(&title)
                .bind(title.to_lowercase())
                .bind(now)
                .bind(winner)
                .execute(&mut **tx)
                .await?;
            sqlx::query("INSERT INTO field_provenance VALUES(?,'title','user',NULL,NULL,?) ON CONFLICT(game_id,field_name) DO UPDATE SET provenance_kind='user',game_source_id=NULL,provider_id=NULL,updated_at=excluded.updated_at").bind(winner).bind(now).execute(&mut **tx).await?;
        }
        let previous: Option<String> =
            sqlx::query_scalar("SELECT game_source_id FROM preferred_game_sources WHERE game_id=?")
                .bind(loser)
                .fetch_optional(&mut **tx)
                .await?;
        if preferred.is_none() {
            preferred = previous;
        }
        sqlx::query("DELETE FROM preferred_game_sources WHERE game_id=?")
            .bind(loser)
            .execute(&mut **tx)
            .await?;
        sqlx::query("UPDATE game_sources SET game_id=? WHERE game_id=?")
            .bind(winner)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
        sqlx::query("UPDATE play_sessions SET game_id=? WHERE game_id=?")
            .bind(winner)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
        sqlx::query("UPDATE playtime_corrections SET game_id=? WHERE game_id=?")
            .bind(winner)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
        sqlx::query(
            "UPDATE merge_preserved_fields SET retained_game_id=? WHERE retained_game_id=?",
        )
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
        // Known metadata is transferred with user precedence and conflict audit.
        // Unknown provenance still blocks rather than being silently discarded.
        let extra: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM field_provenance p WHERE game_id=? AND field_name!='title' AND NOT EXISTS(SELECT 1 FROM metadata_values v WHERE v.game_id=p.game_id AND v.field_name=p.field_name)",
        )
        .bind(loser)
        .fetch_one(&mut **tx)
        .await?;
        if extra > 0 {
            return Err(sqlx::Error::Protocol(
                "Unsupported provenance fields prevent safe merge".into(),
            ));
        }
        super::metadata_identity::merge(tx, winner, loser, now).await?;
        super::collections::merge(tx, winner, loser).await?;
        super::profile::merge(tx, winner, loser).await?;
        super::achievement_identity::merge(tx, winner, loser).await?;
        sqlx::query("UPDATE save_profiles SET game_id=?,active=0 WHERE game_id=?")
            .bind(winner)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM field_provenance WHERE game_id=?")
            .bind(loser)
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM games WHERE id=?")
            .bind(loser)
            .execute(&mut **tx)
            .await?;
    }
    if let Some(preferred) = preferred {
        sqlx::query("INSERT OR IGNORE INTO preferred_game_sources VALUES(?,?)")
            .bind(winner)
            .bind(preferred)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalization_retains_identity_qualifiers() {
        assert_eq!(
            matching_key("Cafe\u{301}™: Two"),
            matching_key("CAFÉ - Two")
        );
        for variant in [
            "Remastered",
            "Remake",
            "Definitive Edition",
            "GOTY",
            "Deluxe",
            "Complete",
            "Director's Cut",
            "Demo",
            "Beta",
            "Test Server",
            "DLC",
            "Episode 2",
            "Chapter 2",
            "2",
        ] {
            assert_ne!(
                matching_key("Game"),
                matching_key(&format!("Game {variant}"))
            );
        }
        assert_eq!(
            matching_key("Game: Game of the Year Edition"),
            matching_key("Game GOTY Edition")
        );
    }
}
