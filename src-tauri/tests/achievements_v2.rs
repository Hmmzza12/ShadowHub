//! Round 3A: custom achievements, manual tracking, the summary the library reads, unlock notices, and
//! the deliberate choice between the Steam key's list and Steam's own files. Synthetic games and fake
//! providers only; nothing reaches Steam.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use shadow_hub_lib::{
    application::achievement_service::AchievementService,
    domain::{
        AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult,
        AchievementSnapshot, AchievementUnlockState, Availability, GameIdentity, ProviderError,
        ProviderId,
    },
    infrastructure::{artwork::ArtworkCache, storage::StoragePaths},
    persistence::{
        achievement_tracking::{AchievementTracking, CustomInput, TickSource},
        achievements::AchievementStore,
        Database,
    },
    plugins::{AchievementProvider, AchievementProviderRegistry},
};
use tempfile::TempDir;

const KEYED: &str = "steam-achievements";
const LOCAL_STEAM: &str = "steam-local-achievements";

async fn database() -> (TempDir, Database) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("data");
    std::fs::create_dir_all(root.join("backups")).unwrap();
    let paths = StoragePaths {
        root: root.clone(),
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO games VALUES('bought','Bought Elsewhere','bought elsewhere',1,1); \
         INSERT INTO games VALUES('mine','My Own Game','my own game',1,1); \
         INSERT INTO games VALUES('steam','Steam Game','steam game',1,1); \
         INSERT INTO source_instances VALUES('steam-second','steam','Steam (second library)',1,1,1); \
         INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) \
           VALUES('steam-gs','steam','steam-second','620','owned',1,1); \
         INSERT INTO art_matches(game_id,store_app_id,rank,title,score,image_url,linked,chosen,updated_at) \
           VALUES('bought','440',0,'Team Fortress 2',1.0,NULL,1,1,1);",
    )
    .execute(db.pool())
    .await
    .unwrap();
    (temp, db)
}

/// A provider whose answer the test sets.
struct Fake {
    id: ProviderId,
    kind: AchievementProviderKind,
    answer: Mutex<Result<AchievementRefreshResult, ProviderError>>,
}

impl Fake {
    fn new(id: &str) -> Arc<Self> {
        Arc::new(Self {
            id: ProviderId::new(id),
            kind: AchievementProviderKind::Official,
            answer: Mutex::new(Ok(AchievementRefreshResult::Unsupported)),
        })
    }
    fn answer(&self, answer: Result<AchievementRefreshResult, ProviderError>) {
        *self.answer.lock().unwrap() = answer;
    }
}

#[async_trait]
impl AchievementProvider for Fake {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        self.id.as_str()
    }
    fn kind(&self) -> AchievementProviderKind {
        self.kind
    }
    // The fakes stand in for Steam's three lists, which share one set of ticks.
    fn tick_scope(&self) -> &str {
        ""
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Availability::Available)
    }
    fn supports(&self, game: &GameIdentity) -> bool {
        game.steam_app.is_some()
    }
    async fn fetch(&self, _: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        Ok(AchievementFetchResult::Unsupported)
    }
    async fn refresh(
        &self,
        _: &GameIdentity,
        _: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        self.answer.lock().unwrap().clone()
    }
}

fn definition(id: &str, percent: f64) -> AchievementDefinition {
    AchievementDefinition {
        id: id.into(),
        display_name: format!("Achievement {id}"),
        description: Some(format!("Do {id}")),
        hidden: false,
        icon_url: None,
        icon_locked_url: None,
        global_percent: Some(percent),
    }
}
fn observation(id: &str, unlocked: bool, at: Option<i64>) -> AchievementObservation {
    AchievementObservation {
        id: id.into(),
        state: if unlocked {
            AchievementUnlockState::Unlocked
        } else {
            AchievementUnlockState::Locked
        },
        unlocked_at: at,
        progress: None,
    }
}
fn schema_only(observed_at: i64) -> AchievementSnapshot {
    AchievementSnapshot {
        definitions: vec![
            definition("A", 50.0),
            definition("B", 5.0),
            definition("C", 0.5),
        ],
        observations: vec![],
        observed_at,
    }
}

