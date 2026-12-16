//! Preserve Phase 4 values during explicit and evidence-backed identity changes.
use super::metadata::archive;
use sqlx::{Sqlite, Transaction};

pub(crate) async fn merge(
    tx: &mut Transaction<'_, Sqlite>,
    winner: &str,
    loser: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('game_id',game_id,'favorite',favorite,'status',status,'hidden',hidden,'updated_at',updated_at) FROM collection_entries WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"collection_entries",&payload,now).await?;
    }
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('game_id',game_id,'provider_id',provider_id,'match_id',match_id,'manual',manual,'disabled',disabled,'updated_at',updated_at) FROM provider_matches WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"provider_matches",&payload,now).await?;
    }
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('game_id',game_id,'namespace',namespace,'value',value) FROM catalogue_identifiers WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"catalogue_identifiers",&payload,now).await?;
    }
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('game_id',game_id,'field_name',field_name,'value_json',value_json) FROM metadata_values WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"metadata_values",&payload,now).await?;
    }
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('game_id',game_id,'provider_id',provider_id,'match_id',match_id,'field_name',field_name,'value_json',value_json,'observed_at',observed_at) FROM metadata_observations WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"metadata_observations",&payload,now).await?;
    }
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('id',id,'game_id',game_id,'provider_id',provider_id,'kind',kind,'source_url',source_url,'relative_path',relative_path,'attribution',attribution,'selected',selected,'manual',manual,'updated_at',updated_at) FROM artwork_assets WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"artwork_assets",&payload,now).await?;
    }
    for payload in sqlx::query_scalar::<_,String>("SELECT json_object('game_id',game_id,'provider_id',provider_id,'state',state,'error_code',error_code,'last_success_at',last_success_at,'updated_at',updated_at) FROM metadata_refresh WHERE game_id=?").bind(loser).fetch_all(&mut **tx).await? {
        archive(tx,winner,loser,"metadata_refresh",&payload,now).await?;
    }
    // User effective values outrank provider values, including explicit user clears.
    let fields=sqlx::query_as::<_,(String,Option<String>,String,Option<String>,i64)>("SELECT v.field_name,v.value_json,p.provenance_kind,p.provider_id,p.updated_at FROM metadata_values v JOIN field_provenance p USING(game_id,field_name) WHERE v.game_id=?").bind(loser).fetch_all(&mut **tx).await?;
    for (field, value, kind, provider, stamp) in fields {
        archive(
            tx,
            winner,
            loser,
            &field,
            &serde_json::json!({"value":value,"kind":kind,"provider":provider,"updatedAt":stamp})
                .to_string(),
            now,
        )
        .await?;
        let existing=sqlx::query_as::<_,(Option<String>,String,Option<String>,i64)>("SELECT v.value_json,p.provenance_kind,p.provider_id,p.updated_at FROM metadata_values v JOIN field_provenance p USING(game_id,field_name) WHERE v.game_id=? AND v.field_name=?").bind(winner).bind(&field).fetch_optional(&mut **tx).await?;
        if existing
            .as_ref()
            .is_none_or(|(_, k, _, _)| kind == "user" && k != "user")
        {
            if let Some(old) = existing {
                archive(tx,winner,winner,&field,&serde_json::json!({"value":old.0,"kind":old.1,"provider":old.2,"updatedAt":old.3}).to_string(),now).await?;
            }
            sqlx::query("INSERT INTO field_provenance VALUES(?,?,?,NULL,?,?) ON CONFLICT(game_id,field_name) DO UPDATE SET provenance_kind=excluded.provenance_kind,game_source_id=NULL,provider_id=excluded.provider_id,updated_at=excluded.updated_at").bind(winner).bind(&field).bind(kind).bind(provider).bind(stamp).execute(&mut **tx).await?;
            sqlx::query("INSERT INTO metadata_values VALUES(?,?,?) ON CONFLICT(game_id,field_name) DO UPDATE SET value_json=excluded.value_json").bind(winner).bind(&field).bind(value).execute(&mut **tx).await?;
        }
    }
    sqlx::query("DELETE FROM metadata_values WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("INSERT INTO collection_entries SELECT ?,favorite,status,hidden,updated_at FROM collection_entries WHERE game_id=? ON CONFLICT(game_id) DO UPDATE SET favorite=MAX(collection_entries.favorite,excluded.favorite),status=COALESCE(collection_entries.status,excluded.status)").bind(winner).bind(loser).execute(&mut **tx).await?;
    sqlx::query("INSERT OR IGNORE INTO provider_matches SELECT ?,provider_id,match_id,manual,disabled,updated_at FROM provider_matches WHERE game_id=?").bind(winner).bind(loser).execute(&mut **tx).await?;
    sqlx::query("INSERT OR IGNORE INTO catalogue_identifiers SELECT ?,namespace,value FROM catalogue_identifiers WHERE game_id=?").bind(winner).bind(loser).execute(&mut **tx).await?;
    sqlx::query("INSERT OR IGNORE INTO metadata_observations SELECT ?,provider_id,match_id,field_name,value_json,observed_at FROM metadata_observations WHERE game_id=?").bind(winner).bind(loser).execute(&mut **tx).await?;
    sqlx::query("INSERT OR IGNORE INTO metadata_refresh SELECT ?,provider_id,state,error_code,last_success_at,updated_at FROM metadata_refresh WHERE game_id=?").bind(winner).bind(loser).execute(&mut **tx).await?;
    // Preserve both sets of images, but never replace the survivor's selected artwork implicitly.
    sqlx::query("UPDATE artwork_assets SET selected=0 WHERE game_id=? AND kind IN (SELECT kind FROM artwork_assets WHERE game_id=? AND selected=1)").bind(loser).bind(winner).execute(&mut **tx).await?;
    sqlx::query("DELETE FROM artwork_assets WHERE game_id=? AND EXISTS(SELECT 1 FROM artwork_assets w WHERE w.game_id=? AND w.provider_id=artwork_assets.provider_id AND w.kind=artwork_assets.kind AND w.source_url=artwork_assets.source_url)").bind(loser).bind(winner).execute(&mut **tx).await?;
    sqlx::query("UPDATE artwork_assets SET game_id=? WHERE game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    // Wide/Square picks and credits move too; the survivor keeps its own where both have one.
    for statement in [
        "INSERT OR IGNORE INTO artwork_variants SELECT ?,kind,relative_path,source_url,attribution,updated_at FROM artwork_variants WHERE game_id=?",
        "INSERT OR IGNORE INTO artwork_credits SELECT ?,kind,source,image_id,artist_name,artist_id,original_url,animated_path,applied_at FROM artwork_credits WHERE game_id=?",
    ] {
        sqlx::query(statement)
            .bind(winner)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
    }
    for statement in [
        "DELETE FROM artwork_variants WHERE game_id=?",
        "DELETE FROM artwork_credits WHERE game_id=?",
    ] {
        sqlx::query(statement)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
    }
    for statement in [
        "INSERT INTO art_matches SELECT ?1,store_app_id,rank,title,score,image_url,linked,chosen,updated_at,release_year FROM art_matches \
         WHERE game_id=?2 AND NOT EXISTS (SELECT 1 FROM art_matches WHERE game_id=?1)",
        "INSERT OR IGNORE INTO store_match_states SELECT ?1,source,confidence,searched_title,checked_at FROM store_match_states WHERE game_id=?2",
    ] {
        sqlx::query(statement)
            .bind(winner)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
    }
    for statement in [
        "DELETE FROM art_matches WHERE game_id=?",
        "DELETE FROM store_match_states WHERE game_id=?",
    ] {
        sqlx::query(statement)
            .bind(loser)
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query("UPDATE metadata_audit SET game_id=? WHERE game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM collection_entries WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM provider_matches WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM catalogue_identifiers WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM metadata_observations WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM metadata_refresh WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) async fn attach_catalogue(
    tx: &mut Transaction<'_, Sqlite>,
    game: &str,
    now: i64,
) -> Result<String, sqlx::Error> {
    let candidates=sqlx::query_scalar::<_,String>("SELECT DISTINCT c.game_id FROM catalogue_identifiers c JOIN source_identifiers i ON i.namespace=c.namespace AND i.value=c.value JOIN game_sources s ON s.id=i.game_source_id WHERE s.game_id=? AND c.game_id!=? AND NOT EXISTS(SELECT 1 FROM game_sources WHERE game_id=c.game_id) ORDER BY c.game_id LIMIT 2").bind(game).bind(game).fetch_all(&mut **tx).await?;
    if candidates.len() != 1 {
        return Ok(game.into());
    }
    let target = &candidates[0];
    let conflicts:i64=sqlx::query_scalar("SELECT COUNT(*) FROM catalogue_identifiers c JOIN source_identifiers i ON c.namespace=i.namespace AND c.value!=i.value JOIN game_sources s ON s.id=i.game_source_id WHERE c.game_id=? AND s.game_id=?").bind(target).bind(game).fetch_one(&mut **tx).await?;
    if conflicts > 0 {
        return Ok(game.into());
    }
    super::identity::merge_records(
        tx,
        &[target.clone(), game.into()],
        "automatic",
        "Unambiguous confirmed catalogue identity",
        now,
    )
    .await?;
    Ok(target.clone())
}
