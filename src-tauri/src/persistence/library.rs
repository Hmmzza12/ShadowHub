use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    time::{SystemTime, SystemTimeError, UNIX_EPOCH},
};

use sqlx::{Row, Sqlite, SqlitePool, Transaction};
use thiserror::Error;
use uuid::Uuid;

use crate::domain::{
    CanonicalGameId, InstallationObservation, InstallationState, OwnershipState, ScanBatch,
    ScanObservation, SourceInstanceId, SourceTypeId,
};

const TITLE_FIELD: &str = "title";
const MAX_PAGE_SIZE: u32 = 200;

#[derive(Clone)]
pub struct LibraryStore {
    pool: SqlitePool,
}

impl LibraryStore {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn register_source(
        &self,
        instance_id: &SourceInstanceId,
        source_type_id: &SourceTypeId,
        display_name: &str,
    ) -> Result<bool, LibraryPersistenceError> {
        validate_required("source instance ID", instance_id.as_str())?;
        validate_required("source type ID", source_type_id.as_str())?;
        validate_required("source display name", display_name)?;

        let now = unix_milliseconds()?;
        let mut transaction = self.pool.begin().await?;
        let existing = sqlx::query(
            "SELECT source_type_id, display_name, enabled \
             FROM source_instances WHERE id = ?",
        )
        .bind(instance_id.as_str())
        .fetch_optional(&mut *transaction)
        .await?;

        let changed = match existing {
            None => {
                sqlx::query(
                    "INSERT INTO source_instances \
                     (id, source_type_id, display_name, enabled, created_at, updated_at) \
                     VALUES (?, ?, ?, 1, ?, ?)",
                )
                .bind(instance_id.as_str())
                .bind(source_type_id.as_str())
                .bind(display_name.trim())
                .bind(now)
                .bind(now)
                .execute(&mut *transaction)
                .await?;
                true
            }
            Some(row) => {
                let existing_type: String = row.try_get("source_type_id")?;
                if existing_type != source_type_id.as_str() {
                    return Err(LibraryPersistenceError::SourceTypeMismatch {
                        instance_id: instance_id.clone(),
                        existing: SourceTypeId::new(existing_type),
                        requested: source_type_id.clone(),
                    });
                }
                let existing_name: String = row.try_get("display_name")?;
                let enabled: i64 = row.try_get("enabled")?;
                if existing_name == display_name.trim() && enabled == 1 {
                    false
                } else {
                    sqlx::query(
                        "UPDATE source_instances \
                         SET display_name = ?, enabled = 1, updated_at = ? WHERE id = ?",
                    )
                    .bind(display_name.trim())
                    .bind(now)
                    .bind(instance_id.as_str())
                    .execute(&mut *transaction)
                    .await?;
                    true
                }
            }
        };

        if changed {
            increment_revision(&mut transaction, now).await?;
        }
        transaction.commit().await?;
        Ok(changed)
    }

    pub async fn ingest_batch(
        &self,
        batch: ScanBatch,
    ) -> Result<IngestResult, LibraryPersistenceError> {
        let observations = batch.into_observations();
        for observation in &observations {
            validate_observation(observation)?;
        }

        let now = unix_milliseconds()?;
        let mut transaction = self.pool.begin().await?;
        let mut changed_observations = 0_u64;

        // Acquire SQLite's writer reservation before reading identities. Parallel scans
        // cannot upgrade competing stale read snapshots during a merge.
        sqlx::query("UPDATE library_meta SET library_revision=library_revision WHERE singleton=1")
            .execute(&mut *transaction)
            .await?;

        for observation in &observations {
            let mut changed = ingest_observation(&mut transaction, observation, now).await?;
            if observation.reported_playtime_ms.is_some()
                || observation.reported_last_played_at.is_some()
            {
                if let Some(reported) = observation.reported_playtime_ms {
                    if !(0..=super::playtime::MAX_PLAYTIME_MS).contains(&reported) {
                        return Err(LibraryPersistenceError::InvalidObservation {
                            field: "reported playtime",
                        });
                    }
                }
                if observation.reported_last_played_at.is_some_and(|at| at < 0) {
                    return Err(LibraryPersistenceError::InvalidObservation {
                        field: "reported last played",
                    });
                }
                // A figure the store did not give leaves the one already kept.
                let updated=sqlx::query("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance,last_played_at) SELECT id,COALESCE(?1,0),?2,'platform',?3 FROM game_sources WHERE source_instance_id=?4 AND external_id=?5 ON CONFLICT(game_source_id) DO UPDATE SET reported_ms=COALESCE(?1,reported_playtime.reported_ms),observed_at=excluded.observed_at,last_played_at=COALESCE(?3,reported_playtime.last_played_at) WHERE reported_playtime.reported_ms IS NOT COALESCE(?1,reported_playtime.reported_ms) OR reported_playtime.last_played_at IS NOT COALESCE(?3,reported_playtime.last_played_at)")
                    .bind(observation.reported_playtime_ms).bind(now).bind(observation.reported_last_played_at).bind(observation.game.source_instance_id.as_str()).bind(&observation.game.source_game_id).execute(&mut *transaction).await?;
                if updated.rows_affected() > 0 {
                    changed = true;
                }
            }
            if changed {
                changed_observations += 1;
            }
            for identifier in &observation.identifiers {
                if identifier.namespace.trim().is_empty()
                    || identifier.value.trim().is_empty()
                    || identifier.namespace.len() > 512
                    || identifier.value.len() > 512
                {
                    return Err(LibraryPersistenceError::InvalidObservation {
                        field: "external identifier",
                    });
                }
                sqlx::query("INSERT OR IGNORE INTO source_identifiers SELECT id,?,? FROM game_sources WHERE source_instance_id=? AND external_id=?").bind(&identifier.namespace).bind(&identifier.value).bind(observation.game.source_instance_id.as_str()).bind(&observation.game.source_game_id).execute(&mut *transaction).await?;
            }
        }

        let identities = observations
            .iter()
            .map(|o| {
                (
                    o.game.source_instance_id.to_string(),
                    o.game.source_game_id.clone(),
                )
            })
            .collect::<Vec<_>>();
        let merged = super::identity::reconcile(&mut transaction, &identities, now).await?;
        let revision = if changed_observations > 0 || merged {
            increment_revision(&mut transaction, now).await?
        } else {
            let current = sqlx::query_scalar::<_, i64>(
                "SELECT library_revision FROM library_meta WHERE singleton = 1",
            )
            .fetch_one(&mut *transaction)
            .await?;
            to_u64("library revision", current)?
        };
        transaction.commit().await?;

        Ok(IngestResult {
            observations: observations.len() as u64,
            changed_observations,
            revision,
        })
    }