async fn service(db: &Database, temp: &TempDir, providers: Vec<Arc<Fake>>) -> AchievementService {
    let registry = AchievementProviderRegistry::new(
        providers
            .into_iter()
            .map(|p| p as Arc<dyn AchievementProvider>),
    )
    .unwrap();
    AchievementService::new(
        AchievementStore::new(db.pool().clone()),
        ArtworkCache::new(&temp.path().join("data")).unwrap(),
        Arc::new(registry),
    )
    .await
    .unwrap()
}

async fn summary(db: &Database, game: &str) -> Option<(String, i64, i64)> {
    sqlx::query_as("SELECT source,total,unlocked FROM achievement_game_summary WHERE game_id=?")
        .bind(game)
        .fetch_optional(db.pool())
        .await
        .unwrap()
}

fn input(name: &str) -> CustomInput {
    CustomInput {
        name: name.into(),
        description: Some("  ".into()),
        hidden: false,
        icon_kind: "builtin".into(),
        icon_ref: Some("trophy".into()),
    }
}

#[tokio::test]
async fn custom_achievements_create_edit_delete_reorder_and_validate() {
    let (_temp, db) = database().await;
    let tracking = AchievementTracking::new(db.pool().clone());
    let a = tracking
        .create_custom("mine", &input("Beat the boss"), 10)
        .await
        .unwrap();
    let b = tracking
        .create_custom("mine", &input("Find the key"), 11)
        .await
        .unwrap();
    let c = tracking
        .create_custom("mine", &input("No damage run"), 12)
        .await
        .unwrap();
    let list = tracking.customs("mine").await.unwrap();
    assert_eq!(
        list.iter()
            .map(|x| (x.name.as_str(), x.position))
            .collect::<Vec<_>>(),
        [
            ("Beat the boss", 0),
            ("Find the key", 1),
            ("No damage run", 2)
        ]
    );
    // An empty description is stored as none.
    assert_eq!(list[0].description, None);

    let mut edited = input("Beat the final boss");
    edited.description = Some("On hard".into());
    edited.hidden = true;
    edited.icon_kind = "none".into();
    edited.icon_ref = None;
    tracking
        .update_custom("mine", &a, &edited, 20)
        .await
        .unwrap();
    let first = &tracking.customs("mine").await.unwrap()[0];
    assert_eq!(
        (
            first.name.as_str(),
            first.description.as_deref(),
            first.hidden,
            first.icon_kind.as_str()
        ),
        ("Beat the final boss", Some("On hard"), true, "none")
    );

    tracking
        .reorder_custom("mine", &[c.clone(), a.clone(), b.clone()], 30)
        .await
        .unwrap();
    let order: Vec<_> = tracking
        .customs("mine")
        .await
        .unwrap()
        .into_iter()
        .map(|x| x.id)
        .collect();
    assert_eq!(order, [c.clone(), a.clone(), b.clone()]);
    // A reorder must list every achievement once.
    assert!(tracking
        .reorder_custom("mine", &[c.clone(), a.clone()], 31)
        .await
        .is_err());
    assert!(tracking
        .reorder_custom("mine", &[c.clone(), a.clone(), a.clone()], 31)
        .await
        .is_err());

    // Deleting one removes its tick too, and leaves the rest.
    tracking
        .set_unlock("mine", TickSource::Custom, &b, true, Some(500), 600)
        .await
        .unwrap();
    tracking.delete_custom("mine", &b).await.unwrap();
    assert!(tracking
        .unlocks("mine", TickSource::Custom)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(tracking.customs("mine").await.unwrap().len(), 2);
    assert!(tracking.delete_custom("mine", &b).await.is_err());

    // Validation.
    assert!(tracking
        .create_custom("mine", &input("   "), 40)
        .await
        .is_err());
    assert!(tracking
        .create_custom("mine", &input(&"x".repeat(121)), 40)
        .await
        .is_err());
    let mut bad = input("Icon");
    bad.icon_ref = Some("not-an-icon".into());
    assert!(tracking.create_custom("mine", &bad, 40).await.is_err());
    bad.icon_kind = "file".into();
    bad.icon_ref = Some("../outside.png".into());
    assert!(tracking.create_custom("mine", &bad, 40).await.is_err());
    assert!(tracking
        .create_custom("no-such-game", &input("Ghost"), 40)
        .await
        .is_err());
}

#[tokio::test]
async fn ticks_default_to_now_take_a_date_refuse_the_future_and_untick() {
    let (_temp, db) = database().await;
    let tracking = AchievementTracking::new(db.pool().clone());
    let id = tracking
        .create_custom("mine", &input("Win"), 1)
        .await
        .unwrap();
    let now = 1_800_000_000_000;
    tracking
        .set_unlock("mine", TickSource::Custom, &id, true, None, now)
        .await
        .unwrap();
    assert_eq!(
        tracking.unlocks("mine", TickSource::Custom).await.unwrap()[&id],
        now
    );
    // The date is editable.
    tracking
        .set_unlock(
            "mine",
            TickSource::Custom,
            &id,
            true,
            Some(now - 86_400_000),
            now,
        )
        .await
        .unwrap();
    assert_eq!(
        tracking.unlocks("mine", TickSource::Custom).await.unwrap()[&id],
        now - 86_400_000
    );
    // Not in the future (a day of clock difference is allowed).
    assert!(tracking
        .set_unlock(
            "mine",
            TickSource::Custom,
            &id,
            true,
            Some(now + 2 * 86_400_000),
            now
        )
        .await
        .is_err());
    assert!(tracking
        .set_unlock(
            "mine",
            TickSource::Custom,
            "custom-missing",
            true,
            None,
            now
        )
        .await
        .is_err());
    tracking
        .set_unlock("mine", TickSource::Custom, &id, false, None, now)
        .await
        .unwrap();
    assert!(tracking
        .unlocks("mine", TickSource::Custom)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn custom_mode_counts_in_the_summary_the_library_reads() {
    let (temp, db) = database().await;
    let service = service(&db, &temp, vec![]).await;
    let none = service.details("mine").await.unwrap();
    assert_eq!((none.mode.as_str(), none.total), ("none", 0));
    assert_eq!(summary(&db, "mine").await, None);

    for name in ["One", "Two"] {
        service.create_custom("mine", input(name)).await.unwrap();
    }
    let details = service.create_custom("mine", input("Three")).await.unwrap();
    assert_eq!(
        (details.mode.as_str(), details.total, details.unlocked),
        ("custom", 3, 0)
    );
    assert!(details.can_tick);
    assert!(details
        .items
        .iter()
        .all(|item| item.evidence_kind == "custom"
            && item.global_percent.is_none()
            && item.builtin_icon.as_deref() == Some("trophy")));
    let id = details.items[1].id.clone();
    let ticked = service.tick("mine", &id, true, Some(1_000)).await.unwrap();
    assert_eq!(ticked.unlocked, 1);
    assert_eq!(ticked.items[1].unlocked_at, Some(1_000));
    assert_eq!(summary(&db, "mine").await, Some(("custom".into(), 3, 1)));
    let deleted = service.delete_custom("mine", &id).await.unwrap();
    assert_eq!((deleted.total, deleted.unlocked), (2, 0));
    assert_eq!(summary(&db, "mine").await, Some(("custom".into(), 2, 0)));
}

#[tokio::test]
async fn a_store_match_tracks_manually_then_syncs_when_owned_without_losing_manual_dates() {
    let (temp, db) = database().await;
    let keyed = Fake::new(KEYED);
    let service = service(&db, &temp, vec![keyed.clone()]).await;

    // With a key but not owned on Steam: the official list, ticked by hand.
    keyed.answer(Ok(AchievementRefreshResult::Incomplete {
        snapshot: schema_only(100),
        reason: "not on the account".into(),
    }));
    let manual = service.refresh("bought", None).await.unwrap();
    assert_eq!(manual.steam_app_id, Some(440));
    assert!(!manual.in_steam_library);
    assert_eq!(
        (manual.mode.as_str(), manual.total, manual.unlocked),
        ("manual", 3, 0)
    );
    assert!(manual.can_tick);
    assert!(manual.items.iter().all(|item| item.state == "locked"));
    // The first read records, it announces nothing.
    assert!(service.take_unlocks().is_empty());

    let a = service
        .tick("bought", "A", true, Some(1_000))
        .await
        .unwrap();
    assert_eq!(a.unlocked, 1);
    let b = service.tick("bought", "B", true, None).await.unwrap();
    let item = |details: &shadow_hub_lib::application::achievement_service::AchievementDetails,
                id: &str| details.items.iter().find(|x| x.id == id).unwrap().clone();
    assert_eq!(item(&b, "A").evidence_kind, "manual");
    assert_eq!(item(&b, "A").unlocked_at, Some(1_000));
    assert!(item(&b, "B").unlocked_at.is_some_and(|at| at > 1_000));
    assert!(service.tick("bought", "NOPE", true, None).await.is_err());
    let untick = service.tick("bought", "B", false, None).await.unwrap();
    assert_eq!(untick.unlocked, 1);
    assert_eq!(summary(&db, "bought").await, Some(("manual".into(), 3, 1)));

    // Ownership detected: Steam now answers for the account.
    let just_now = i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
        - 60_000;
    keyed.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            definitions: schema_only(200).definitions,
            observations: vec![
                observation("A", true, None),
                observation("B", false, None),
                observation("C", true, Some(just_now)),
            ],
            observed_at: 200,
        },
    )));
    let synced = service.refresh("bought", None).await.unwrap();
    assert_eq!((synced.mode.as_str(), synced.unlocked), ("synced", 2));
    assert!(synced.can_tick);
    // Steam has no time for A: the date the person ticked is kept and used.
    assert_eq!(item(&synced, "A").unlocked_at, Some(1_000));
    assert_eq!(item(&synced, "A").evidence_kind, "official");
    assert_eq!(item(&synced, "C").unlocked_at, Some(just_now));
    let kept = AchievementTracking::new(db.pool().clone())
        .unlocks("bought", TickSource::Manual)
        .await
        .unwrap();
    assert_eq!(kept.get("A"), Some(&1_000));
    // What Steam unlocked is Steam's: it cannot be unticked by hand.
    assert!(service.tick("bought", "A", false, None).await.is_err());
    assert_eq!(
        summary(&db, "bought").await,
        Some(("official".into(), 3, 2))
    );

    // A recent unlock Steam reports for the first time is announced once, with the game's name; the one
    // the person ticked themselves was announced then.
    let notices = service.take_unlocks();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].game_title, "Bought Elsewhere");
    let ids: Vec<_> = notices[0].items.iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, ["C"]);
    assert_eq!(
        notices[0]
            .items
            .iter()
            .find(|x| x.id == "C")
            .unwrap()
            .global_percent,
        Some(0.5)
    );
    service.refresh("bought", None).await.unwrap();
    assert!(service.take_unlocks().is_empty());
}

