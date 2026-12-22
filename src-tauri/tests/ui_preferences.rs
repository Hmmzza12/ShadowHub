use shadow_hub_lib::{
    application::{ui_preferences::UiPreferences, LibrarySnapshotService},
    infrastructure::storage::StoragePaths,
    persistence::{Database, LibrarySnapshot, SnapshotStore},
};
use tempfile::TempDir;

fn paths_in(root: std::path::PathBuf) -> StoragePaths {
    StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    }
}

async fn database() -> (TempDir, Database) {
    let temporary = TempDir::new().unwrap();
    let paths = paths_in(temporary.path().to_path_buf());
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    (temporary, database)
}

#[tokio::test]
async fn a_new_library_starts_with_the_boards_defaults() {
    let (_temporary, database) = database().await;
    let preferences = UiPreferences::load(database.pool()).await.unwrap();
    assert_eq!(preferences, UiPreferences::default());
    // Batch E: open details first on, desktop stays open and TV minimizes (D39), sound in TV only.
    assert!(preferences.open_details_first);
    assert!(!preferences.performance_mode);
    // Reduce motion is Off, full motion, until the person chooses otherwise (D70).
    assert!(preferences.motion_ignore_system);
    assert_eq!(preferences.hint_style, "auto");
    // The rail is the default; pinning the full sidebar open is the person's choice (D53).
    assert!(!preferences.sidebar_pinned);
    // Studio's player bar is on until the person turns it off (D56).
    assert!(preferences.player_bar);
    // Glass: the current game's art behind calm panels, until the person chooses otherwise.
    assert_eq!(
        (
            preferences.glass_background.as_str(),
            preferences.glass_strength.as_str()
        ),
        ("art", "calm")
    );
    // The short start-up logo is on and tiles are clean until the person chooses otherwise (D66, D68).
    assert!(preferences.startup_animation);
    assert_eq!(preferences.library_tiles, "clean");
    // A game's own logo stands in for its name until the person turns it off.
    assert!(preferences.game_logos);
    // Everyone who already uses Aurora gets Graphite (D61).
    assert_eq!(preferences.aurora_palette, "graphite");
    assert_eq!(
        (
            preferences.launch_window_desktop.as_str(),
            preferences.launch_window_tv.as_str()
        ),
        ("stay", "minimize")
    );
    assert_eq!(
        (preferences.sound_volume, preferences.sound_where.as_str()),
        (60, "tv")
    );
}

#[tokio::test]
async fn preferences_are_saved_and_read_back_and_bad_values_are_refused() {
    let (_temporary, database) = database().await;
    let changed = UiPreferences {
        motion_ignore_system: true,
        performance_mode: true,
        open_details_first: false,
        hint_style: "playstation".into(),
        hold_power_menu: false,
        launch_window_desktop: "minimize".into(),
        launch_window_tv: "stay".into(),
        sound_enabled: false,
        sound_volume: 25,
        sound_where: "everywhere".into(),
        sidebar_pinned: true,
        player_bar: false,
        aurora_palette: "silver".into(),
        glass_background: "desktop".into(),
        glass_strength: "strong".into(),
        startup_animation: false,
        library_tiles: "detailed".into(),
        game_logos: false,
    };
    changed.save(database.pool()).await.unwrap();
    assert_eq!(UiPreferences::load(database.pool()).await.unwrap(), changed);

    for bad in [
        UiPreferences {
            hint_style: "switch".into(),
            ..UiPreferences::default()
        },
        UiPreferences {
            launch_window_tv: "close".into(),
            ..UiPreferences::default()
        },
        UiPreferences {
            sound_volume: 101,
            ..UiPreferences::default()
        },
        UiPreferences {
            aurora_palette: "purple".into(),
            ..UiPreferences::default()
        },
        UiPreferences {
            glass_background: "wallpaper".into(),
            ..UiPreferences::default()
        },
        UiPreferences {
            glass_strength: "extreme".into(),
            ..UiPreferences::default()
        },
        UiPreferences {
            library_tiles: "dense".into(),
            ..UiPreferences::default()
        },
        UiPreferences {
            sound_where: "desktop".into(),
            ..UiPreferences::default()
        },
    ] {
        assert!(bad.save(database.pool()).await.is_err());
    }
    // Nothing of a refused save was written.
    assert_eq!(UiPreferences::load(database.pool()).await.unwrap(), changed);
    // Unknown fields from the page are refused too.
    assert!(serde_json::from_str::<UiPreferences>(
        r#"{"motionIgnoreSystem":false,"performanceMode":false,"openDetailsFirst":true,"hintStyle":"auto","holdPowerMenu":true,"launchWindowDesktop":"stay","launchWindowTv":"minimize","soundEnabled":true,"soundVolume":60,"soundWhere":"tv","extra":1}"#
    )
    .is_err());
}