    pub async fn revision(&self) -> Result<u64, LibraryPersistenceError> {
        let revision = sqlx::query_scalar::<_, i64>(
            "SELECT library_revision FROM library_meta WHERE singleton = 1",
        )
        .fetch_one(&self.pool)
        .await?;
        to_u64("library revision", revision)
    }

    pub async fn page(
        &self,
        request: LibraryPageRequest,
    ) -> Result<LibraryPage, LibraryPersistenceError> {
        let mut transaction = self.pool.begin().await?;
        let revision = sqlx::query_scalar::<_, i64>(
            "SELECT library_revision FROM library_meta WHERE singleton = 1",
        )
        .fetch_one(&mut *transaction)
        .await?;
        // One game by id (details page) shows even when hidden.
        let visibility = if request.filter == "hidden" || request.filter.starts_with("game:") {
            "1=1"
        } else {
            VISIBLE
        };
        // One pass counts the list with and without the Installed toggle.
        let mut count =
            sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*), COALESCE(SUM(CASE WHEN ");
        count
            .push(INSTALLED)
            .push(" THEN 1 ELSE 0 END),0) FROM games WHERE ");
        push_filter(&mut count, &request.filter);
        count
            .push(" AND ")
            .push(visibility)
            .push(" AND instr(title_sort,")
            .push_bind(&request.search)
            .push(")>0");
        let (unfiltered_total, installed_total): (i64, i64) =
            count.build_query_as().fetch_one(&mut *transaction).await?;
        let total = if request.installed_only {
            installed_total
        } else {
            unfiltered_total
        };
        let mut page = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
            "WITH requested_games AS (SELECT id, title, title_sort, created_at, \
             NULLIF(MAX(COALESCE((SELECT MAX(started_at) FROM play_sessions p WHERE p.game_id=games.id),0), \
                        COALESCE((SELECT MAX(r.last_played_at) FROM reported_playtime r JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=games.id),0)),0) AS last_played, \
             MAX((SELECT COALESCE(SUM(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at),0) \
                FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id WHERE p.game_id=games.id) \
              + (SELECT COALESCE(SUM(delta_ms),0) FROM playtime_corrections pc WHERE pc.game_id=games.id), \
                 (SELECT COALESCE(SUM(r.reported_ms),0) FROM reported_playtime r JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=games.id)) AS played_ms, ",
        );
        page.push("(SELECT rating FROM game_progress gp WHERE gp.game_id=games.id) AS rating, ")
            .push(SAVE_STATUS)
            .push(" AS save_status FROM games WHERE ");
        let (ordering, outer_ordering) = request.sort.ordering();
        push_filter(&mut page, &request.filter);
        if request.installed_only {
            page.push(" AND ").push(INSTALLED);
        }
        page.push(" AND ").push(visibility).push(" AND instr(title_sort,").push_bind(&request.search).push(")>0 ORDER BY ").push(ordering).push(" LIMIT ").push_bind(i64::from(request.limit)).push(" OFFSET ").push_bind(request.offset).push(" \
             ), achievement_selection AS ( \
               SELECT rg.id AS game_id, COALESCE(pref.provider_id, ( \
                 SELECT d.provider_id FROM achievement_definitions d \
                 JOIN achievement_providers p ON p.id=d.provider_id \
                 WHERE d.game_id=rg.id \
                 GROUP BY d.provider_id,p.provider_kind \
                 ORDER BY CASE p.provider_kind WHEN 'official' THEN 0 ELSE 1 END,d.provider_id LIMIT 1 \
               )) AS provider_id \
               FROM requested_games rg \
               LEFT JOIN achievement_provider_preferences pref ON pref.game_id=rg.id \
             ), achievement_totals AS ( \
               SELECT selected.game_id,COUNT(definition.achievement_id) AS achievement_total, \
                 SUM(CASE WHEN COALESCE(( \
                   SELECT correction.unlock_state FROM achievement_user_corrections correction \
                   WHERE correction.game_id=definition.game_id AND correction.provider_id=definition.provider_id \
                     AND correction.achievement_id=definition.achievement_id \
                     AND NOT EXISTS(SELECT 1 FROM achievement_user_corrections reversal WHERE reversal.reverses_id=correction.id) \
                   ORDER BY correction.created_at DESC,correction.id DESC LIMIT 1 \
                 ),observation.unlock_state)='unlocked' THEN 1 ELSE 0 END) AS achievement_unlocked \
               FROM achievement_selection selected \
               JOIN achievement_definitions definition ON definition.game_id=selected.game_id AND definition.provider_id=selected.provider_id \
               JOIN achievement_providers provider ON provider.id=definition.provider_id \
               LEFT JOIN achievement_observations observation ON observation.game_id=definition.game_id \
                 AND observation.provider_id=definition.provider_id AND observation.achievement_id=definition.achievement_id \
                 AND observation.evidence_kind=provider.provider_kind \
               GROUP BY selected.game_id \
             ) \
             SELECT g.id AS game_id, g.title, g.title_sort, g.last_played, g.played_ms, g.save_status, \
                    COALESCE(collection.favorite,0) AS favorite, collection.status AS collection_status, COALESCE(collection.hidden,0) AS hidden, art.id AS cover_id, hero.id AS hero_id, logo.id AS logo_id, \
                    COALESCE(summary.total,achievement_totals.achievement_total,0) AS achievement_total, COALESCE(summary.unlocked,achievement_totals.achievement_unlocked,0) AS achievement_unlocked, summary.source AS achievement_source, \
                    preference.game_source_id AS preferred_source_id, \
                    gs.id AS game_source_id, gs.external_id, gs.ownership_status, \
                    si.id AS source_instance_id, si.source_type_id, si.display_name, \
                    i.location_key, i.state AS installation_state, i.install_path, \
                    COALESCE(checked.presence='away',0) AS drive_away \
             FROM requested_games g \
             LEFT JOIN collection_entries collection ON collection.game_id=g.id \
             LEFT JOIN artwork_assets art ON art.game_id=g.id AND art.kind='cover' AND art.selected=1 AND art.relative_path IS NOT NULL \
             LEFT JOIN artwork_assets hero ON hero.game_id=g.id AND hero.kind='hero' AND hero.selected=1 AND hero.relative_path IS NOT NULL \
             LEFT JOIN artwork_assets logo ON logo.game_id=g.id AND logo.kind='logo' AND logo.selected=1 AND logo.relative_path IS NOT NULL \
             LEFT JOIN achievement_totals ON achievement_totals.game_id=g.id              LEFT JOIN achievement_game_summary summary ON summary.game_id=g.id \
             LEFT JOIN preferred_game_sources preference ON preference.game_id=g.id \
             LEFT JOIN game_sources gs ON gs.game_id = g.id \
             LEFT JOIN source_instances si ON si.id = gs.source_instance_id \
             LEFT JOIN installations i ON i.game_source_id = gs.id \
             LEFT JOIN installation_checks checked ON checked.installation_id = i.id \
             ORDER BY ");
        page.push(outer_ordering)
            .push(", si.source_type_id, si.id, gs.id, i.location_key");
        let rows = page.build().fetch_all(&mut *transaction).await?;
        transaction.commit().await?;

        let mut items = Vec::<LibraryItem>::new();
        let mut item_indexes = HashMap::<String, usize>::new();
        let mut source_indexes = HashMap::<String, HashSet<String>>::new();
        let mut installation_keys = HashSet::<(String, String)>::new();

        for row in rows {
            let game_id: String = row.try_get("game_id")?;
            let item_index = if let Some(index) = item_indexes.get(&game_id) {
                *index
            } else {
                let index = items.len();
                items.push(LibraryItem {
                    favorite: row.try_get("favorite")?,
                    collection_status: row.try_get("collection_status")?,
                    hidden: row.try_get("hidden")?,
                    cover_id: row.try_get("cover_id")?,
                    hero_id: row.try_get("hero_id")?,
                    logo_id: row.try_get("logo_id")?,
                    achievement_total: to_u64(
                        "achievement total",
                        row.try_get("achievement_total")?,
                    )?,
                    achievement_unlocked: to_u64(
                        "achievement unlocked count",
                        row.try_get("achievement_unlocked")?,
                    )?,
                    achievement_source: row.try_get("achievement_source")?,
                    id: CanonicalGameId::new(game_id.clone()),
                    title: row.try_get("title")?,
                    preferred_source_id: row.try_get("preferred_source_id")?,
                    last_played_at: row.try_get("last_played")?,
                    played_ms: row.try_get::<i64, _>("played_ms")?.max(0),
                    save_status: SaveStatus::parse(&row.try_get::<String, _>("save_status")?)?,
                    sources: Vec::new(),
                    installations: Vec::new(),
                });
                item_indexes.insert(game_id.clone(), index);
                index
            };

            let game_source_id: Option<String> = row.try_get("game_source_id")?;
            let Some(game_source_id) = game_source_id else {
                continue;
            };

            if source_indexes
                .entry(game_id)
                .or_default()
                .insert(game_source_id.clone())
            {
                items[item_index].sources.push(LibrarySourceState {
                    game_source_id: game_source_id.clone(),
                    source_instance_id: SourceInstanceId::new(
                        row.try_get::<String, _>("source_instance_id")?,
                    ),
                    source_type_id: SourceTypeId::new(row.try_get::<String, _>("source_type_id")?),
                    source_label: row.try_get("display_name")?,
                    external_id: row.try_get("external_id")?,
                    ownership: parse_ownership(row.try_get::<String, _>("ownership_status")?)?,
                });
            }

            let location_key: Option<String> = row.try_get("location_key")?;
            if let Some(location_key) = location_key {
                let key = (game_source_id.clone(), location_key.clone());
                if installation_keys.insert(key) {
                    let path: Option<String> = row.try_get("install_path")?;
                    items[item_index].installations.push(LibraryInstallation {
                        game_source_id,
                        location_key,
                        state: parse_installation_state(
                            row.try_get::<String, _>("installation_state")?,
                        )?,
                        install_path: path.map(PathBuf::from),
                        drive_away: row.try_get("drive_away")?,
                    });
                }
            }
        }

        Ok(LibraryPage {
            revision: to_u64("library revision", revision)?,
            total: to_u64("library count", total)?,
            unfiltered_total: to_u64("library count", unfiltered_total)?,
            installed_total: to_u64("installed count", installed_total)?,
            items,
        })
    }
}