#[tokio::test]
async fn the_key_list_is_primary_and_falls_back_to_local_files_with_merged_times() {
    let (temp, db) = database().await;
    let keyed = Fake::new(KEYED);
    let local = Fake::new(LOCAL_STEAM);
    let service = service(&db, &temp, vec![keyed.clone(), local.clone()]).await;

    // A game in a second Steam library source (not the default one) is matched to its app.
    let identity = AchievementStore::new(db.pool().clone())
        .game_identity("steam")
        .await
        .unwrap();
    assert_eq!(
        identity.steam_app.map(|app| (app.app_id, app.in_library)),
        Some((620, true))
    );

    // Steam's files on this PC know an unlock the Web API doesn't have yet, and a time it lacks.
    local.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            definitions: schema_only(10).definitions,
            observations: vec![
                observation("A", true, Some(7_000)),
                observation("B", true, Some(8_000)),
                observation("C", false, None),
            ],
            observed_at: 10,
        },
    )));
    keyed.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            definitions: schema_only(20).definitions,
            observations: vec![
                observation("A", true, None),
                observation("B", false, None),
                observation("C", false, None),
            ],
            observed_at: 20,
        },
    )));
    service.refresh("steam", Some(LOCAL_STEAM)).await.unwrap();
    let primary = service.refresh("steam", None).await.unwrap();
    assert_eq!(primary.provider_id.as_deref(), Some(KEYED));
    assert_eq!(primary.mode, "provider");
    let a = primary.items.iter().find(|x| x.id == "A").unwrap();
    assert_eq!((a.state.as_str(), a.unlocked_at), ("unlocked", Some(7_000)));
    let b = primary.items.iter().find(|x| x.id == "B").unwrap();
    assert_eq!((b.state.as_str(), b.unlocked_at), ("unlocked", Some(8_000)));

    // A private profile: the key's list has no unlocks, so the local files are shown.
    keyed.answer(Ok(AchievementRefreshResult::Incomplete {
        snapshot: schema_only(30),
        reason: "private".into(),
    }));
    // (the key's earlier complete read stays cached; a failed read is what moves the choice)
    keyed.answer(Err(ProviderError::Safe {
        code: "rate_limited",
    }));
    let fallback = service.refresh("steam", None).await.unwrap();
    assert_eq!(fallback.provider_id.as_deref(), Some(LOCAL_STEAM));
    assert_eq!(fallback.unlocked, 2);

    // An explicit choice always wins.
    let chosen = service.set_preference("steam", Some(KEYED)).await.unwrap();
    assert_eq!(chosen.provider_id.as_deref(), Some(KEYED));
}

