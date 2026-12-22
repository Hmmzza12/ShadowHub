#![cfg(windows)]
//! Beta clean-up: save folders suggested after a scan (migration 0054) and the game logo setting (0055).
//! Synthetic Steam folders and games only.
use shadow_hub_lib::{
    infrastructure::storage::StoragePaths,
    persistence::Database,
    saves::{
        service::SaveEngine,
        suggestions::{Pick, Suggestion},
    },
    sources::steam::save_locations::SteamSaveDiscovery,
};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

const GAMES: &str = "\
    INSERT INTO source_instances VALUES('steam','steam','Steam',1,1,1),('other','fixture','Fixture',1,1,1);\
    INSERT INTO games VALUES('beta','Beta Quest','beta quest',1,1),('alpha','Alpha Run','alpha run',1,1),\
      ('empty','Empty Folder','empty folder',1,1),('hidden','Hidden Game','hidden game',1,1),\
      ('removed','Removed Game','removed game',1,1),('elsewhere','Not From Steam','not from steam',1,1);\
    INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES\
      ('s1','beta','steam','20','owned',1,1),('s2','alpha','steam','10','owned',1,1),\
      ('s3','empty','steam','30','owned',1,1),('s4','hidden','steam','40','owned',1,1),\
      ('s5','removed','steam','50','owned',1,1),('s6','elsewhere','other','60','owned',1,1);\
    INSERT INTO collection_entries(game_id,hidden,updated_at) VALUES('hidden',1,1);\
    INSERT INTO removed_games(game_id,removed_at) VALUES('removed',1);";

struct Fixture {
    _folder: tempfile::TempDir,
    db: Database,
    data: PathBuf,
    steam: PathBuf,
}
impl Fixture {
    async fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join("data");
        let steam = folder.path().join("Steam Ω");
        std::fs::create_dir_all(data.join("backups")).unwrap();
        let db = Database::initialize(&StoragePaths {
            root: data.clone(),
            database: data.join("shadow-hub.db"),
            logs: data.join("logs"),
            backups: data.join("backups"),
            temp: data.join("temp"),
            webview: data.join("webview"),
        })
        .await
        .unwrap();
        sqlx::raw_sql(GAMES).execute(db.pool()).await.unwrap();
        for save in [
            "111/10/remote/slots/one.sav",
            "111/20/remote/save.dat",
            "222/20/remote/save.dat",
            "111/40/remote/save.dat",
            "111/50/remote/save.dat",
            "111/60/remote/save.dat",
            // Not in the library, no "remote" folder, and not an account.
            "111/99/remote/save.dat",
            "111/7/local/save.dat",
            "anonymous/10/remote/save.dat",
        ] {
            write(&steam.join("userdata").join(save));
        }
        std::fs::create_dir_all(steam.join("userdata/111/30/remote/nothing here")).unwrap();
        Self {
            _folder: folder,
            db,
            data,
            steam,
        }
    }
    /// A save engine as the app makes one at each start.
    /// Steam's folder is spelled as Steam writes it in the registry: "c:/games/steam".
    fn engine(&self) -> SaveEngine {
        SaveEngine::new(self.db.pool().clone(), &self.data).with_discoveries(vec![Arc::new(
            SteamSaveDiscovery(Some(self.steam.to_str().unwrap().replace('\\', "/").into())),
        )])
    }
    async fn count(&self, table: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
            .fetch_one(self.db.pool())
            .await
            .unwrap()
    }
}
fn write(path: &Path) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, b"synthetic").unwrap();
}
fn names(suggestions: &[Suggestion]) -> Vec<(&str, &str, bool)> {
    suggestions
        .iter()
        .map(|s| (s.game_title.as_str(), s.profile.as_str(), s.later))
        .collect()
}
fn pick(suggestion: &Suggestion) -> Pick {
    Pick {
        game_id: suggestion.game_id.clone(),
        path: suggestion.path.clone(),
    }
}

#[tokio::test]
async fn suggests_only_library_games_with_files_in_steams_save_folder_and_changes_nothing() {
    let fixture = Fixture::new().await;
    let engine = fixture.engine();
    let found = engine.suggestions().await.unwrap();
    // Left out: an empty folder, a hidden game, a removed one, another store's, and one not in the library.
    assert_eq!(
        names(&found),
        [
            ("Alpha Run", "Steam account 111", false),
            ("Beta Quest", "Steam account 111", false),
            ("Beta Quest", "Steam account 222", false),
        ]
    );
    assert!(found.iter().all(|s| s.path.ends_with("remote")));
    assert!(found.iter().all(|s| s.changed_at.is_some()));
    // One game's own "look in Steam's save folder" finds the same two.
    let own = engine.discover("beta", None).await.unwrap();
    assert_eq!(own.len(), 2);
    assert!(own.iter().all(|c| c.available), "{own:?}");
    // Looking makes no profile and no copy.
    engine.post_session("beta").await.unwrap();
    for table in [
        "save_profiles",
        "save_roots",
        "save_snapshots",
        "save_suggestions_later",
    ] {
        assert_eq!(fixture.count(table).await, 0, "{table}");
    }
    assert!(!fixture.data.join("saves").join("snapshots").exists());
}

