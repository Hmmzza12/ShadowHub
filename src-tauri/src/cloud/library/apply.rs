//! Applies a merged library document to this PC in one transaction. Only real
//! differences are written, through the same provenance rules as the UI: user
//! fields stay user-authored, provider and source data are never touched, and
//! every field change is archived in the metadata audit.
use super::collect::resolve;
use super::document::{Document, GameEntry, SETTINGS};
use crate::domain::metadata::validate_field;
use crate::persistence::metadata::{archive, bump, set_field};
use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;
use std::collections::{BTreeMap, BTreeSet};

pub type Result<T> = std::result::Result<T, String>;
fn db(_: sqlx::Error) -> String {
    "cloud_library_apply_failed".into()
}

/// A local edit landed after the plan read this PC: the plan is stale (F30).
pub const LOCAL_CHANGED: &str = "cloud_library_local_changed";
/// Every local library edit bumps the revision; settings carry their own time.
const MARKER: &str = "SELECT (SELECT library_revision FROM library_meta WHERE singleton=1),(SELECT updated_at FROM presentation_settings WHERE singleton=1)";

/// More than this many changed games, or more than a quarter of the library once
/// more than `GUARD_FLOOR` games change, needs the user's confirmation (D19).
pub const GUARD_GAMES: usize = 50;
pub const GUARD_FLOOR: usize = 10;