#[tokio::test]
async fn preferences_travel_in_a_library_snapshot_and_old_snapshots_restore_defaults() {
    let (_source_dir, source) = database().await;
    let changed = UiPreferences {
        performance_mode: true,
        hint_style: "keyboard".into(),
        ..UiPreferences::default()
    };
    changed.save(source.pool()).await.unwrap();
    let json = LibrarySnapshotService::new(&source)
        .export_json()
        .await
        .unwrap();
    let snapshot: LibrarySnapshot = serde_json::from_str(&json).unwrap();
    assert_eq!(snapshot.ui, changed);

    let (_target_dir, target) = database().await;
    SnapshotStore::new(&target)
        .replace_with(&snapshot)
        .await
        .unwrap();
    assert_eq!(UiPreferences::load(target.pool()).await.unwrap(), changed);

    // A snapshot from before 5.7 has no "ui": restoring it gives the defaults.
    let mut older: serde_json::Value = serde_json::from_str(&json).unwrap();
    older.as_object_mut().unwrap().remove("ui");
    let older: LibrarySnapshot = serde_json::from_value(older).unwrap();
    SnapshotStore::new(&target)
        .replace_with(&older)
        .await
        .unwrap();
    assert_eq!(
        UiPreferences::load(target.pool()).await.unwrap(),
        UiPreferences::default()
    );
}

#[tokio::test]
async fn a_new_data_root_shows_the_welcome_until_it_is_done() {
    use shadow_hub_lib::application::ui_preferences::{onboarding, set_onboarding};
    let (_temporary, database) = database().await;
    assert_eq!(onboarding(database.pool()).await.unwrap(), "pending");
    set_onboarding(database.pool(), "done").await.unwrap();
    assert_eq!(onboarding(database.pool()).await.unwrap(), "done");
    assert!(set_onboarding(database.pool(), "skipped").await.is_err());
    assert_eq!(onboarding(database.pool()).await.unwrap(), "done");
    // "Show the welcome again" in Settings.
    set_onboarding(database.pool(), "pending").await.unwrap();
    assert_eq!(onboarding(database.pool()).await.unwrap(), "pending");
}

#[test]
fn a_snapshot_from_before_the_palettes_restores_as_graphite() {
    let older = r#"{"motionIgnoreSystem":false,"performanceMode":false,"openDetailsFirst":true,
        "hintStyle":"auto","holdPowerMenu":true,"launchWindowDesktop":"stay","launchWindowTv":"minimize",
        "soundEnabled":true,"soundVolume":60,"soundWhere":"tv"}"#;
    let restored: UiPreferences = serde_json::from_str(older).unwrap();
    assert_eq!(restored.aurora_palette, "graphite");
    assert!(restored.game_logos);
    restored.validate().unwrap();
}

/// D70: the migration that makes full motion the default moves only an untouched old default.
#[tokio::test]
async fn the_move_to_full_motion_takes_the_old_default_and_keeps_what_was_chosen() {
    let (_temporary, database) = database().await;
    let pool = database.pool();
    let migration = include_str!("../migrations/0038_motion_on_by_default.sql");
    // (motion_ignore_system, reduce_motion) before, and motion_ignore_system after.
    // Follow Windows (the old default) moves to Off; On (reduce_motion) and Off stay as chosen.
    for (ignore, reduce, expected) in [(0, 0, 1), (0, 1, 0), (1, 0, 1), (1, 1, 1)] {
        sqlx::query("UPDATE ui_preferences SET motion_ignore_system=? WHERE singleton=1")
            .bind(ignore)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE presentation_settings SET reduce_motion=? WHERE singleton=1")
            .bind(reduce)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query(migration).execute(pool).await.unwrap();
        let after: i64 =
            sqlx::query_scalar("SELECT motion_ignore_system FROM ui_preferences WHERE singleton=1")
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(after, expected, "before: ignore {ignore}, reduce {reduce}");
    }
}

/// D70: "Follow Windows" chosen by hand after the update is not moved again at the next start.
#[tokio::test]
async fn follow_windows_chosen_by_hand_stays_across_restarts() {
    let (temporary, database) = database().await;
    let preferences = UiPreferences::load(database.pool()).await.unwrap();
    assert!(
        preferences.motion_ignore_system,
        "a new library starts on Off"
    );
    UiPreferences {
        motion_ignore_system: false,
        ..preferences
    }
    .save(database.pool())
    .await
    .unwrap();
    drop(database);
    // The next start: the migrations are already recorded, so none of them runs again.
    let again = Database::initialize(&paths_in(temporary.path().to_path_buf()))
        .await
        .unwrap();
    let kept = UiPreferences::load(again.pool()).await.unwrap();
    assert!(!kept.motion_ignore_system);
}