#[tokio::test]
async fn one_or_all_can_be_approved_only_with_a_yes_and_nothing_is_backed_up_before_playing() {
    let fixture = Fixture::new().await;
    let engine = fixture.engine();
    let found = engine.suggestions().await.unwrap();
    let all: Vec<Pick> = found.iter().map(pick).collect();
    assert_eq!(
        engine
            .approve_suggestions(all.clone(), false)
            .await
            .unwrap_err(),
        "save_scope_confirmation_required"
    );
    assert_eq!(fixture.count("save_profiles").await, 0);

    // One: only that folder, and the game's other account is still suggested.
    let one = engine
        .approve_suggestions(vec![pick(&found[1])], true)
        .await
        .unwrap();
    assert_eq!((one.approved, one.failed.len()), (1, 0));
    assert_eq!(
        names(&engine.suggestions().await.unwrap()),
        [
            ("Alpha Run", "Steam account 111", false),
            ("Beta Quest", "Steam account 222", false),
        ]
    );
    assert_eq!(fixture.count("save_snapshots").await, 0);

    // All at once, with one that is already approved and a folder nobody suggested: those two are refused,
    // the others go on.
    let mut picks = all;
    picks.push(Pick {
        game_id: "alpha".into(),
        path: fixture.steam.join("userdata").join("111"),
    });
    let rest = engine.approve_suggestions(picks, true).await.unwrap();
    assert_eq!(rest.approved, 2);
    assert_eq!(
        rest.failed
            .iter()
            .map(|failed| (failed.game_id.as_str(), failed.code.as_str()))
            .collect::<Vec<_>>(),
        [
            ("beta", "save_path_missing"),
            ("alpha", "save_path_missing")
        ]
    );
    assert!(engine.suggestions().await.unwrap().is_empty());
    assert_eq!(fixture.count("save_profiles").await, 3);
    assert_eq!(fixture.count("save_snapshots").await, 0);

    // After playing, the approved folders are backed up like any other.
    engine.post_session("beta").await.unwrap();
    assert_eq!(fixture.count("save_snapshots").await, 2);
}

#[tokio::test]
async fn not_now_is_remembered_after_a_restart_and_a_new_game_is_still_suggested() {
    let fixture = Fixture::new().await;
    let engine = fixture.engine();
    let found = engine.suggestions().await.unwrap();
    engine
        .put_off_suggestions(found.iter().map(pick).collect())
        .await
        .unwrap();
    // Saying it twice is fine, and a folder that was never suggested is not remembered.
    engine
        .put_off_suggestions(vec![
            pick(&found[0]),
            Pick {
                game_id: "alpha".into(),
                path: fixture.steam.clone(),
            },
        ])
        .await
        .unwrap();
    assert_eq!(fixture.count("save_suggestions_later").await, 3);
    drop(engine);

    sqlx::raw_sql(
        "INSERT INTO games VALUES('new','New Game','new game',1,1);\
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
         VALUES('s7','new','steam','70','owned',1,1)",
    )
    .execute(fixture.db.pool())
    .await
    .unwrap();
    write(&fixture.steam.join("userdata/111/70/remote/save.dat"));
    let engine = fixture.engine();
    let found = engine.suggestions().await.unwrap();
    assert_eq!(
        names(&found),
        [
            ("Alpha Run", "Steam account 111", true),
            ("Beta Quest", "Steam account 111", true),
            ("Beta Quest", "Steam account 222", true),
            ("New Game", "Steam account 111", false),
        ]
    );
    assert_eq!(fixture.count("save_profiles").await, 0);
    // One that was put off can still be approved.
    let approved = engine
        .approve_suggestions(vec![pick(&found[0])], true)
        .await
        .unwrap();
    assert_eq!((approved.approved, approved.failed.len()), (1, 0));
}

#[tokio::test]
async fn a_pc_without_steams_folder_gets_no_suggestions_and_no_error() {
    let fixture = Fixture::new().await;
    std::fs::remove_dir_all(&fixture.steam).unwrap();
    assert!(fixture.engine().suggestions().await.unwrap().is_empty());
}

#[tokio::test]
async fn migrations_0054_and_0055_only_add_and_keep_every_choice() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .in_memory(true)
                .foreign_keys(true),
        )
        .await
        .unwrap();
    // The schema_version view reads sqlx's own ledger, which the migrator would normally create.
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, description TEXT NOT NULL, \
         installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, success BOOLEAN NOT NULL, \
         checksum BLOB NOT NULL, execution_time BIGINT NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let mut files: Vec<PathBuf> =
        std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|kind| kind == "sql"))
            .collect();
    files.sort();
    let mut chosen = false;
    for file in files {
        let name = file.file_name().unwrap().to_str().unwrap();
        if name > "0056" {
            break;
        }
        if name.starts_with("0054") {
            sqlx::raw_sql(
                "UPDATE ui_preferences SET performance_mode=1,sound_volume=25,library_tiles='detailed'",
            )
            .execute(&pool)
            .await
            .unwrap();
            chosen = true;
        }
        let sql = std::fs::read_to_string(&file).unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&pool)
            .await
            .unwrap();
    }
    assert!(chosen);
    let kept: (i64, i64, String, i64) = sqlx::query_as(
        "SELECT performance_mode,sound_volume,library_tiles,game_logos FROM ui_preferences",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(kept, (1, 25, "detailed".into(), 1));
    for bad in [
        "UPDATE ui_preferences SET game_logos=2",
        "INSERT INTO save_suggestions_later VALUES('  ',1)",
        "INSERT INTO save_suggestions_later VALUES('c:\\saves',-1)",
    ] {
        assert!(sqlx::raw_sql(bad).execute(&pool).await.is_err(), "{bad}");
    }
}
