use shadow_hub_lib::{
    application::LibraryService,
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibraryPage, LibraryPageRequest, LibrarySort, SaveStatus},
};
use tempfile::TempDir;

struct Fixture {
    _temporary: TempDir,
    database: Database,
    library: LibraryService,
}

const HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

impl Fixture {
    async fn new() -> Self {
        let temporary = TempDir::new().unwrap();
        let root = temporary.path().to_path_buf();
        let paths = StoragePaths {
            database: root.join("shadow-hub.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
            root,
        };
        std::fs::create_dir_all(&paths.backups).unwrap();
        let database = Database::initialize(&paths).await.unwrap();
        let fixture = Self {
            library: LibraryService::new(&database),
            database,
            _temporary: temporary,
        };
        fixture.seed().await;
        fixture
    }

    /// Four games. Ashen Gate is installed, played twice (last at 5 000) and in Cloud conflict;
    /// Iron Orchard is installed, added last, played longest (at 3 000) and synced;
    /// Moss Kingdom has a backup on this PC; Neon Harbor has nothing.
    async fn seed(&self) {
        let statements = [
            "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)".to_owned(),
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-ashen','Ashen Gate','ashen gate',10,10)".into(),
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-iron','Iron Orchard','iron orchard',40,40)".into(),
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-moss','Moss Kingdom','moss kingdom',20,20)".into(),
            "INSERT INTO games (id,title,title_sort,created_at,updated_at) VALUES('g-neon','Neon Harbor','neon harbor',30,30)".into(),
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-ashen','g-ashen','steam-main','1','owned',1,1)".into(),
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-iron','g-iron','steam-main','2','owned',1,1)".into(),
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-moss','g-moss','steam-main','3','owned',1,1)".into(),
            "INSERT INTO game_sources (id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES('s-neon','g-neon','steam-main','4','owned',1,1)".into(),
            "INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i-ashen','s-ashen','pc','installed',NULL,1,1)".into(),
            "INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i-iron','s-iron','pc','installed',NULL,1,1)".into(),
            "INSERT INTO installations (id,game_source_id,location_key,state,install_path,discovered_at,updated_at) VALUES('i-moss','s-moss','pc','not_installed',NULL,1,1)".into(),
            "INSERT INTO play_sessions (id,game_id,started_at,ended_at,created_at) VALUES('p1','g-ashen',1000,1100,1000)".into(),
            "INSERT INTO play_sessions (id,game_id,started_at,ended_at,created_at) VALUES('p2','g-ashen',5000,5100,5000)".into(),
            "INSERT INTO play_sessions (id,game_id,started_at,ended_at,created_at) VALUES('p3','g-iron',3000,9000,3000)".into(),
            "INSERT INTO save_profiles (id,game_id,game_source_id,name,active,auto_backup,created_at) VALUES('sp-ashen','g-ashen',NULL,'Main',1,1,1)".into(),
            "INSERT INTO save_profiles (id,game_id,game_source_id,name,active,auto_backup,created_at) VALUES('sp-iron','g-iron',NULL,'Main',1,1,1)".into(),
            "INSERT INTO save_profiles (id,game_id,game_source_id,name,active,auto_backup,created_at) VALUES('sp-moss','g-moss',NULL,'Main',1,1,1)".into(),
            format!("INSERT INTO save_snapshots (id,profile_id,created_at,reason,parent_id,content_hash,manifest_json,total_bytes,changed_files,pinned,state) VALUES('ss-moss','sp-moss',1,'manual',NULL,'{HASH}','{{}}',1,1,0,'available')"),
            format!("INSERT INTO save_snapshots (id,profile_id,created_at,reason,parent_id,content_hash,manifest_json,total_bytes,changed_files,pinned,state) VALUES('ss-ashen','sp-ashen',1,'manual',NULL,'{HASH}','{{}}',1,1,0,'available')"),
            "INSERT INTO cloud_bindings (profile_id,remote_profile_id,root_map_json,enabled,state) VALUES('sp-ashen','r-ashen','{}',1,'conflict')".into(),
            "INSERT INTO cloud_bindings (profile_id,remote_profile_id,root_map_json,enabled,state) VALUES('sp-iron','r-iron','{}',1,'synced')".into(),
        ];
        for statement in statements {
            // Test-only statements built from constants above.
            sqlx::query(sqlx::AssertSqlSafe(statement))
                .execute(self.database.pool())
                .await
                .unwrap();
        }
    }

    async fn page(&self, filter: &str, sort: LibrarySort, installed_only: bool) -> LibraryPage {
        self.library
            .library_page(
                LibraryPageRequest::new(0, 100)
                    .unwrap()
                    .filtered(filter, "")
                    .unwrap()
                    .arranged(sort, installed_only),
            )
            .await
            .unwrap()
    }
}

fn titles(page: &LibraryPage) -> Vec<&str> {
    page.items.iter().map(|item| item.title.as_str()).collect()
}

#[tokio::test]
async fn every_sort_orders_the_whole_list() {
    let fixture = Fixture::new().await;
    let name = fixture.page("all", LibrarySort::Name, false).await;
    assert_eq!(
        titles(&name),
        ["Ashen Gate", "Iron Orchard", "Moss Kingdom", "Neon Harbor"]
    );
    // Never-played games follow the played ones, by name.
    let recent = fixture.page("all", LibrarySort::Recent, false).await;
    assert_eq!(
        titles(&recent),
        ["Ashen Gate", "Iron Orchard", "Moss Kingdom", "Neon Harbor"]
    );
    let added = fixture.page("all", LibrarySort::Added, false).await;
    assert_eq!(
        titles(&added),
        ["Iron Orchard", "Neon Harbor", "Moss Kingdom", "Ashen Gate"]
    );
    let playtime = fixture.page("all", LibrarySort::Playtime, false).await;
    assert_eq!(
        titles(&playtime),
        ["Iron Orchard", "Ashen Gate", "Moss Kingdom", "Neon Harbor"]
    );
    assert_eq!(playtime.items[0].played_ms, 6000);
    assert_eq!(playtime.items[1].played_ms, 200);
    assert_eq!(playtime.items[1].last_played_at, Some(5000));
    assert_eq!(playtime.items[3].last_played_at, None);
}

#[tokio::test]
async fn the_installed_toggle_narrows_the_list_and_keeps_both_counts() {
    let fixture = Fixture::new().await;
    let everything = fixture.page("all", LibrarySort::Name, false).await;
    assert_eq!(
        (
            everything.total,
            everything.unfiltered_total,
            everything.installed_total
        ),
        (4, 4, 2)
    );
    let installed = fixture.page("all", LibrarySort::Name, true).await;
    assert_eq!(titles(&installed), ["Ashen Gate", "Iron Orchard"]);
    assert_eq!(
        (
            installed.total,
            installed.unfiltered_total,
            installed.installed_total
        ),
        (2, 4, 2)
    );
    // The toggle combines with any list.
    let recent = fixture.page("recent", LibrarySort::Recent, true).await;
    assert_eq!(titles(&recent), ["Ashen Gate", "Iron Orchard"]);
}

#[tokio::test]
async fn one_game_can_be_read_by_id_for_its_details_page() {
    let fixture = Fixture::new().await;
    let page = fixture.page("game:g-iron", LibrarySort::Name, false).await;
    assert_eq!(titles(&page), ["Iron Orchard"]);
    assert_eq!(page.items[0].played_ms, 6000);
    let none = fixture.page("game:missing", LibrarySort::Name, false).await;
    assert!(none.items.is_empty());
}

#[tokio::test]
async fn not_installed_is_its_own_list() {
    let fixture = Fixture::new().await;
    let page = fixture
        .page("not_installed", LibrarySort::Name, false)
        .await;
    assert_eq!(titles(&page), ["Moss Kingdom", "Neon Harbor"]);
}

#[tokio::test]
async fn each_game_reports_one_save_status() {
    let fixture = Fixture::new().await;
    let page = fixture.page("all", LibrarySort::Name, false).await;
    let statuses: Vec<_> = page.items.iter().map(|item| item.save_status).collect();
    assert_eq!(
        statuses,
        [
            SaveStatus::Conflict,
            SaveStatus::Cloud,
            SaveStatus::BackedUp,
            SaveStatus::Local
        ]
    );
}

#[tokio::test]
async fn the_saves_list_holds_the_games_with_a_save_location() {
    // Settings › Saves & backups: games with a save profile, each with its one save status.
    let fixture = Fixture::new().await;
    let page = fixture.page("saves", LibrarySort::Name, false).await;
    assert_eq!(
        titles(&page),
        ["Ashen Gate", "Iron Orchard", "Moss Kingdom"]
    );
    let statuses: Vec<_> = page.items.iter().map(|item| item.save_status).collect();
    assert_eq!(
        statuses,
        [
            SaveStatus::Conflict,
            SaveStatus::Cloud,
            SaveStatus::BackedUp
        ]
    );
}