#[tokio::test]
async fn another_steam_account_never_mixes_with_the_last_one_and_old_unlocks_are_not_news() {
    let (temp, db) = database().await;
    let local = Fake::new(LOCAL_STEAM);
    let service = service(&db, &temp, vec![local.clone()]).await;
    let tracking = AchievementTracking::new(db.pool().clone());
    let files = |a: bool, b: bool| {
        Ok(AchievementRefreshResult::Complete(AchievementSnapshot {
            definitions: schema_only(10).definitions,
            observations: vec![
                observation("A", a, a.then_some(7_000)),
                observation("B", b, b.then_some(8_000)),
                observation("C", false, None),
            ],
            observed_at: 10,
        }))
    };
    let unlocked =
        |details: &shadow_hub_lib::application::achievement_service::AchievementDetails| {
            let mut ids: Vec<_> = details
                .items
                .iter()
                .filter(|item| item.state == "unlocked")
                .map(|item| item.id.clone())
                .collect();
            ids.sort();
            ids
        };

    // The first account: recorded, nothing to forget.
    assert!(!tracking
        .note_files_account(LOCAL_STEAM, 11, 1)
        .await
        .unwrap());
    local.answer(files(true, false));
    let first = service.refresh("steam", Some(LOCAL_STEAM)).await.unwrap();
    assert_eq!(unlocked(&first), ["A"]);
    tracking
        .set_unlock("bought", TickSource::Manual, "A", true, Some(5), 10)
        .await
        .unwrap();
    assert!(!tracking
        .note_files_account(LOCAL_STEAM, 11, 2)
        .await
        .unwrap());

    // Another account: what was read for the first is forgotten and read again; ticks stay.
    assert!(tracking
        .note_files_account(LOCAL_STEAM, 22, 3)
        .await
        .unwrap());
    let forgotten = service.details("steam").await.unwrap();
    assert!(unlocked(&forgotten).is_empty());
    assert_eq!(forgotten.sync.unwrap().last_attempt_at, None);
    local.answer(files(false, true));
    let second = service.refresh("steam", Some(LOCAL_STEAM)).await.unwrap();
    assert_eq!(unlocked(&second), ["B"]);
    assert_eq!(
        tracking
            .unlocks("bought", TickSource::Manual)
            .await
            .unwrap()
            .get("A"),
        Some(&5)
    );
    // Its unlocks are from long ago: recorded without a toast.
    assert!(service.take_unlocks().is_empty());
}