#[derive(Clone, Debug, PartialEq)]
pub enum Write {
    Collection {
        game: String,
        favorite: bool,
        status: Option<String>,
        hidden: bool,
    },
    Field {
        game: String,
        field: String,
        value: Option<String>,
    },
    Setting {
        key: String,
        value: Value,
    },
    Session {
        id: String,
        game: String,
        started_at: i64,
        ended_at: i64,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub games_changed: usize,
    pub favorites: usize,
    /// Games that become hidden on this PC.
    pub hidden: usize,
    /// Games that become visible again on this PC (F32).
    pub shown: usize,
    pub statuses: usize,
    pub edited_fields: usize,
    pub settings: usize,
    pub sessions: usize,
    pub artwork: usize,
    pub matches: usize,
    /// Games known from other PCs that are not on this PC.
    pub not_on_this_pc: usize,
    pub local_games: usize,
}

#[derive(Debug, Default)]
pub struct Plan {
    pub writes: Vec<Write>,
    /// Changes that need the network on this PC (an artwork download or a
    /// provider fetch). They run after the transaction, through the app's own
    /// metadata paths, and are retried by later syncs until they succeed.
    pub followups: Vec<FollowUp>,
    pub summary: Summary,
    /// The local marker the plan was made from; `apply` refuses a changed one.
    pub expected: Option<(i64, i64)>,
}
#[derive(Clone, Debug, PartialEq)]
pub enum FollowUp {
    Artwork {
        asset: String,
    },
    Match {
        game: String,
        provider: String,
        id: Option<String>,
    },
}
impl Plan {
    pub fn needs_review(&self) -> bool {
        let changed = self.summary.games_changed;
        changed > GUARD_GAMES || (changed > GUARD_FLOOR && changed * 4 > self.summary.local_games)
    }
}

/// This PC's current collection and settings values, defaults included.
#[derive(Debug, Default)]
pub struct Current {
    pub collection: BTreeMap<String, (bool, Option<String>, bool)>,
    pub settings: BTreeMap<String, Value>,
    pub sessions: BTreeSet<String>,
    /// Artwork candidates on this PC: (game, kind, provider, url) -> (asset, chosen by the user).
    pub artwork: BTreeMap<(String, String, String, String), (String, bool)>,
    /// Manual provider matches: (game, provider) -> match ID, `None` when disabled.
    pub matches: BTreeMap<(String, String), Option<String>>,
    /// Read first, so an edit made while the pass collects is caught at apply.
    pub marker: Option<(i64, i64)>,
}
pub async fn current(pool: &SqlitePool) -> Result<Current> {
    let marker = sqlx::query_as(MARKER).fetch_one(pool).await.map_err(db)?;
    let collection = sqlx::query_as::<_, (String, bool, Option<String>, bool)>(
        "SELECT game_id,favorite,status,hidden FROM collection_entries",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    .into_iter()
    .map(|(g, f, s, h)| (g, (f, s, h)))
    .collect();
    let (theme, layout, reduce): (String, String, bool) = sqlx::query_as(
        "SELECT theme_id,library_layout,reduce_motion FROM presentation_settings WHERE singleton=1",
    )
    .fetch_one(pool)
    .await
    .map_err(db)?;
    let sessions = sqlx::query_scalar("SELECT id FROM play_sessions")
        .fetch_all(pool)
        .await
        .map_err(db)?
        .into_iter()
        .collect();
    let artwork = sqlx::query_as::<_, (String, String, String, String, String, bool)>(
        "SELECT game_id,kind,provider_id,source_url,id,selected AND manual FROM artwork_assets WHERE kind<>'screenshot'",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    .into_iter()
    .map(|(g, k, p, u, id, chosen)| ((g, k, p, u), (id, chosen)))
    .collect();
    let matches = sqlx::query_as::<_, (String, String, Option<String>, bool)>(
        "SELECT game_id,provider_id,match_id,disabled FROM provider_matches WHERE manual=1",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    .into_iter()
    .map(|(g, p, id, disabled)| ((g, p), if disabled { None } else { id }))
    .collect();
    Ok(Current {
        marker: Some(marker),
        artwork,
        matches,
        collection,
        settings: [
            ("theme".to_string(), Value::from(theme)),
            ("libraryLayout".to_string(), Value::from(layout)),
            ("reduceMotion".to_string(), Value::from(reduce)),
        ]
        .into(),
        sessions,
    })
}

/// The writes that make this PC match `target`. `local` is this PC's collected
/// document: an absent value there means the default.
pub fn plan(
    local: &Document,
    target: &Document,
    keys: &BTreeMap<String, BTreeSet<String>>,
    current: &Current,
) -> Plan {
    let mut plan = Plan {
        expected: current.marker,
        ..Default::default()
    };
    plan.summary.local_games = keys.len();
    let local_entries: BTreeMap<String, String> = resolve(local, keys)
        .into_iter()
        .map(|(entry, game)| (game, entry))
        .collect();
    let named = resolve(target, keys);
    // Only records that are new or changed in this pass count, not every game the
    // other PCs have (F28): `local` already carries the ones this PC has seen.
    plan.summary.not_on_this_pc = target
        .games
        .iter()
        .filter(|(key, entry)| !named.contains_key(*key) && local.games.get(*key) != Some(entry))
        .count();
    let empty = GameEntry::default();
    let mut changed: BTreeSet<String> = BTreeSet::new();
    let mut primary: BTreeMap<&String, &String> = BTreeMap::new();
    for (entry_key, game) in &named {
        primary.extend(target.games[entry_key].keys.iter().map(|k| (k, game)));
        let wanted = &target.games[entry_key];
        let have = local_entries
            .get(game)
            .and_then(|k| local.games.get(k))
            .unwrap_or(&empty);
        let (favorite, status, hidden) = current
            .collection
            .get(game)
            .cloned()
            .unwrap_or((false, None, false));
        let next_favorite = wanted.favorite.as_ref().map_or(favorite, |r| r.value);
        let next_hidden = wanted.hidden.as_ref().map_or(hidden, |r| r.value);
        let next_status = wanted
            .status
            .as_ref()
            .map_or(status.clone(), |r| r.value.clone());
        if (next_favorite, &next_status, next_hidden) != (favorite, &status, hidden) {
            plan.summary.favorites += usize::from(next_favorite != favorite);
            plan.summary.hidden += usize::from(next_hidden && !hidden);
            plan.summary.shown += usize::from(!next_hidden && hidden);
            plan.summary.statuses += usize::from(next_status != status);
            plan.writes.push(Write::Collection {
                game: game.clone(),
                favorite: next_favorite,
                status: next_status,
                hidden: next_hidden,
            });
            changed.insert(game.clone());
        }
        for (kind, register) in &wanted.artwork {
            let Some(choice) = &register.value else {
                continue;
            };
            let candidate = current.artwork.get(&(
                game.clone(),
                kind.clone(),
                choice.provider.clone(),
                choice.url.clone(),
            ));
            // A choice this PC has no candidate for yet waits for a metadata refresh.
            if let Some((asset, false)) = candidate {
                plan.followups.push(FollowUp::Artwork {
                    asset: asset.clone(),
                });
                plan.summary.artwork += 1;
                changed.insert(game.clone());
            }
        }
        for (provider, register) in &wanted.matches {
            if current.matches.get(&(game.clone(), provider.clone())) != Some(&register.value) {
                plan.followups.push(FollowUp::Match {
                    game: game.clone(),
                    provider: provider.clone(),
                    id: register.value.clone(),
                });
                plan.summary.matches += 1;
                changed.insert(game.clone());
            }
        }
        for (field, register) in &wanted.fields {
            if have.fields.get(field).map(|r| &r.value) != Some(&register.value) {
                plan.writes.push(Write::Field {
                    game: game.clone(),
                    field: field.clone(),
                    value: register.value.clone(),
                });
                plan.summary.edited_fields += 1;
                changed.insert(game.clone());
            }
        }
    }
    for key in SETTINGS {
        if let (Some(register), Some(now)) = (target.settings.get(*key), current.settings.get(*key))
        {
            if &register.value != now {
                plan.writes.push(Write::Setting {
                    key: (*key).into(),
                    value: register.value.clone(),
                });
                plan.summary.settings += 1;
            }
        }
    }
    for (id, session) in &target.sessions {
        if current.sessions.contains(id) {
            continue;
        }
        if let Some(game) = primary.get(&session.game) {
            plan.writes.push(Write::Session {
                id: id.clone(),
                game: (*game).clone(),
                started_at: session.started_at,
                ended_at: session.ended_at,
            });
            plan.summary.sessions += 1;
        }
    }
    plan.summary.games_changed = changed.len();
    plan
}

fn valid_field(field: &str, value: Option<&str>) -> bool {
    if field == "title" {
        value
            .and_then(|v| serde_json::from_str::<String>(v).ok())
            .is_some_and(|t| !t.trim().is_empty() && t.len() <= 512 && !t.contains('\0'))
    } else {
        validate_field(field, value).is_ok()
    }
}
fn valid_setting(key: &str, value: &Value) -> bool {
    match key {
        "theme" => value.as_str().is_some_and(|t| (1..=64).contains(&t.len())),
        "libraryLayout" => value
            .as_str()
            .is_some_and(|l| ["cover_grid", "detailed_list", "compact_list"].contains(&l)),
        "reduceMotion" => value.is_boolean(),
        _ => false,
    }
}

/// Writes the plan in one transaction. A value this PC cannot accept (for
/// example a field a newer version allows) is skipped, never half-written. A
/// plan made before a local edit is refused with `LOCAL_CHANGED`, so the edit
/// is never overwritten with the values the plan read (F30).
pub async fn apply(pool: &SqlitePool, plan: &Plan, now: i64) -> Result<usize> {
    let mut tx = pool.begin().await.map_err(db)?;
    if let Some(expected) = plan.expected {
        // Take the write lock first, so no edit can land between check and writes.
        sqlx::query("UPDATE library_meta SET library_revision=library_revision WHERE singleton=1")
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        let actual: (i64, i64) = sqlx::query_as(MARKER)
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?;
        if actual != expected {
            return Err(LOCAL_CHANGED.into());
        }
    }
    let mut written = 0;
    for write in &plan.writes {
        match write {
            Write::Collection {
                game,
                favorite,
                status,
                hidden,
            } => {
                if status
                    .as_deref()
                    .is_some_and(|s| !["wanted", "backlog", "playing", "completed"].contains(&s))
                {
                    continue;
                }
                sqlx::query("INSERT INTO collection_entries VALUES(?,?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET favorite=excluded.favorite,status=excluded.status,hidden=excluded.hidden,updated_at=excluded.updated_at")
                    .bind(game).bind(favorite).bind(status).bind(hidden).bind(now)
                    .execute(&mut *tx).await.map_err(db)?;
            }
            Write::Field { game, field, value } => {
                if !valid_field(field, value.as_deref()) {
                    continue;
                }
                let value = if field == "title" {
                    value
                        .as_deref()
                        .and_then(|v| serde_json::from_str::<String>(v).ok())
                } else {
                    value.clone()
                };
                let previous: Option<String> = if field == "title" {
                    sqlx::query_scalar("SELECT title FROM games WHERE id=?")
                } else {
                    sqlx::query_scalar(
                        "SELECT value_json FROM metadata_values WHERE game_id=? AND field_name=?",
                    )
                }
                .bind(game)
                .bind(field)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db)?
                .flatten();
                let audit = serde_json::json!({"previous": previous, "replacement": value, "action": "cloud_sync"});
                archive(&mut tx, game, game, field, &audit.to_string(), now)
                    .await
                    .map_err(db)?;
                set_field(&mut tx, game, field, value.as_deref(), None, now)
                    .await
                    .map_err(db)?;
            }
            Write::Setting { key, value } => {
                if !valid_setting(key, value) {
                    continue;
                }
                let sql = match key.as_str() {
                    "theme" => "UPDATE presentation_settings SET theme_id=?,updated_at=? WHERE singleton=1",
                    "libraryLayout" => "UPDATE presentation_settings SET library_layout=?,updated_at=? WHERE singleton=1",
                    _ => "UPDATE presentation_settings SET reduce_motion=?,updated_at=? WHERE singleton=1",
                };
                let query = sqlx::query(sql);
                let query = match value {
                    Value::Bool(b) => query.bind(*b),
                    other => query.bind(other.as_str().unwrap_or_default().to_owned()),
                };
                query.bind(now).execute(&mut *tx).await.map_err(db)?;
            }
            Write::Session {
                id,
                game,
                started_at,
                ended_at,
            } => {
                if ended_at < started_at || *started_at < 0 {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO play_sessions VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                )
                .bind(id)
                .bind(game)
                .bind(started_at)
                .bind(ended_at)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
            }
        }
        written += 1;
    }
    if written > 0 {
        bump(&mut tx, now).await.map_err(db)?;
    }
    tx.commit().await.map_err(db)?;
    Ok(written)
}

/// Puts this PC's saved pre-sync values back. Games and settings the snapshot
/// held no decision for go back to their defaults; play sessions stay (they
/// really happened), and a field that was not user-edited before stays edited
/// because the library has no "back to provider" action.
pub fn restore_plan(
    local: &Document,
    saved: &Document,
    keys: &BTreeMap<String, BTreeSet<String>>,
    current: &Current,
) -> Plan {
    let mut target = saved.clone();
    target.sessions.clear();
    for entry in target.games.values_mut() {
        let at = super::document::Stamp {
            time: 0,
            counter: 0,
            device: String::new(),
        };
        entry
            .favorite
            .get_or_insert_with(|| super::document::Register::new(false, at.clone()));
        entry
            .hidden
            .get_or_insert_with(|| super::document::Register::new(false, at.clone()));
        entry
            .status
            .get_or_insert_with(|| super::document::Register::new(None, at.clone()));
    }
    let saved_named: BTreeSet<String> = resolve(&target, keys).into_values().collect();
    for (game, entry_key) in resolve(local, keys).into_iter().map(|(e, g)| (g, e)) {
        if !saved_named.contains(&game) {
            // Games the snapshot did not know were default before the sync.
            let mut entry = GameEntry {
                keys: local.games[&entry_key].keys.clone(),
                ..Default::default()
            };
            let at = super::document::Stamp {
                time: 0,
                counter: 0,
                device: String::new(),
            };
            entry.favorite = Some(super::document::Register::new(false, at.clone()));
            entry.hidden = Some(super::document::Register::new(false, at.clone()));
            entry.status = Some(super::document::Register::new(None, at));
            target.games.insert(entry_key, entry);
        }
    }
    plan(local, &target, keys, current)
}

/// The base to keep after an undo (F26): the saved pre-sync document, except
/// that a title or field the undo could not put back keeps the register it was
/// synced with. Stamping it again on resume would publish the old value as a
/// new edit that beats another PC's newer one. `after` is this PC collected on
/// top of `synced` once the undo is applied: an unchanged register there is one
/// the undo did not revert.
pub fn keep_unreverted(
    mut saved: Document,
    synced: &Document,
    after: &Document,
    keys: &BTreeMap<String, BTreeSet<String>>,
) -> Document {
    let by_game = |document: &Document| -> BTreeMap<String, String> {
        resolve(document, keys)
            .into_iter()
            .map(|(entry, game)| (game, entry))
            .collect()
    };
    let synced_entries = by_game(synced);
    let saved_entries = by_game(&saved);
    for (entry_key, game) in resolve(after, keys) {
        let (Some(was), Some(now)) = (
            synced_entries.get(&game).and_then(|k| synced.games.get(k)),
            after.games.get(&entry_key),
        ) else {
            continue;
        };
        let name = now.name.clone().filter(|_| now.name == was.name);
        let fields: BTreeMap<_, _> = now
            .fields
            .iter()
            .filter(|(field, register)| was.fields.get(*field) == Some(*register))
            .map(|(field, register)| (field.clone(), register.clone()))
            .collect();
        if name.is_none() && fields.is_empty() {
            continue;
        }
        let target = match saved_entries.get(&game) {
            Some(key) => saved.games.get_mut(key),
            // A game the saved document did not know, unless its keys would
            // join another entry: that is never guessed.
            None if saved.games.values().all(|e| e.keys.is_disjoint(&now.keys)) => Some(
                saved
                    .games
                    .entry(entry_key.clone())
                    .or_insert_with(|| GameEntry {
                        keys: now.keys.clone(),
                        ..Default::default()
                    }),
            ),
            None => None,
        };
        if let Some(target) = target {
            if name.is_some() {
                target.name = name;
            }
            target.fields.extend(fields);
        }
    }
    saved
}

#[cfg(test)]
mod tests {
    use super::super::collect::{
        collect, local_keys,
        tests::{database, game},
    };
    use super::super::document::{Register, Session, Stamp};
    use super::super::merge::merge;
    use super::*;

    fn at(time: i64, device: &str) -> Stamp {
        Stamp {
            time,
            counter: 0,
            device: device.into(),
        }
    }

    #[tokio::test]
    async fn remote_decisions_are_applied_with_user_provenance_and_audit_then_stay_stable() {
        let (_dir, pool) = database().await;
        let hades = game(&pool, "Hades", Some("1145360")).await;
        game(&pool, "Celeste", Some("504230")).await;
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let mut remote = Document::default();
        remote.games.insert(
            "store:steam:1145360".into(),
            GameEntry {
                keys: ["store:steam:1145360".to_string()].into(),
                favorite: Some(Register::new(true, at(50, "pc-b"))),
                status: Some(Register::new(Some("completed".into()), at(50, "pc-b"))),
                fields: [
                    (
                        "title".to_string(),
                        Register::new(Some("\"Hades (2020)\"".into()), at(60, "pc-b")),
                    ),
                    (
                        "genres".to_string(),
                        Register::new(Some("[\"Roguelike\"]".into()), at(60, "pc-b")),
                    ),
                ]
                .into(),
                ..Default::default()
            },
        );
        remote.games.insert(
            "store:gog:9".into(),
            GameEntry {
                keys: ["store:gog:9".to_string()].into(),
                favorite: Some(Register::new(true, at(1, "pc-b"))),
                ..Default::default()
            },
        );
        remote.settings.insert(
            "libraryLayout".into(),
            Register::new(Value::from("compact_list"), at(70, "pc-b")),
        );
        remote.sessions.insert(
            "remote-session".into(),
            Session {
                game: "store:steam:1145360".into(),
                started_at: 1_000,
                ended_at: 4_000,
                device: "pc-b".into(),
            },
        );
        let merged = merge(&local, &remote);
        let keys = local_keys(&pool).await.unwrap();
        let changes = plan(&local, &merged, &keys, &current(&pool).await.unwrap());
        assert_eq!(
            changes.summary,
            Summary {
                games_changed: 1,
                favorites: 1,
                hidden: 0,
                shown: 0,
                statuses: 1,
                edited_fields: 2,
                settings: 1,
                sessions: 1,
                artwork: 0,
                matches: 0,
                not_on_this_pc: 1,
                local_games: 2
            }
        );
        assert!(!changes.needs_review());
        assert_eq!(
            apply(
                &pool,
                &changes,
                crate::persistence::metadata::now().unwrap()
            )
            .await
            .unwrap(),
            5
        );

        let (title, provenance): (String, String) = sqlx::query_as("SELECT g.title,p.provenance_kind FROM games g JOIN field_provenance p ON p.game_id=g.id AND p.field_name='title' WHERE g.id=?").bind(&hades).fetch_one(&pool).await.unwrap();
        assert_eq!(
            (title.as_str(), provenance.as_str()),
            ("Hades (2020)", "user")
        );
        let audits: i64 = sqlx::query_scalar("SELECT count(*) FROM metadata_audit WHERE game_id=? AND payload_json LIKE '%cloud_sync%'").bind(&hades).fetch_one(&pool).await.unwrap();
        assert_eq!(audits, 2);
        let collection: (bool, Option<String>) =
            sqlx::query_as("SELECT favorite,status FROM collection_entries WHERE game_id=?")
                .bind(&hades)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(collection, (true, Some("completed".into())));
        let layout: String = sqlx::query_scalar("SELECT library_layout FROM presentation_settings")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(layout, "compact_list");
        let playtime: i64 = sqlx::query_scalar(
            "SELECT sum(ended_at-started_at) FROM play_sessions WHERE game_id=?",
        )
        .bind(&hades)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(playtime, 3_000);

        // Collecting on top of the applied document finds no new local edits,
        // and planning again writes nothing.
        let after = collect(&pool, &merged, "pc-a").await.unwrap();
        assert_eq!(merge(&after, &merged), after);
        let again = plan(
            &after,
            &merge(&after, &merged),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert!(again.writes.is_empty(), "{:?}", again.writes);
    }

    #[tokio::test]
    async fn only_new_or_changed_records_of_games_not_on_this_pc_are_counted() {
        let (_dir, pool) = database().await;
        game(&pool, "Hades", Some("1")).await;
        let keys = local_keys(&pool).await.unwrap();
        let other = |favorite: bool| GameEntry {
            keys: ["store:gog:9".to_string()].into(),
            favorite: Some(Register::new(favorite, at(5, "pc-b"))),
            ..Default::default()
        };
        let mut remote = Document::default();
        remote.games.insert("store:gog:9".into(), other(true));
        // First seen: counted.
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let first = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert_eq!(first.summary.not_on_this_pc, 1);
        // Already in the base and unchanged: not counted again.
        let base = merge(&local, &remote);
        let local = collect(&pool, &base, "pc-a").await.unwrap();
        let unchanged = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert_eq!(unchanged.summary.not_on_this_pc, 0);
        // Changed on the other PC: counted.
        let mut later = Document::default();
        let mut entry = other(false);
        entry.favorite = Some(Register::new(false, at(6, "pc-b")));
        later.games.insert("store:gog:9".into(), entry);
        let changed = plan(
            &local,
            &merge(&local, &later),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert_eq!(changed.summary.not_on_this_pc, 1);
    }

    #[tokio::test]
    async fn games_shown_again_are_counted_apart_from_games_hidden() {
        let (_dir, pool) = database().await;
        let mut games = Vec::new();
        for i in 0..4 {
            games.push(game(&pool, &format!("Game {i}"), Some(&i.to_string())).await);
        }
        // Games 0-2 are hidden on this PC; game 3 is visible.
        for g in &games[..3] {
            sqlx::query("INSERT INTO collection_entries VALUES(?,0,NULL,1,10)")
                .bind(g)
                .execute(&pool)
                .await
                .unwrap();
        }
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let mut remote = Document::default();
        for (i, hidden) in [(0, false), (1, false), (2, false), (3, true)] {
            let key = format!("store:steam:{i}");
            remote.games.insert(
                key.clone(),
                GameEntry {
                    keys: [key].into(),
                    hidden: Some(Register::new(hidden, at(20, "pc-b"))),
                    ..Default::default()
                },
            );
        }
        let keys = local_keys(&pool).await.unwrap();
        let changes = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert_eq!(
            (changes.summary.shown, changes.summary.hidden),
            (3, 1),
            "un-hiding is not reported as hiding"
        );
    }

    #[tokio::test]
    async fn invalid_remote_values_are_skipped_and_large_changes_need_review() {
        let (_dir, pool) = database().await;
        let mut games = Vec::new();
        for i in 0..60 {
            games.push(game(&pool, &format!("Game {i}"), Some(&i.to_string())).await);
        }
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let mut remote = Document::default();
        for i in 0..60 {
            let key = format!("store:steam:{i}");
            remote.games.insert(
                key.clone(),
                GameEntry {
                    keys: [key].into(),
                    hidden: Some(Register::new(true, at(5, "pc-b"))),
                    ..Default::default()
                },
            );
        }
        remote
            .games
            .get_mut("store:steam:0")
            .unwrap()
            .fields
            .insert(
                "title".into(),
                Register::new(Some("\"   \"".into()), at(5, "pc-b")),
            );
        remote.settings.insert(
            "theme".into(),
            Register::new(Value::from(""), at(5, "pc-b")),
        );
        let keys = local_keys(&pool).await.unwrap();
        let changes = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert_eq!(changes.summary.games_changed, 60);
        assert!(changes.needs_review());
        // 60 collection writes; the blank title and empty theme are refused.
        assert_eq!(
            apply(
                &pool,
                &changes,
                crate::persistence::metadata::now().unwrap()
            )
            .await
            .unwrap(),
            60
        );
        let title: String = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(&games[0])
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(title, "Game 0");
        let theme: String = sqlx::query_scalar("SELECT theme_id FROM presentation_settings")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(theme, "shadow-dark");
    }

    #[tokio::test]
    async fn undo_puts_the_saved_values_back_and_defaults_for_games_it_did_not_know() {
        let (_dir, pool) = database().await;
        let hades = game(&pool, "Hades", Some("1")).await;
        let celeste = game(&pool, "Celeste", Some("2")).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,'playing',0,10)")
            .bind(&hades)
            .execute(&pool)
            .await
            .unwrap();
        let saved = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        // A sync then changed Hades and favorited Celeste.
        sqlx::query(
            "UPDATE collection_entries SET favorite=0,status='completed',hidden=1 WHERE game_id=?",
        )
        .bind(&hades)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,NULL,0,20)")
            .bind(&celeste)
            .execute(&pool)
            .await
            .unwrap();
        let local = collect(&pool, &saved, "pc-a").await.unwrap();
        let keys = local_keys(&pool).await.unwrap();
        let changes = restore_plan(&local, &saved, &keys, &current(&pool).await.unwrap());
        apply(
            &pool,
            &changes,
            crate::persistence::metadata::now().unwrap(),
        )
        .await
        .unwrap();
        let rows: Vec<(String, bool, Option<String>, bool)> = sqlx::query_as(
            "SELECT game_id,favorite,status,hidden FROM collection_entries ORDER BY game_id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        let by_game: BTreeMap<_, _> = rows
            .into_iter()
            .map(|(g, f, s, h)| (g, (f, s, h)))
            .collect();
        assert_eq!(by_game[&hades], (true, Some("playing".into()), false));
        assert_eq!(by_game[&celeste], (false, None, false));
    }

    #[tokio::test]
    async fn synced_artwork_and_matches_become_follow_ups_only_when_this_pc_can_apply_them() {
        let (_dir, pool) = database().await;
        let hades = game(&pool, "Hades", Some("1")).await;
        game(&pool, "Celeste", Some("2")).await;
        let candidate = "https://img.example/hades.png";
        sqlx::query(
            "INSERT INTO artwork_assets VALUES('asset-1',?,'steamgriddb','cover',?,NULL,'a',0,0,1)",
        )
        .bind(&hades)
        .bind(candidate)
        .execute(&pool)
        .await
        .unwrap();
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let mut remote = Document::default();
        let art = |url: &str| {
            Register::new(
                Some(super::super::document::Artwork {
                    provider: "steamgriddb".into(),
                    url: url.into(),
                }),
                at(5, "pc-b"),
            )
        };
        remote.games.insert(
            "store:steam:1".into(),
            GameEntry {
                keys: ["store:steam:1".to_string()].into(),
                artwork: [("cover".to_string(), art(candidate))].into(),
                matches: [(
                    "igdb".to_string(),
                    Register::new(Some("1942".into()), at(5, "pc-b")),
                )]
                .into(),
                ..Default::default()
            },
        );
        // No candidate for this image on this PC yet: it waits for a refresh.
        remote.games.insert(
            "store:steam:2".into(),
            GameEntry {
                keys: ["store:steam:2".to_string()].into(),
                artwork: [("cover".to_string(), art("https://img.example/unknown.png"))].into(),
                ..Default::default()
            },
        );
        let keys = local_keys(&pool).await.unwrap();
        let changes = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert_eq!(
            changes.followups,
            vec![
                FollowUp::Artwork {
                    asset: "asset-1".into()
                },
                FollowUp::Match {
                    game: hades.clone(),
                    provider: "igdb".into(),
                    id: Some("1942".into())
                },
            ]
        );
        assert_eq!((changes.summary.artwork, changes.summary.matches), (1, 1));
        assert!(
            changes.writes.is_empty(),
            "follow-ups are not written in the transaction"
        );
        // Once applied, nothing is planned again.
        sqlx::query("UPDATE artwork_assets SET selected=1,manual=1 WHERE id='asset-1'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO provider_matches VALUES(?,'igdb','1942',1,0,9)")
            .bind(&hades)
            .execute(&pool)
            .await
            .unwrap();
        let after = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        assert!(after.followups.is_empty(), "{:?}", after.followups);
    }

    /// One sync pass as the job runs it, against an in-memory Cloud document.
    async fn sync(pool: &SqlitePool, cloud: &mut Option<Document>, device: &str) {
        let base: Option<String> = sqlx::query_scalar("SELECT base_json FROM library_sync_state")
            .fetch_one(pool)
            .await
            .unwrap();
        let base = base
            .map(|b| Document::decode(b.as_bytes()).unwrap())
            .unwrap_or_default();
        let local = collect(pool, &base, device).await.unwrap();
        let merged = merge(&local, cloud.as_ref().unwrap_or(&Document::default()));
        let keys = local_keys(pool).await.unwrap();
        let changes = plan(&local, &merged, &keys, &current(pool).await.unwrap());
        apply(pool, &changes, crate::persistence::metadata::now().unwrap())
            .await
            .unwrap();
        super::super::collect::mark_synced(pool, &merged)
            .await
            .unwrap();
        sqlx::query("UPDATE library_sync_state SET base_json=?,last_sync=?")
            .bind(String::from_utf8(merged.encode().unwrap()).unwrap())
            .bind(crate::persistence::metadata::now().unwrap())
            .execute(pool)
            .await
            .unwrap();
        *cloud = Some(merged);
    }
    async fn collection(pool: &SqlitePool, game: &str) -> (bool, Option<String>, bool) {
        sqlx::query_as("SELECT favorite,status,hidden FROM collection_entries WHERE game_id=?")
            .bind(game)
            .fetch_optional(pool)
            .await
            .unwrap()
            .unwrap_or((false, None, false))
    }

    #[tokio::test]
    async fn a_game_installed_later_on_another_pc_arrives_with_its_synced_decisions() {
        let mut cloud: Option<Document> = None;
        let (_one_dir, pc1) = database().await;
        let x1 = game(&pc1, "Game X", Some("100")).await;
        let a1 = game(&pc1, "Game A", Some("200")).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,NULL,0,?)")
            .bind(&x1)
            .bind(crate::persistence::metadata::now().unwrap())
            .execute(&pc1)
            .await
            .unwrap();
        sync(&pc1, &mut cloud, "pc-1").await;

        // PC 2 does not have X. It syncs and edits other games.
        let (_two_dir, pc2) = database().await;
        let a2 = game(&pc2, "Game A", Some("200")).await;
        let b2 = game(&pc2, "Game B", Some("300")).await;
        sync(&pc2, &mut cloud, "pc-2").await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,0,'playing',0,?),(?,1,NULL,0,?)")
            .bind(&a2)
            .bind(crate::persistence::metadata::now().unwrap())
            .bind(&b2)
            .bind(crate::persistence::metadata::now().unwrap())
            .execute(&pc2)
            .await
            .unwrap();
        sync(&pc2, &mut cloud, "pc-2").await;
        // X's record stays in the Cloud document, untouched by PC 2's syncs.
        let x = &cloud.as_ref().unwrap().games["store:steam:100"];
        assert!(x.favorite.as_ref().unwrap().value);
        assert_eq!(x.favorite.as_ref().unwrap().at.device, "pc-1");

        // PC 2 now gets X from a store scan, with a fresh default collection row.
        let x2 = game(&pc2, "Game X", Some("100")).await;
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,0,'backlog',0,?)")
            .bind(&x2)
            .bind(crate::persistence::metadata::now().unwrap())
            .execute(&pc2)
            .await
            .unwrap();
        sync(&pc2, &mut cloud, "pc-2").await;
        assert_eq!(
            collection(&pc2, &x2).await,
            (true, Some("backlog".into()), false),
            "X arrives favorited; its own status is kept because no PC decided one"
        );
        assert!(
            cloud.as_ref().unwrap().games["store:steam:100"]
                .favorite
                .as_ref()
                .unwrap()
                .value
        );

        // PC 1 sees PC 2's edits, and X is still favorited there.
        sync(&pc1, &mut cloud, "pc-1").await;
        assert_eq!(
            collection(&pc1, &a1).await,
            (false, Some("playing".into()), false)
        );
        assert_eq!(
            collection(&pc1, &x1).await,
            (true, Some("backlog".into()), false)
        );
        // Later edits on PC 2 to X are ordinary edits again.
        sqlx::query("UPDATE collection_entries SET favorite=0,updated_at=? WHERE game_id=?")
            .bind(crate::persistence::metadata::now().unwrap() + 1_000)
            .bind(&x2)
            .execute(&pc2)
            .await
            .unwrap();
        sync(&pc2, &mut cloud, "pc-2").await;
        sync(&pc1, &mut cloud, "pc-1").await;
        assert!(!collection(&pc1, &x1).await.0);
    }

    #[tokio::test]
    async fn undo_restores_only_this_pc_pauses_sync_and_resuming_offers_the_review_again() {
        let now = || crate::persistence::metadata::now().unwrap();
        let mut cloud: Option<Document> = None;
        let (_one_dir, pc1) = database().await;
        let x1 = game(&pc1, "Game X", Some("100")).await;
        let a1 = game(&pc1, "Game A", Some("200")).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,NULL,0,?),(?,0,'playing',0,?)")
            .bind(&x1)
            .bind(now())
            .bind(&a1)
            .bind(now())
            .execute(&pc1)
            .await
            .unwrap();
        sync(&pc1, &mut cloud, "pc-1").await;

        // PC 2's first sync, as the job runs it: its state is saved for undo first.
        let (_two_dir, pc2) = database().await;
        let x2 = game(&pc2, "Game X", Some("100")).await;
        let a2 = game(&pc2, "Game A", Some("200")).await;
        let c2 = game(&pc2, "Game C", Some("300")).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,NULL,0,?)")
            .bind(&c2)
            .bind(now())
            .execute(&pc2)
            .await
            .unwrap();
        let saved = collect(&pc2, &Document::default(), "pc-2").await.unwrap();
        sqlx::query("UPDATE library_sync_state SET enabled=1,undo_json=?,undo_until=?")
            .bind(String::from_utf8(saved.encode().unwrap()).unwrap())
            .bind(now() + 86_400_000)
            .execute(&pc2)
            .await
            .unwrap();
        sync(&pc2, &mut cloud, "pc-2").await;
        sqlx::query("UPDATE library_sync_state SET first_sync_done=1")
            .execute(&pc2)
            .await
            .unwrap();
        assert_eq!(collection(&pc2, &x2).await, (true, None, false));
        let server = cloud.clone().unwrap();