async fn ingest_observation(
    transaction: &mut Transaction<'_, Sqlite>,
    observation: &ScanObservation,
    now: i64,
) -> Result<bool, LibraryPersistenceError> {
    let source_exists = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM source_instances WHERE id = ? AND enabled = 1",
    )
    .bind(observation.game.source_instance_id.as_str())
    .fetch_one(&mut **transaction)
    .await?
        > 0;
    if !source_exists {
        return Err(LibraryPersistenceError::UnknownSourceInstance(
            observation.game.source_instance_id.clone(),
        ));
    }

    let existing = sqlx::query(
        "SELECT id, game_id, ownership_status FROM game_sources \
         WHERE source_instance_id = ? AND external_id = ?",
    )
    .bind(observation.game.source_instance_id.as_str())
    .bind(&observation.game.source_game_id)
    .fetch_optional(&mut **transaction)
    .await?;

    match existing {
        Some(row) => {
            let game_source_id: String = row.try_get("id")?;
            let game_id: String = row.try_get("game_id")?;
            let ownership: String = row.try_get("ownership_status")?;
            update_existing(
                transaction,
                observation,
                &game_id,
                &game_source_id,
                &ownership,
                now,
            )
            .await
        }
        None => create_new(transaction, observation, now).await,
    }
}