#[tokio::test]
async fn the_migration_counts_old_unlocks_as_announced() {
    let (_temp, db) = database().await;
    // The statement 0047 runs once, on data written before it.
    sqlx::raw_sql(
        "INSERT INTO achievement_providers VALUES('p','P','official',1); \
         INSERT INTO achievement_definitions VALUES('steam','p','OLD','Old','',0,NULL,NULL,NULL,NULL,NULL,1); \
         INSERT INTO achievement_definitions VALUES('steam','p','NEW','New','',0,NULL,NULL,NULL,NULL,NULL,1); \
         INSERT INTO achievement_observations VALUES('steam','p','OLD','official','unlocked',5,NULL,NULL,9); \
         INSERT INTO achievement_observations VALUES('steam','p','NEW','official','locked',NULL,NULL,NULL,9);",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let migration = include_str!("../migrations/0047_achievements_v2.sql");
    let seed = migration
        .split(';')
        .find(|statement| statement.contains("INSERT OR IGNORE INTO achievement_unlock_notices"))
        .unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(seed.to_owned()))
        .execute(db.pool())
        .await
        .unwrap();
    let noticed: Vec<String> = sqlx::query_scalar(
        "SELECT achievement_id FROM achievement_unlock_notices WHERE game_id='steam'",
    )
    .fetch_all(db.pool())
    .await
    .unwrap();
    assert_eq!(noticed, ["OLD"]);
    // The settings row: none means the most recent login; an invalid account is refused.
    let tracking = AchievementTracking::new(db.pool().clone());
    assert_eq!(tracking.steam_account().await.unwrap(), None);
    tracking
        .set_steam_account(Some(39_734_277), 1)
        .await
        .unwrap();
    assert_eq!(tracking.steam_account().await.unwrap(), Some(39_734_277));
    assert!(tracking.set_steam_account(Some(0), 1).await.is_err());
    tracking.set_steam_account(None, 2).await.unwrap();
    assert_eq!(tracking.steam_account().await.unwrap(), None);
}

