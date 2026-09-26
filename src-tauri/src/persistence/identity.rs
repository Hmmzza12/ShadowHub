//! Transactional canonical identity operations. No source/platform branches.
use sqlx::{Row, Sqlite, Transaction};
use std::collections::BTreeSet;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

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
        sqlx::query(
            "UPDATE merge_preserved_fields SET retained_game_id=? WHERE retained_game_id=?",
        )
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
        // Only title exists in the current supported model. Unknown fields cannot be discarded.
        let extra: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM field_provenance WHERE game_id=? AND field_name!='title'",
        )
        .bind(loser)
        .fetch_one(&mut **tx)
        .await?;
        if extra > 0 {
            return Err(sqlx::Error::Protocol(
                "Unsupported provenance fields prevent safe merge".into(),
            ));
        }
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