async fn create_new(
    transaction: &mut Transaction<'_, Sqlite>,
    observation: &ScanObservation,
    now: i64,
) -> Result<bool, LibraryPersistenceError> {
    let title = observation
        .title
        .as_deref()
        .ok_or_else(|| LibraryPersistenceError::MissingInitialTitle {
            source_instance_id: observation.game.source_instance_id.clone(),
            external_id: observation.game.source_game_id.clone(),
        })?
        .trim();
    let game_id = Uuid::new_v4().to_string();
    let game_source_id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&game_id)
    .bind(title)
    .bind(title_sort(title))
    .bind(now)
    .bind(now)
    .execute(&mut **transaction)
    .await?;
    sqlx::query(
        "INSERT INTO game_sources \
         (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at, reported_title, matching_key) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&game_source_id)
    .bind(&game_id)
    .bind(observation.game.source_instance_id.as_str())
    .bind(&observation.game.source_game_id)
    .bind(ownership_for_new(observation.ownership))
    .bind(now)
    .bind(now)
    .bind(title)
    .bind(super::identity::matching_key(title))
    .execute(&mut **transaction)
    .await?;
    sqlx::query(
        "INSERT INTO field_provenance \
         (game_id, field_name, provenance_kind, game_source_id, updated_at) \
         VALUES (?, ?, 'source', ?, ?)",
    )
    .bind(&game_id)
    .bind(TITLE_FIELD)
    .bind(&game_source_id)
    .bind(now)
    .execute(&mut **transaction)
    .await?;

    for installation in &observation.installations {
        create_installation(transaction, &game_source_id, installation, now).await?;
    }
    Ok(true)
}

async fn update_existing(
    transaction: &mut Transaction<'_, Sqlite>,
    observation: &ScanObservation,
    game_id: &str,
    game_source_id: &str,
    current_ownership: &str,
    now: i64,
) -> Result<bool, LibraryPersistenceError> {
    let mut changed = false;
    let desired_ownership = updated_ownership(current_ownership, observation.ownership)?;
    if desired_ownership != current_ownership {
        sqlx::query("UPDATE game_sources SET ownership_status = ?, last_seen_at = ? WHERE id = ?")
            .bind(desired_ownership)
            .bind(now)
            .bind(game_source_id)
            .execute(&mut **transaction)
            .await?;
        changed = true;
    }

    if let Some(title) = observation.title.as_deref() {
        let title = title.trim();
        let result=sqlx::query("UPDATE game_sources SET reported_title=?,matching_key=? WHERE id=? AND reported_title IS NOT ?").bind(title).bind(super::identity::matching_key(title)).bind(game_source_id).bind(title).execute(&mut **transaction).await?;
        changed |= result.rows_affected() > 0;
        let row = sqlx::query(
            "SELECT g.title, fp.provenance_kind, fp.game_source_id \
             FROM games g \
             LEFT JOIN field_provenance fp \
               ON fp.game_id = g.id AND fp.field_name = ? \
             WHERE g.id = ?",
        )
        .bind(TITLE_FIELD)
        .bind(game_id)
        .fetch_one(&mut **transaction)
        .await?;
        let current_title: String = row.try_get("title")?;
        let provenance: Option<String> = row.try_get("provenance_kind")?;
        let provenance_source: Option<String> = row.try_get("game_source_id")?;

        if provenance.as_deref() != Some("user")
            && (provenance_source.is_none() || provenance_source.as_deref() == Some(game_source_id))
            && (current_title != title
                || provenance.as_deref() != Some("source")
                || provenance_source.as_deref() != Some(game_source_id))
        {
            sqlx::query("UPDATE games SET title = ?, title_sort = ?, updated_at = ? WHERE id = ?")
                .bind(title)
                .bind(title_sort(title))
                .bind(now)
                .bind(game_id)
                .execute(&mut **transaction)
                .await?;
            sqlx::query(
                "INSERT INTO field_provenance \
                 (game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at) \
                 VALUES (?, ?, 'source', ?, NULL, ?) \
                 ON CONFLICT(game_id, field_name) DO UPDATE SET \
                     provenance_kind = 'source', game_source_id = excluded.game_source_id, \
                     provider_id = NULL, updated_at = excluded.updated_at",
            )
            .bind(game_id)
            .bind(TITLE_FIELD)
            .bind(game_source_id)
            .bind(now)
            .execute(&mut **transaction)
            .await?;
            changed = true;
        }
    }

    for installation in &observation.installations {
        changed |= upsert_installation(transaction, game_source_id, installation, now).await?;
    }
    Ok(changed)
}