const PUBLIC_STEAM: &str = "steam-public-list";

/// Steam keeps files on this PC for games that are not in the library too. They are not a sync: the game is
/// tracked by hand, and what the files do show unlocked stays Steam's.
#[tokio::test]
async fn a_matched_game_steams_files_know_can_still_be_ticked() {
    let (temp, db) = database().await;
    let local = Fake::new(LOCAL_STEAM);
    let service = service(&db, &temp, vec![local.clone()]).await;
    local.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            observations: vec![
                observation("A", true, Some(5_000)),
                observation("B", false, None),
                observation("C", false, None),
            ],
            ..schema_only(100)
        },
    )));
    let details = service.refresh("bought", None).await.unwrap();
    assert_eq!((details.mode.as_str(), details.unlocked), ("manual", 1));
    assert!(details.can_tick);
    assert_eq!(
        summary(&db, "bought").await,
        Some(("official".into(), 3, 1))
    );
    let ticked = service
        .tick("bought", "B", true, Some(7_000))
        .await
        .unwrap();
    assert_eq!(ticked.unlocked, 2);
    assert_eq!(summary(&db, "bought").await, Some(("manual".into(), 3, 2)));
    let dated = service
        .tick("bought", "B", true, Some(8_000))
        .await
        .unwrap();
    let b = dated.items.iter().find(|item| item.id == "B").unwrap();
    assert_eq!(
        (b.evidence_kind.as_str(), b.unlocked_at),
        ("manual", Some(8_000))
    );
    // Steam's own unlock is not the person's to change.
    assert!(service.tick("bought", "A", false, None).await.is_err());
    assert_eq!(
        service
            .tick("bought", "B", false, None)
            .await
            .unwrap()
            .unlocked,
        1
    );
}

