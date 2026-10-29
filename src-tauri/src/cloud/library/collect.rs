//! Reads this PC's user decisions into a library document. Only values this PC
//! changed since the last applied document (`base`) get new stamps; everything
//! else keeps the stamp it already had. Untouched defaults are never published
//! as decisions, so a fresh PC cannot overwrite another PC's choices.
use super::document::{Document, GameEntry, Register, Session, SETTINGS};
use super::keys::{self, Index, Resolution};
use super::merge::next;
use serde_json::Value;
use sqlx::SqlitePool;
use std::collections::{BTreeMap, BTreeSet};

pub type Result<T> = std::result::Result<T, String>;
fn db(_: sqlx::Error) -> String {
    "cloud_library_local_read_failed".into()
}

/// Portable keys of every local game. Games no store, catalogue or ROM names get
/// a generated personal key, stored once so it stays the same.
pub async fn local_keys(pool: &SqlitePool) -> Result<BTreeMap<String, BTreeSet<String>>> {
    let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (game, source, external) in sqlx::query_as::<_, (String, String, String)>(
        "SELECT gs.game_id,si.source_type_id,gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    {
        if let Some(key) = keys::store(&source, &external) {
            out.entry(game).or_default().insert(key);
        }
    }
    for (game, namespace, value) in sqlx::query_as::<_, (String, String, String)>(
        "SELECT game_id,namespace,value FROM catalogue_identifiers",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    {
        if let Some(key) = keys::catalogue(&namespace, &value) {
            out.entry(game).or_default().insert(key);
        }
    }
    for (game, platform, group, size) in sqlx::query_as::<_, (String, String, String, i64)>(
        "SELECT gs.game_id,rs.platform,g.group_key,(SELECT coalesce(sum(f.file_size),0) FROM rom_files f WHERE f.rom_group_id=g.id) FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id AND si.source_type_id='emulation' JOIN rom_groups g ON g.id=gs.external_id JOIN rom_sources rs ON rs.id=g.rom_source_id",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    {
        if let Some(key) = keys::rom(&platform, u64::try_from(size).unwrap_or(0), &group) {
            out.entry(game).or_default().insert(key);
        }
    }
    let personal: BTreeMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT game_id,personal_key FROM game_sync_keys")
            .fetch_all(pool)
            .await
            .map_err(db)?
            .into_iter()
            .collect();
    let games: Vec<String> = sqlx::query_scalar("SELECT id FROM games ORDER BY id")
        .fetch_all(pool)
        .await
        .map_err(db)?;
    for game in games {
        if out.contains_key(&game) {
            continue;
        }
        let key = match personal.get(&game) {
            Some(key) => key.clone(),
            None => {
                let key = keys::personal(&uuid::Uuid::new_v4().to_string())
                    .ok_or("cloud_library_local_read_failed")?;
                sqlx::query("INSERT INTO game_sync_keys(game_id,personal_key) VALUES(?,?) ON CONFLICT(game_id) DO NOTHING")
                    .bind(&game)
                    .bind(&key)
                    .execute(pool)
                    .await
                    .map_err(db)?;
                sqlx::query_scalar("SELECT personal_key FROM game_sync_keys WHERE game_id=?")
                    .bind(&game)
                    .fetch_one(pool)
                    .await
                    .map_err(db)?
            }
        };
        out.entry(game).or_default().insert(key);
    }
    Ok(out)
}

/// Which local game each document entry names. Entries whose keys hit two local
/// games, and local games hit by two entries, are left out on both sides.
pub fn resolve(
    document: &Document,
    local: &BTreeMap<String, BTreeSet<String>>,
) -> BTreeMap<String, String> {
    let mut index = Index::default();
    for (game, keys) in local {
        index.insert(game, keys);
    }
    let mut claimed: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (entry_key, entry) in &document.games {
        if let Resolution::Local(game) = index.resolve(&entry.keys) {
            claimed.entry(game).or_default().push(entry_key.clone());
        }
    }
    claimed
        .into_iter()
        .filter(|(_, entries)| entries.len() == 1)
        .map(|(game, mut entries)| (entries.pop().unwrap(), game))
        .collect()
}

fn register<T: Clone + PartialEq>(
    seen: Option<&Register<T>>,
    value: T,
    edited_at: i64,
    device: &str,
    is_default: bool,
) -> Option<Register<T>> {
    match seen {
        Some(seen) if seen.value == value => Some(seen.clone()),
        Some(seen) => Some(Register::new(
            value,
            next(Some(&seen.at), edited_at, device),
        )),
        None if is_default => None,
        None => Some(Register::new(value, next(None, edited_at, device))),
    }
}

/// Builds the document that describes this PC now, on top of `base`.
pub async fn collect(pool: &SqlitePool, base: &Document, device: &str) -> Result<Document> {
    let local = local_keys(pool).await?;
    let mut document = base.clone();
    // Local games no base entry names start new entries; their keys go in first
    // so `resolve` treats every local game alike.
    let named: BTreeSet<String> = resolve(base, &local).into_values().collect();
    let mut index = Index::default();
    for (entry_key, entry) in &base.games {
        index.insert(entry_key, &entry.keys);
    }
    for (game, game_keys) in &local {
        if named.contains(game) || index.resolve(game_keys) != Resolution::Missing {
            continue;
        }
        let first = game_keys
            .iter()
            .next()
            .cloned()
            .ok_or("cloud_library_local_read_failed")?;
        document.games.insert(
            first,
            GameEntry {
                keys: game_keys.clone(),
                ..Default::default()
            },
        );
    }
    let entries = resolve(&document, &local);
    let by_game: BTreeMap<&String, &String> =
        entries.iter().map(|(entry, game)| (game, entry)).collect();

    let titles: BTreeMap<String, (String, i64)> =
        sqlx::query_as::<_, (String, String, i64)>("SELECT id,title,updated_at FROM games")
            .fetch_all(pool)
            .await
            .map_err(db)?
            .into_iter()
            .map(|(id, title, at)| (id, (title, at)))
            .collect();
    let collection: BTreeMap<String, (bool, Option<String>, bool, i64)> =
        sqlx::query_as::<_, (String, bool, Option<String>, bool, i64)>(
            "SELECT game_id,favorite,status,hidden,updated_at FROM collection_entries",
        )
        .fetch_all(pool)
        .await
        .map_err(db)?
        .into_iter()
        .map(|(g, f, s, h, at)| (g, (f, s, h, at)))
        .collect();
    let mut fields: BTreeMap<String, Vec<(String, Option<String>, i64)>> = BTreeMap::new();
    for (game, field, value, at) in sqlx::query_as::<_, (String, String, Option<String>, i64)>(
        "SELECT p.game_id,p.field_name,CASE WHEN p.field_name='title' THEN json_quote(g.title) ELSE v.value_json END,p.updated_at FROM field_provenance p JOIN games g ON g.id=p.game_id LEFT JOIN metadata_values v ON v.game_id=p.game_id AND v.field_name=p.field_name WHERE p.provenance_kind='user'",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    {
        fields.entry(game).or_default().push((field, value, at));
    }

    for (game, entry_key) in &by_game {
        let entry = document
            .games
            .get_mut(*entry_key)
            .ok_or("cloud_library_local_read_failed")?;
        entry.keys.extend(local[*game].iter().cloned());
        if let Some((title, at)) = titles.get(*game) {
            entry.name = register(entry.name.as_ref(), title.clone(), *at, device, false);
        }
        if let Some((favorite, status, hidden, at)) = collection.get(*game) {
            entry.favorite = register(entry.favorite.as_ref(), *favorite, *at, device, !favorite);
            entry.hidden = register(entry.hidden.as_ref(), *hidden, *at, device, !hidden);
            entry.status = register(
                entry.status.as_ref(),
                status.clone(),
                *at,
                device,
                status.is_none(),
            );
        }
        for (field, value, at) in fields.get(*game).into_iter().flatten() {
            let seen = entry.fields.get(field);
            if let Some(updated) = register(seen, value.clone(), *at, device, false) {
                entry.fields.insert(field.clone(), updated);
            }
        }
    }
    // Entries whose primary key changed (new keys joined) are re-keyed canonically.
    let games = std::mem::take(&mut document.games);
    for (_, entry) in games {
        let key = entry
            .keys
            .iter()
            .next()
            .cloned()
            .ok_or("cloud_library_local_read_failed")?;
        document.games.insert(key, entry);
    }

    let (theme, layout, reduce, at): (String, String, bool, i64) = sqlx::query_as(
        "SELECT theme_id,library_layout,reduce_motion,updated_at FROM presentation_settings WHERE singleton=1",
    )
    .fetch_one(pool)
    .await
    .map_err(db)?;
    // Settings never changed on this PC (updated_at 0) are defaults, not decisions.
    for (key, value) in [
        ("theme", Value::from(theme)),
        ("libraryLayout", Value::from(layout)),
        ("reduceMotion", Value::from(reduce)),
    ] {
        debug_assert!(SETTINGS.contains(&key));
        if let Some(updated) = register(document.settings.get(key), value, at, device, at == 0) {
            document.settings.insert(key.into(), updated);
        }
    }

    let primary: BTreeMap<&String, &String> = local
        .iter()
        .filter_map(|(game, keys)| keys.iter().next().map(|k| (game, k)))
        .collect();
    for (id, game, started, ended) in sqlx::query_as::<_, (String, String, i64, i64)>(
        "SELECT id,game_id,started_at,ended_at FROM play_sessions WHERE ended_at IS NOT NULL",
    )
    .fetch_all(pool)
    .await
    .map_err(db)?
    {
        if document.sessions.contains_key(&id) {
            continue;
        }
        if let Some(key) = by_game.get(&game).copied().or(primary.get(&game).copied()) {
            document.sessions.insert(
                id,
                Session {
                    game: key.clone(),
                    started_at: started,
                    ended_at: ended,
                    device: device.into(),
                },
            );
        }
    }
    document.validate().map_err(String::from)?;
    Ok(document)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::super::document::Stamp;
    use super::*;
    use crate::{infrastructure::storage::StoragePaths, persistence::Database};
    use tempfile::TempDir;

    pub(crate) async fn database() -> (TempDir, SqlitePool) {
        let temporary = TempDir::new().unwrap();
        let root = temporary.path();
        let paths = StoragePaths {
            root: root.into(),
            database: root.join("library.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
        };
        std::fs::create_dir_all(&paths.backups).unwrap();
        let database = Database::initialize(&paths).await.unwrap();
        let pool = database.pool().clone();
        (temporary, pool)
    }
    /// A Steam game, or a game with no portable identity when `appid` is None.
    pub(crate) async fn game(pool: &SqlitePool, title: &str, appid: Option<&str>) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO games VALUES(?,?,?,1,1)")
            .bind(&id)
            .bind(title)
            .bind(title.to_lowercase())
            .execute(pool)
            .await
            .unwrap();
        if let Some(appid) = appid {
            sqlx::query("INSERT INTO source_instances VALUES('steam-1','steam','Steam',1,1,1) ON CONFLICT DO NOTHING").execute(pool).await.unwrap();
            sqlx::query("INSERT INTO game_sources(id,game_id,source_instance_id,external_id,first_seen_at,last_seen_at) VALUES(?,?,'steam-1',?,1,1)")
                .bind(uuid::Uuid::new_v4().to_string()).bind(&id).bind(appid).execute(pool).await.unwrap();
        }
        id
    }

    #[tokio::test]
    async fn local_decisions_become_stamped_values_and_defaults_stay_unpublished() {
        let (_dir, pool) = database().await;
        let hades = game(&pool, "Hades", Some("1145360")).await;
        let celeste = game(&pool, "Celeste", Some("504230")).await;
        game(&pool, "My homebrew", None).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,'playing',0,100)")
            .bind(&hades)
            .execute(&pool)
            .await
            .unwrap();
        // A collection row holding only defaults publishes nothing.
        sqlx::query("INSERT INTO collection_entries VALUES(?,0,NULL,0,100)")
            .bind(&celeste)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO field_provenance VALUES(?,'title','user',NULL,NULL,200)")
            .bind(&hades)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO play_sessions VALUES('s1',?,10,20,20),('s2',?,30,NULL,30)")
            .bind(&hades)
            .bind(&hades)
            .execute(&pool)
            .await
            .unwrap();

        let document = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        let hades_entry = &document.games["store:steam:1145360"];
        assert!(hades_entry.favorite.as_ref().unwrap().value);
        assert_eq!(
            hades_entry.favorite.as_ref().unwrap().at,
            Stamp {
                time: 100,
                counter: 0,
                device: "pc-a".into()
            }
        );
        assert_eq!(
            hades_entry.status.as_ref().unwrap().value.as_deref(),
            Some("playing")
        );
        assert!(
            hades_entry.hidden.is_none(),
            "default hidden=false is not a decision"
        );
        assert_eq!(
            hades_entry.fields["title"].value.as_deref(),
            Some("\"Hades\"")
        );
        let celeste_entry = &document.games["store:steam:504230"];
        assert!(celeste_entry.favorite.is_none() && celeste_entry.status.is_none());
        // A game with no store identity gets a stable personal key.
        let personal: Vec<_> = document
            .games
            .keys()
            .filter(|k| k.starts_with("personal:"))
            .cloned()
            .collect();
        assert_eq!(personal.len(), 1);
        assert_eq!(
            document.games[&personal[0]].name.as_ref().unwrap().value,
            "My homebrew"
        );
        let again = collect(&pool, &document, "pc-a").await.unwrap();
        assert_eq!(again, document, "nothing changed, nothing restamped");
        assert!(again.games.contains_key(&personal[0]));
        // Only finished sessions sync.
        assert_eq!(document.sessions.keys().collect::<Vec<_>>(), ["s1"]);
        assert_eq!(document.sessions["s1"].game, "store:steam:1145360");
        // Settings untouched on this PC are not published.
        assert!(document.settings.is_empty());
    }

    #[tokio::test]
    async fn a_change_after_the_base_beats_the_base_value_even_with_an_older_clock() {
        let (_dir, pool) = database().await;
        let hades = game(&pool, "Hades", Some("1145360")).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,1,NULL,0,100)")
            .bind(&hades)
            .execute(&pool)
            .await
            .unwrap();
        let mut base = collect(&pool, &Document::default(), "pc-a").await.unwrap();
        // Another PC's newer favorite=false was applied here earlier.
        base.games.get_mut("store:steam:1145360").unwrap().favorite = Some(Register::new(
            false,
            Stamp {
                time: 5_000,
                counter: 0,
                device: "pc-b".into(),
            },
        ));
        // This PC now has favorite=true again with an older wall clock.
        let document = collect(&pool, &base, "pc-a").await.unwrap();
        let favorite = document.games["store:steam:1145360"]
            .favorite
            .clone()
            .unwrap();
        assert!(favorite.value);
        assert_eq!(
            (
                favorite.at.time,
                favorite.at.counter,
                favorite.at.device.as_str()
            ),
            (5_000, 1, "pc-a")
        );
        // Changed settings are published with their own edit time.
        sqlx::query("UPDATE presentation_settings SET theme_id='console-blue',updated_at=700")
            .execute(&pool)
            .await
            .unwrap();
        let document = collect(&pool, &document, "pc-a").await.unwrap();
        assert_eq!(
            document.settings["theme"].value,
            Value::from("console-blue")
        );
        assert_eq!(document.settings["libraryLayout"].at.time, 700);
    }

    #[tokio::test]
    async fn entries_from_other_pcs_are_kept_and_ambiguous_games_are_left_alone() {
        let (_dir, pool) = database().await;
        let mut base = Document::default();
        base.games.insert(
            "store:gog:1".into(),
            GameEntry {
                keys: ["store:gog:1".to_string()].into(),
                favorite: Some(Register::new(
                    true,
                    Stamp {
                        time: 1,
                        counter: 0,
                        device: "pc-b".into(),
                    },
                )),
                ..Default::default()
            },
        );
        // One entry naming two different local games is ambiguous: neither side changes it.
        base.games.insert(
            "store:steam:1".into(),
            GameEntry {
                keys: ["store:steam:1".to_string(), "store:steam:2".to_string()].into(),
                hidden: Some(Register::new(
                    true,
                    Stamp {
                        time: 1,
                        counter: 0,
                        device: "pc-b".into(),
                    },
                )),
                ..Default::default()
            },
        );
        let one = game(&pool, "One", Some("1")).await;
        let two = game(&pool, "Two", Some("2")).await;
        sqlx::query("INSERT INTO collection_entries VALUES(?,0,NULL,0,100),(?,0,NULL,0,100)")
            .bind(&one)
            .bind(&two)
            .execute(&pool)
            .await
            .unwrap();
        let document = collect(&pool, &base, "pc-a").await.unwrap();
        assert_eq!(document.games["store:gog:1"], base.games["store:gog:1"]);
        assert_eq!(document.games["store:steam:1"], base.games["store:steam:1"]);
        assert_eq!(document.games.len(), 2);
    }
}