        // Undo: PC 2 only, and sync pauses there.
        super::super::job::undo_local(&pc2, "pc-2").await.unwrap();
        assert_eq!(collection(&pc2, &x2).await, (false, None, false));
        assert_eq!(collection(&pc2, &a2).await, (false, None, false));
        assert_eq!(collection(&pc2, &c2).await, (true, None, false));
        let (enabled, first_done, undo): (bool, bool, Option<String>) =
            sqlx::query_as("SELECT enabled,first_sync_done,undo_json FROM library_sync_state")
                .fetch_one(&pc2)
                .await
                .unwrap();
        assert!(!enabled && !first_done && undo.is_none());
        assert_eq!(
            cloud.as_ref(),
            Some(&server),
            "PC 1's server state is unchanged"
        );

        // Resuming: the next pass publishes nothing of the undo, and its review
        // offers the other PCs' values again.
        let base: String = sqlx::query_scalar("SELECT base_json FROM library_sync_state")
            .fetch_one(&pc2)
            .await
            .unwrap();
        let local = collect(&pc2, &Document::decode(base.as_bytes()).unwrap(), "pc-2")
            .await
            .unwrap();
        let merged = merge(&local, &server);
        assert_eq!(merged, server, "nothing from the undo would be uploaded");
        let keys = local_keys(&pc2).await.unwrap();
        let review = plan(&local, &merged, &keys, &current(&pc2).await.unwrap());
        assert_eq!((review.summary.favorites, review.summary.statuses), (1, 1));
        // PC 1 still has its own library.
        assert_eq!(collection(&pc1, &x1).await, (true, None, false));
        assert_eq!(
            collection(&pc1, &a1).await,
            (false, Some("playing".into()), false)
        );
    }

    #[tokio::test]
    async fn a_plan_made_before_a_local_edit_is_refused_and_the_edit_survives() {
        let now = || crate::persistence::metadata::now().unwrap();
        let (_dir, pool) = database().await;
        let hades = game(&pool, "Hades", Some("1")).await;
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let mut remote = Document::default();
        remote.games.insert(
            "store:steam:1".into(),
            GameEntry {
                keys: ["store:steam:1".to_string()].into(),
                hidden: Some(Register::new(true, at(5, "pc-b"))),
                ..Default::default()
            },
        );
        let keys = local_keys(&pool).await.unwrap();
        let stale = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        // The user favorites Hades after the pass read this PC.
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,NULL,0,?)")
            .bind(&hades)
            .bind(now())
            .execute(&mut *tx)
            .await
            .unwrap();
        bump(&mut tx, now()).await.unwrap();
        tx.commit().await.unwrap();
        assert_eq!(
            apply(&pool, &stale, now()).await,
            Err(LOCAL_CHANGED.to_string())
        );
        assert_eq!(collection(&pool, &hades).await, (true, None, false));

        // A settings change is caught the same way.
        let stale = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        sqlx::query("UPDATE presentation_settings SET theme_id='edited',updated_at=updated_at+1")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            apply(&pool, &stale, now()).await,
            Err(LOCAL_CHANGED.to_string())
        );

        // Collected again, the pass keeps the edit and applies the remote value.
        let local = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let fresh = plan(
            &local,
            &merge(&local, &remote),
            &keys,
            &current(&pool).await.unwrap(),
        );
        apply(&pool, &fresh, now()).await.unwrap();
        assert_eq!(collection(&pool, &hades).await, (true, None, true));
    }

    #[tokio::test]
    async fn after_an_undo_a_title_it_could_not_revert_is_not_stamped_again() {
        let now = || crate::persistence::metadata::now().unwrap();
        let mut cloud: Option<Document> = None;
        let (_one_dir, pc1) = database().await;
        let a1 = game(&pc1, "Game A", Some("200")).await;
        sqlx::query("UPDATE games SET title='Alpha (pc-1)',updated_at=? WHERE id=?")
            .bind(now())
            .bind(&a1)
            .execute(&pc1)
            .await
            .unwrap();
        sqlx::query("INSERT INTO field_provenance VALUES(?,'title','user',NULL,NULL,?)")
            .bind(&a1)
            .bind(now())
            .execute(&pc1)
            .await
            .unwrap();
        sync(&pc1, &mut cloud, "pc-1").await;
        let server = cloud.clone().unwrap();
        let synced_title = server.games["store:steam:200"].fields["title"].clone();

        // PC 2's first sync brings the title; then PC 2 undoes it.
        let (_two_dir, pc2) = database().await;
        let a2 = game(&pc2, "Game A", Some("200")).await;
        let saved = collect(&pc2, &Document::default(), "pc-2").await.unwrap();
        sqlx::query("UPDATE library_sync_state SET enabled=1,undo_json=?,undo_until=?")
            .bind(String::from_utf8(saved.encode().unwrap()).unwrap())
            .bind(now() + 86_400_000)
            .execute(&pc2)
            .await
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        sync(&pc2, &mut cloud, "pc-2").await;
        super::super::job::undo_local(&pc2, "pc-2").await.unwrap();
        let title: String = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(&a2)
            .fetch_one(&pc2)
            .await
            .unwrap();
        assert_eq!(
            title, "Alpha (pc-1)",
            "the library has no way back to the provider title"
        );

        // Resuming publishes the title with PC 1's stamp, not a new PC 2 stamp.
        let base: String = sqlx::query_scalar("SELECT base_json FROM library_sync_state")
            .fetch_one(&pc2)
            .await
            .unwrap();
        let local = collect(&pc2, &Document::decode(base.as_bytes()).unwrap(), "pc-2")
            .await
            .unwrap();
        assert_eq!(local.games["store:steam:200"].fields["title"], synced_title);
        // So a newer title from another PC, edited offline before PC 2's sync and
        // uploaded later, still wins.
        let mut offline = server.clone();
        offline
            .games
            .get_mut("store:steam:200")
            .unwrap()
            .fields
            .insert(
                "title".into(),
                Register::new(
                    Some("\"Alpha (pc-3)\"".into()),
                    at(synced_title.at.time + 1, "pc-3"),
                ),
            );
        assert_eq!(
            merge(&local, &offline).games["store:steam:200"].fields["title"].value,
            Some("\"Alpha (pc-3)\"".into())
        );
    }
}