async fn create_installation(
    transaction: &mut Transaction<'_, Sqlite>,
    game_source_id: &str,
    installation: &InstallationObservation,
    now: i64,
) -> Result<(), LibraryPersistenceError> {
    let path = installation_path(installation)?;
    sqlx::query(
        "INSERT INTO installations \
         (id, game_source_id, location_key, state, install_path, discovered_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(game_source_id)
    .bind(installation.location_key.trim())
    .bind(installation_state(installation.state))
    .bind(path)
    .bind(now)
    .bind(now)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

async fn upsert_installation(
    transaction: &mut Transaction<'_, Sqlite>,
    game_source_id: &str,
    installation: &InstallationObservation,
    now: i64,
) -> Result<bool, LibraryPersistenceError> {
    let desired_path = installation_path(installation)?;
    let desired_state = installation_state(installation.state);
    let existing = sqlx::query(
        "SELECT state, install_path FROM installations \
         WHERE game_source_id = ? AND location_key = ?",
    )
    .bind(game_source_id)
    .bind(installation.location_key.trim())
    .fetch_optional(&mut **transaction)
    .await?;

    match existing {
        None => {
            create_installation(transaction, game_source_id, installation, now).await?;
            Ok(true)
        }
        Some(row) => {
            let current_state: String = row.try_get("state")?;
            let current_path: Option<String> = row.try_get("install_path")?;
            if current_state == desired_state && current_path.as_deref() == desired_path.as_deref()
            {
                return Ok(false);
            }
            sqlx::query(
                "UPDATE installations SET state = ?, install_path = ?, updated_at = ? \
                 WHERE game_source_id = ? AND location_key = ?",
            )
            .bind(desired_state)
            .bind(desired_path)
            .bind(now)
            .bind(game_source_id)
            .bind(installation.location_key.trim())
            .execute(&mut **transaction)
            .await?;
            Ok(true)
        }
    }
}

async fn increment_revision(
    transaction: &mut Transaction<'_, Sqlite>,
    now: i64,
) -> Result<u64, LibraryPersistenceError> {
    let revision = sqlx::query_scalar::<_, i64>(
        "UPDATE library_meta \
         SET library_revision = library_revision + 1, updated_at = ? WHERE singleton = 1 \
         RETURNING library_revision",
    )
    .bind(now)
    .fetch_one(&mut **transaction)
    .await?;
    to_u64("library revision", revision)
}

fn validate_observation(observation: &ScanObservation) -> Result<(), LibraryPersistenceError> {
    validate_required(
        "source instance ID",
        observation.game.source_instance_id.as_str(),
    )?;
    validate_required("external game ID", &observation.game.source_game_id)?;
    if let Some(title) = &observation.title {
        validate_required("game title", title)?;
    }
    let mut locations = HashSet::new();
    for installation in &observation.installations {
        validate_required("installation location key", &installation.location_key)?;
        if !locations.insert(installation.location_key.trim()) {
            return Err(LibraryPersistenceError::DuplicateInstallationLocation(
                installation.location_key.trim().to_owned(),
            ));
        }
        installation_path(installation)?;
    }
    Ok(())
}

fn validate_required(field: &'static str, value: &str) -> Result<(), LibraryPersistenceError> {
    if value.trim().is_empty() {
        Err(LibraryPersistenceError::InvalidObservation { field })
    } else {
        Ok(())
    }
}

fn installation_path(
    installation: &InstallationObservation,
) -> Result<Option<String>, LibraryPersistenceError> {
    installation
        .install_path
        .as_deref()
        .map(|path| {
            let value = path
                .to_str()
                .ok_or_else(|| LibraryPersistenceError::NonUnicodePath(path.to_path_buf()))?;
            validate_required("installation path", value)?;
            Ok(value.to_owned())
        })
        .transpose()
}

fn ownership_for_new(ownership: OwnershipState) -> &'static str {
    match ownership {
        OwnershipState::Owned => "owned",
        OwnershipState::Accessible => "accessible",
        OwnershipState::Unknown => "unknown",
    }
}

fn updated_ownership(
    current: &str,
    observed: OwnershipState,
) -> Result<&str, LibraryPersistenceError> {
    match (parse_ownership(current.to_owned())?, observed) {
        (_, OwnershipState::Unknown) | (OwnershipState::Owned, OwnershipState::Accessible) => {
            Ok(current)
        }
        (_, OwnershipState::Owned) => Ok("owned"),
        (OwnershipState::Unknown, OwnershipState::Accessible) => Ok("accessible"),
        (OwnershipState::Accessible, OwnershipState::Accessible) => Ok(current),
    }
}

fn installation_state(state: InstallationState) -> &'static str {
    match state {
        InstallationState::Installed => "installed",
        InstallationState::NotInstalled => "not_installed",
        InstallationState::Unknown => "unknown",
    }
}

fn parse_ownership(value: String) -> Result<OwnershipState, LibraryPersistenceError> {
    match value.as_str() {
        "owned" => Ok(OwnershipState::Owned),
        "accessible" => Ok(OwnershipState::Accessible),
        "unknown" => Ok(OwnershipState::Unknown),
        _ => Err(LibraryPersistenceError::CorruptData("ownership_status")),
    }
}

fn parse_installation_state(value: String) -> Result<InstallationState, LibraryPersistenceError> {
    match value.as_str() {
        "installed" => Ok(InstallationState::Installed),
        "not_installed" => Ok(InstallationState::NotInstalled),
        "unknown" => Ok(InstallationState::Unknown),
        _ => Err(LibraryPersistenceError::CorruptData("installation state")),
    }
}

fn title_sort(title: &str) -> String {
    title.trim().to_lowercase()
}

fn unix_milliseconds() -> Result<i64, LibraryPersistenceError> {
    let value = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    i64::try_from(value).map_err(|_| LibraryPersistenceError::TimestampOverflow)
}