#[tokio::test]
async fn without_a_key_a_game_steams_files_lack_gets_the_public_list_and_ticks_survive_a_key() {
    let (temp, db) = database().await;
    let local = Fake::new(LOCAL_STEAM);
    let public = Fake::new(PUBLIC_STEAM);
    let without_key = service(&db, &temp, vec![local.clone(), public.clone()]).await;
    local.answer(Ok(AchievementRefreshResult::Unavailable {
        reason: "no files".into(),
    }));
    public.answer(Ok(AchievementRefreshResult::Unavailable {
        reason: "busy".into(),
    }));
    // Neither: the reason shown is the public list's, and nothing is invented.
    assert!(without_key.refresh("bought", None).await.is_err());
    let nothing = without_key.details("bought").await.unwrap();
    assert_eq!(nothing.provider_id.as_deref(), Some(PUBLIC_STEAM));
    assert_eq!(nothing.total, 0);
    assert_eq!(nothing.sync.unwrap().error_message.as_deref(), Some("busy"));

    public.answer(Ok(AchievementRefreshResult::Complete(schema_only(100))));
    let listed = without_key.refresh("bought", None).await.unwrap();
    assert_eq!(listed.provider_id.as_deref(), Some(PUBLIC_STEAM));
    assert_eq!((listed.mode.as_str(), listed.total), ("manual", 3));
    assert!(listed.can_tick && !listed.steam_key);
    without_key
        .tick("bought", "A", true, Some(1_000))
        .await
        .unwrap();

    // Files that do have it come before the public list, and the tick is still there.
    local.answer(Ok(AchievementRefreshResult::Complete(schema_only(150))));
    let files = without_key.refresh("bought", None).await.unwrap();
    assert_eq!(files.provider_id.as_deref(), Some(LOCAL_STEAM));
    assert_eq!(files.unlocked, 1);

    // The person's own key comes before both and syncs the real unlocks.
    let keyed = Fake::new(KEYED);
    keyed.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            observations: vec![observation("B", true, Some(2_000))],
            ..schema_only(200)
        },
    )));
    let with_key = service(
        &db,
        &temp,
        vec![local.clone(), public.clone(), keyed.clone()],
    )
    .await;
    let synced = with_key.refresh("bought", None).await.unwrap();
    assert_eq!(synced.provider_id.as_deref(), Some(KEYED));
    // The tick on A stays beside Steam's B.
    assert_eq!((synced.mode.as_str(), synced.unlocked), ("synced", 2));
}

/// Owned on Steam with nothing unlocked: the person ticks by hand, then Steam reports its first unlocks.
#[tokio::test]
async fn steams_first_unlock_adds_to_the_ticks_and_never_takes_one_away() {
    let (temp, db) = database().await;
    let keyed = Fake::new(KEYED);
    let service = service(&db, &temp, vec![keyed.clone()]).await;
    let steam = |unlocked: &[(&str, i64)]| {
        Ok(AchievementRefreshResult::Complete(AchievementSnapshot {
            observations: ["A", "B", "C"]
                .iter()
                .map(|id| {
                    let at = unlocked.iter().find(|(u, _)| u == id).map(|(_, at)| *at);
                    observation(id, at.is_some(), at)
                })
                .collect(),
            ..schema_only(100)
        }))
    };
    let shown = |d: &shadow_hub_lib::application::achievement_service::AchievementDetails| {
        d.items
            .iter()
            .filter(|i| i.state == "unlocked")
            .map(|i| (i.id.clone(), i.evidence_kind.clone(), i.unlocked_at))
            .collect::<Vec<_>>()
    };
    let row = |id: &str, kind: &str, at: i64| (id.to_owned(), kind.to_owned(), Some(at));
    let stored = || async {
        AchievementTracking::new(db.pool().clone())
            .unlocks("bought", TickSource::Manual)
            .await
            .unwrap()
    };

    keyed.answer(steam(&[]));
    let before = service.refresh("bought", None).await.unwrap();
    assert_eq!(before.mode, "manual");
    service
        .tick("bought", "A", true, Some(1_000))
        .await
        .unwrap();
    service
        .tick("bought", "B", true, Some(2_000))
        .await
        .unwrap();

    // Steam's first unlock is one the person had not ticked.
    keyed.answer(steam(&[("C", 9_000)]));
    let first = service.refresh("bought", None).await.unwrap();
    assert_eq!(first.mode, "synced");
    assert_eq!(
        shown(&first),
        [
            row("A", "manual", 1_000),
            row("B", "manual", 2_000),
            row("C", "official", 9_000)
        ]
    );
    assert_eq!(summary(&db, "bought").await, Some(("manual".into(), 3, 3)));

    // Then one they had: Steam's date is shown, and the tick itself is untouched.
    keyed.answer(steam(&[("C", 9_000), ("A", 9_500)]));
    let second = service.refresh("bought", None).await.unwrap();
    assert_eq!(
        shown(&second),
        [
            row("A", "official", 9_500),
            row("B", "manual", 2_000),
            row("C", "official", 9_000)
        ]
    );
    let ticks = stored().await;
    assert_eq!((ticks.len(), ticks["A"], ticks["B"]), (2, 1_000, 2_000));

    // Steam unreachable, or the profile made private: nothing is lost either.
    for trouble in [
        Err(ProviderError::Safe {
            code: "network_unavailable",
        }),
        Ok(AchievementRefreshResult::Incomplete {
            snapshot: schema_only(300),
            reason: "private".into(),
        }),
    ] {
        keyed.answer(trouble);
        let _ = service.refresh("bought", None).await;
        let details = service.details("bought").await.unwrap();
        assert!(shown(&details).contains(&row("B", "manual", 2_000)));
        assert_eq!(stored().await.len(), 2);
    }

    // Ticks still work and can still be corrected.
    let off = service.tick("bought", "B", false, None).await.unwrap();
    assert!(!shown(&off).iter().any(|(id, ..)| id == "B"));
    let on = service
        .tick("bought", "B", true, Some(3_000))
        .await
        .unwrap();
    assert!(shown(&on).contains(&row("B", "manual", 3_000)));
}

/// The folder copy merged into the Steam copy: its ticks come along and still count.
#[tokio::test]
async fn ticks_on_a_game_that_is_now_in_the_steam_library_still_count() {
    let (temp, db) = database().await;
    let keyed = Fake::new(KEYED);
    let service = service(&db, &temp, vec![keyed.clone()]).await;
    keyed.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            observations: vec![
                observation("A", false, None),
                observation("B", false, None),
                observation("C", true, Some(9_000)),
            ],
            ..schema_only(100)
        },
    )));
    // Every list can be ticked (owner decision, Dec 2026), a library game's too; what Steam already
    // shows as unlocked stays Steam's.
    let plain = service.refresh("steam", None).await.unwrap();
    assert!(plain.in_steam_library && plain.can_tick);
    assert!(service.tick("steam", "C", true, None).await.is_err());
    AchievementTracking::new(db.pool().clone())
        .set_unlock(
            "steam",
            TickSource::Manual,
            "A",
            true,
            Some(1_000),
            10_000_000_000_000,
        )
        .await
        .unwrap();
    let merged = service.refresh("steam", None).await.unwrap();
    assert_eq!((merged.unlocked, merged.can_tick), (2, true));
}

/// The list a game gets is read for the app it is; what was asked for is kept for the test.
#[tokio::test]
async fn a_game_matched_to_a_dlc_reads_its_full_games_list() {
    let (_temp, db) = database().await;
    let store = AchievementStore::new(db.pool().clone());
    let app = |store: AchievementStore| async move {
        store.steam_app("bought").await.unwrap().unwrap().app_id
    };
    assert_eq!(app(store.clone()).await, 440);
    // Known, and not a DLC: the app itself.
    sqlx::query("INSERT INTO game_info_cache(app_id,payload_json,fetched_at) VALUES('440',?,1)")
        .bind(r#"{"description":"x","fullGame":null}"#)
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(app(store.clone()).await, 440);
    sqlx::query("UPDATE game_info_cache SET payload_json=?")
        .bind(r#"{"description":"x","fullGame":"570"}"#)
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(app(store.clone()).await, 570);
    assert_eq!(store.matched_app("bought").await.unwrap(), Some(440));
}

#[tokio::test]
async fn a_list_that_cannot_be_stored_is_a_failed_read_and_never_stays_running() {
    let (temp, db) = database().await;
    let fake = Fake::new("steam-public-list");
    let mut odd = definition("A", 5.0);
    odd.icon_url = Some("https://elsewhere.example/a.jpg".into());
    fake.answer(Ok(AchievementRefreshResult::Complete(
        AchievementSnapshot {
            definitions: vec![odd],
            observations: vec![],
            observed_at: 10,
        },
    )));
    let service = service(&db, &temp, vec![fake.clone()]).await;
    assert!(service.refresh("bought", None).await.is_err());
    let state: (String, Option<String>) = sqlx::query_as(
        "SELECT state,error_message FROM achievement_sync_state WHERE game_id='bought' AND provider_id='steam-public-list'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(state.0, "failed");
    assert!(state.1.unwrap().contains("could not be saved"));
}