fn to_u64(field: &'static str, value: i64) -> Result<u64, LibraryPersistenceError> {
    u64::try_from(value).map_err(|_| LibraryPersistenceError::CorruptData(field))
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IngestResult {
    pub observations: u64,
    pub changed_observations: u64,
    pub revision: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LibraryPageRequest {
    filter: String,
    search: String,
    offset: i64,
    limit: u32,
    sort: LibrarySort,
    installed_only: bool,
}

/// How a library page is ordered. Every order ends on the title and id, so pages are stable.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum LibrarySort {
    #[default]
    Name,
    /// Last played first; games never played follow by name.
    Recent,
    /// Newest in the library first.
    Added,
    /// Most played first (sessions plus corrections).
    Playtime,
    /// The person's own score first, best first; games they have not rated follow by name.
    Rating,
}

impl LibrarySort {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "name" => Some(Self::Name),
            "recent" => Some(Self::Recent),
            "added" => Some(Self::Added),
            "playtime" => Some(Self::Playtime),
            "rating" => Some(Self::Rating),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Name => "name",
            Self::Recent => "recent",
            Self::Added => "added",
            Self::Playtime => "playtime",
            Self::Rating => "rating",
        }
    }

    /// The order inside the page query, and the same order on its joined rows.
    fn ordering(self) -> (&'static str, &'static str) {
        match self {
            Self::Name => ("title_sort,id", "g.title_sort, g.id"),
            Self::Recent => (
                "last_played IS NULL,last_played DESC,title_sort,id",
                "g.last_played IS NULL, g.last_played DESC, g.title_sort, g.id",
            ),
            Self::Added => (
                "created_at DESC,title_sort,id",
                "g.created_at DESC, g.title_sort, g.id",
            ),
            Self::Playtime => (
                "played_ms DESC,title_sort,id",
                "g.played_ms DESC, g.title_sort, g.id",
            ),
            Self::Rating => (
                "rating IS NULL,rating DESC,title_sort,id",
                "g.rating IS NULL, g.rating DESC, g.title_sort, g.id",
            ),
        }
    }
}

/// Where a game's saves stand, for the library's one save status line.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SaveStatus {
    /// A Cloud copy and this PC disagree.
    Conflict,
    /// Synced to Cloud.
    Cloud,
    /// At least one backup on this PC.
    BackedUp,
    /// No backup yet: the saves exist only where the game keeps them.
    Local,
}

impl SaveStatus {
    fn parse(value: &str) -> Result<Self, LibraryPersistenceError> {
        match value {
            "conflict" => Ok(Self::Conflict),
            "cloud" => Ok(Self::Cloud),
            "backed_up" => Ok(Self::BackedUp),
            "local" => Ok(Self::Local),
            _ => Err(LibraryPersistenceError::CorruptData("save status")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Conflict => "conflict",
            Self::Cloud => "cloud",
            Self::BackedUp => "backed_up",
            Self::Local => "local",
        }
    }
}

impl LibraryPageRequest {
    pub fn new(offset: u64, limit: u32) -> Result<Self, PageRequestError> {
        if limit == 0 || limit > MAX_PAGE_SIZE {
            return Err(PageRequestError::InvalidLimit {
                requested: limit,
                maximum: MAX_PAGE_SIZE,
            });
        }
        let offset = i64::try_from(offset).map_err(|_| PageRequestError::OffsetTooLarge(offset))?;
        Ok(Self {
            offset,
            limit,
            filter: "all".into(),
            search: String::new(),
            sort: LibrarySort::Name,
            installed_only: false,
        })
    }

    pub fn sort(&self) -> LibrarySort {
        self.sort
    }

    /// Orders the page and, when asked, keeps only installed games.
    pub fn arranged(mut self, sort: LibrarySort, installed_only: bool) -> Self {
        self.sort = sort;
        self.installed_only = installed_only;
        self
    }
    pub fn filtered(mut self, filter: &str, search: &str) -> Result<Self, PageRequestError> {
        let scoped = filter
            .strip_prefix("collection:")
            .or_else(|| filter.strip_prefix("source:"))
            .or_else(|| filter.strip_prefix("game:"))
            .or_else(|| filter.strip_prefix("platform:"))
            .is_some_and(|id| {
                (1..=64).contains(&id.len())
                    && id.bytes().all(|b| {
                        b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':')
                    })
            });
        if !(scoped
            || matches!(
                filter,
                "all"
                    | "hidden"
                    | "saves"
                    | "favorites"
                    | "owned"
                    | "installed"
                    | "not_installed"
                    | "wanted"
                    | "backlog"
                    | "playing"
                    | "completed"
                    | "recent"
                    | "unmatched"
            ))
            || search.len() > 256
        {
            return Err(PageRequestError::InvalidFilter);
        }
        // "Recently played" keeps its own order unless a sort is chosen with `arranged`.
        if filter == "recent" {
            self.sort = LibrarySort::Recent;
        }
        self.filter = filter.into();
        self.search = search.trim().to_lowercase();
        Ok(self)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LibraryPage {
    pub revision: u64,
    /// Games in this view, after the Installed toggle.
    pub total: u64,
    /// Games in this view without the Installed toggle.
    pub unfiltered_total: u64,
    /// Installed games in this view.
    pub installed_total: u64,
    pub items: Vec<LibraryItem>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LibraryItem {
    pub favorite: bool,
    pub collection_status: Option<String>,
    pub hidden: bool,
    pub cover_id: Option<String>,
    /// The background and the logo, used to build a cover for a game that has none (B4).
    pub hero_id: Option<String>,
    pub logo_id: Option<String>,
    pub achievement_total: u64,
    pub achievement_unlocked: u64,
    /// Where the counts come from when the achievement service has worked them out: "official",
    /// "local", "manual" (ticked by hand) or "custom" (the person's own); none before that.
    pub achievement_source: Option<String>,
    pub preferred_source_id: Option<String>,
    /// Unix ms of the latest session start, if the game was ever played.
    pub last_played_at: Option<i64>,
    /// Total play time in ms: sessions plus corrections.
    pub played_ms: i64,
    pub save_status: SaveStatus,
    pub id: CanonicalGameId,
    pub title: String,
    pub sources: Vec<LibrarySourceState>,
    pub installations: Vec<LibraryInstallation>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LibrarySourceState {
    pub game_source_id: String,
    pub source_instance_id: SourceInstanceId,
    pub source_type_id: SourceTypeId,
    pub source_label: String,
    pub external_id: String,
    pub ownership: OwnershipState,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LibraryInstallation {
    pub game_source_id: String,
    pub location_key: String,
    pub state: InstallationState,
    pub install_path: Option<PathBuf>,
    /// The drive it is on was not connected when it was last looked for.
    pub drive_away: bool,
}

#[derive(Clone, Debug, Error, Eq, PartialEq)]
pub enum PageRequestError {
    #[error("invalid collection filter or search")]
    InvalidFilter,
    #[error("page limit {requested} is outside 1..={maximum}")]
    InvalidLimit { requested: u32, maximum: u32 },
    #[error("page offset {0} is too large for SQLite")]
    OffsetTooLarge(u64),
}

#[derive(Debug, Error)]
pub enum LibraryPersistenceError {
    #[error("a required observation field is invalid: {field}")]
    InvalidObservation { field: &'static str },
    #[error("an observation repeats installation location {0}")]
    DuplicateInstallationLocation(String),
    #[error("the source instance {0} has not been registered")]
    UnknownSourceInstance(SourceInstanceId),
    #[error("source instance {instance_id} is already registered as {existing}, not {requested}")]
    SourceTypeMismatch {
        instance_id: SourceInstanceId,
        existing: SourceTypeId,
        requested: SourceTypeId,
    },
    #[error(
        "a new source game from {source_instance_id} with external ID {external_id} has no title"
    )]
    MissingInitialTitle {
        source_instance_id: SourceInstanceId,
        external_id: String,
    },
    #[error("an installation path cannot be represented safely: {0}")]
    NonUnicodePath(PathBuf),
    #[error("stored library data is invalid in {0}")]
    CorruptData(&'static str),
    #[error("the system clock is before the Unix epoch: {0}")]
    Clock(#[from] SystemTimeError),
    #[error("the current timestamp cannot be represented as signed milliseconds")]
    TimestampOverflow,
    #[error("the library database operation failed")]
    Database(#[from] sqlx::Error),
}

/// Games with at least one installed copy on this PC.
const INSTALLED: &str = "EXISTS(SELECT 1 FROM game_sources s JOIN installations i ON i.game_source_id=s.id WHERE s.game_id=games.id AND i.state='installed')";

/// The save status of `games.id`: a Cloud conflict first, then Cloud synced, then a backup on
/// this PC; otherwise the saves are local only.
const SAVE_STATUS: &str = "CASE \
    WHEN EXISTS(SELECT 1 FROM save_profiles sp JOIN cloud_bindings b ON b.profile_id=sp.id WHERE sp.game_id=games.id AND b.state='conflict') THEN 'conflict' \
    WHEN EXISTS(SELECT 1 FROM save_profiles sp JOIN cloud_bindings b ON b.profile_id=sp.id WHERE sp.game_id=games.id AND b.enabled=1 AND b.state='synced') THEN 'cloud' \
    WHEN EXISTS(SELECT 1 FROM save_profiles sp JOIN save_snapshots ss ON ss.profile_id=sp.id WHERE sp.game_id=games.id AND ss.state='available') THEN 'backed_up' \
    ELSE 'local' END";

/// Games the user has not hidden.
const VISIBLE: &str =
    "NOT EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.hidden=1)";

/// Writes the condition for a validated filter. Collection and store filters bind their id;
/// stores are matched by source instance, so no store is special-cased.
fn push_filter(builder: &mut sqlx::QueryBuilder<sqlx::Sqlite>, filter: &str) {
    if let Some(id) = filter.strip_prefix("collection:") {
        builder
            .push("EXISTS(SELECT 1 FROM user_collection_members m WHERE m.game_id=games.id AND m.collection_id=")
            .push_bind(id.to_owned())
            .push(")");
    } else if let Some(id) = filter.strip_prefix("game:") {
        builder.push("games.id=").push_bind(id.to_owned());
    } else if let Some(platform) = filter.strip_prefix("platform:") {
        push_emulated(builder);
        builder
            .push(" WHERE e.game_id=games.id AND e.platform=")
            .push_bind(platform.to_owned());
        builder.push(")");
    } else if let Some(id) = filter.strip_prefix("source:") {
        builder
            .push("EXISTS(SELECT 1 FROM game_sources s WHERE s.game_id=games.id AND s.source_instance_id=")
            .push_bind(id.to_owned())
            .push(")");
    } else {
        builder.push(match filter {
            // Hidden by the user; games removed from the library are hidden too but never listed.
            "hidden" => "EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.hidden=1) \
                         AND NOT EXISTS(SELECT 1 FROM removed_games r WHERE r.game_id=games.id)",
            // Games with a save location (a save profile), for Saves & backups.
            "saves" => "EXISTS(SELECT 1 FROM save_profiles sp WHERE sp.game_id=games.id)",
            "favorites" => "EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.favorite=1)",
            "owned" => "EXISTS(SELECT 1 FROM game_sources s WHERE s.game_id=games.id AND s.ownership_status='owned')",
            "installed" => INSTALLED,
            "not_installed" => "NOT EXISTS(SELECT 1 FROM game_sources s JOIN installations i ON i.game_source_id=s.id WHERE s.game_id=games.id AND i.state='installed')",
            "wanted" => "EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.status='wanted')",
            "backlog" => "EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.status='backlog')",
            "playing" => "EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.status='playing')",
            "completed" => "EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.status='completed')",
            "recent" => "(EXISTS(SELECT 1 FROM play_sessions p WHERE p.game_id=games.id) OR EXISTS(SELECT 1 FROM reported_playtime r JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=games.id AND r.last_played_at IS NOT NULL))",
            // Something on Steam looks like the game and its page asks: "Needs a match".
            "unmatched" => "EXISTS(SELECT 1 FROM store_match_states m WHERE m.game_id=games.id AND m.source='unsure')",
            _ => "1=1",
        });
    }
}

/// `EXISTS(SELECT 1 FROM (<each emulator game and its system>) e`: games from ROM folders by their folder's
/// system, and games from emulator libraries that are one system by themselves (RPCS3: PlayStation 3).
/// Which sources those are comes from `crate::sources::ONE_SYSTEM_SOURCES`, not from this file.
fn push_emulated(builder: &mut sqlx::QueryBuilder<sqlx::Sqlite>) {
    builder.push(
        "EXISTS(SELECT 1 FROM (SELECT s.game_id, rs.platform FROM game_sources s \
         JOIN rom_groups g ON g.id=s.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id \
         WHERE s.source_instance_id=",
    );
    builder.push_bind(crate::sources::emulation::SOURCE_INSTANCE_ID);
    for (source, platform) in SYSTEM_SOURCES {
        builder
            .push(" UNION SELECT s.game_id, ")
            .push_bind(*platform)
            .push(" FROM game_sources s WHERE s.source_instance_id=")
            .push_bind(*source);
    }
    builder.push(") e");
}

use crate::sources::ONE_SYSTEM_SOURCES as SYSTEM_SOURCES;

/// Sidebar counts: every count leaves hidden games out.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCounts {
    pub all: i64,
    pub recent: i64,
    pub favorites: i64,
    pub installed: i64,
    pub wanted: i64,
    pub backlog: i64,
    pub playing: i64,
    pub completed: i64,
    /// Games the user hid (not ones removed from the library), for the "Hidden games" entry.
    pub hidden: i64,
    /// Games whose page asks which Steam game they are.
    pub unmatched: i64,
    pub sources: Vec<SourceCount>,
    /// Emulator games by system (PS2, PS3…), for the sidebar's Emulators row; empty systems are left out.
    pub systems: Vec<SystemCount>,
    /// Emulator games of every system, each counted once.
    pub emulators: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SystemCount {
    pub platform: String,
    pub count: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SourceCount {
    pub source_instance_id: String,
    pub display_name: String,
    pub count: i64,
}

impl LibraryStore {
    pub async fn counts(&self) -> Result<LibraryCounts, LibraryPersistenceError> {
        let mut totals = LibraryCounts::default();
        let mut tx = self.pool.begin().await?;
        for (filter, slot) in [
            ("all", &mut totals.all),
            ("recent", &mut totals.recent),
            ("favorites", &mut totals.favorites),
            ("installed", &mut totals.installed),
            ("wanted", &mut totals.wanted),
            ("backlog", &mut totals.backlog),
            ("playing", &mut totals.playing),
            ("completed", &mut totals.completed),
            ("unmatched", &mut totals.unmatched),
        ] {
            let mut query =
                sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM games WHERE ");
            push_filter(&mut query, filter);
            query.push(" AND ").push(VISIBLE);
            *slot = query.build_query_scalar().fetch_one(&mut *tx).await?;
        }
        let mut hidden =
            sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM games WHERE ");
        push_filter(&mut hidden, "hidden");
        totals.hidden = hidden.build_query_scalar().fetch_one(&mut *tx).await?;
        totals.sources = sqlx::query_as::<_, SourceCount>(
            "SELECT si.id AS source_instance_id, si.display_name, \
             (SELECT COUNT(DISTINCT s.game_id) FROM game_sources s JOIN games ON games.id=s.game_id \
              WHERE s.source_instance_id=si.id AND NOT EXISTS(SELECT 1 FROM collection_entries c WHERE c.game_id=games.id AND c.hidden=1)) AS count \
             FROM source_instances si WHERE si.enabled=1 ORDER BY si.display_name COLLATE NOCASE, si.id",
        )
        .fetch_all(&mut *tx)
        .await?;
        // One pass over emulator games: per system, and the total with each game once.
        let mut systems = {
            let mut list =
                sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT platform, game_id FROM (");
            list.push("SELECT s.game_id, rs.platform FROM game_sources s \
                JOIN rom_groups g ON g.id=s.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id \
                WHERE s.source_instance_id=")
                .push_bind(crate::sources::emulation::SOURCE_INSTANCE_ID);
            for (source, platform) in SYSTEM_SOURCES {
                list.push(" UNION SELECT s.game_id, ")
                    .push_bind(*platform)
                    .push(" FROM game_sources s WHERE s.source_instance_id=")
                    .push_bind(*source);
            }
            list.push(") e JOIN games ON games.id=e.game_id WHERE ")
                .push(VISIBLE);
            list
        };
        let rows: Vec<(String, String)> = systems.build_query_as().fetch_all(&mut *tx).await?;
        let mut per_system =
            std::collections::BTreeMap::<String, std::collections::BTreeSet<&str>>::new();
        let mut every = std::collections::BTreeSet::new();
        for (platform, game) in &rows {
            per_system
                .entry(platform.clone())
                .or_default()
                .insert(game.as_str());
            every.insert(game.as_str());
        }
        totals.emulators = every.len() as i64;
        totals.systems = per_system
            .into_iter()
            .map(|(platform, games)| SystemCount {
                platform,
                count: games.len() as i64,
            })
            .collect();
        tx.commit().await?;
        Ok(totals)
    }
}
