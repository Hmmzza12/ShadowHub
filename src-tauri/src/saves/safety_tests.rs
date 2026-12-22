//! What a person relies on: a backup comes back as it was, a link is never followed, and a restore that fails
//! or is stopped leaves the save as it was, with the safety copy already made.
use super::{
    fs,
    model::*,
    restore,
    service::{RootInput, SaveEngine},
};
use crate::{infrastructure::storage::StoragePaths, persistence::Database};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

async fn engine_at(data: &Path, opened_as: &Path) -> SaveEngine {
    std::fs::create_dir_all(data.join("backups")).unwrap();
    let db = Database::initialize(&StoragePaths {
        root: data.into(),
        database: data.join("shadow-hub.db"),
        logs: data.join("logs"),
        backups: data.join("backups"),
        temp: data.join("temp"),
        webview: data.join("webview"),
    })
    .await
    .unwrap();
    sqlx::raw_sql("INSERT INTO games VALUES('game','Synthetic Save Game','synthetic',1,1)")
        .execute(db.pool())
        .await
        .unwrap();
    SaveEngine::new(db.pool().clone(), opened_as)
}
pub(super) async fn engine(data: &Path) -> SaveEngine {
    engine_at(data, data).await
}
pub(super) async fn approve(engine: &SaveEngine, path: &Path) -> Result<String> {
    engine
        .create_profile(
            "game".into(),
            None,
            "Saves".into(),
            vec![RootInput {
                path: path.into(),
                filters: Filters::default(),
            }],
            true,
        )
        .await
}
pub(super) async fn kept(engine: &SaveEngine, copy: &str, hash: &str) -> Vec<u8> {
    use std::io::{Read, Seek};
    let mut file = engine.verified_content(copy, hash).await.unwrap();
    let mut bytes = vec![];
    file.rewind().unwrap();
    file.read_to_end(&mut bytes).unwrap();
    bytes
}
fn junction(link: &Path, target: &Path) {
    assert!(std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .unwrap()
        .status
        .success());
}
/// Every file below a folder with its bytes: also shows anything a restore left behind.
fn contents(folder: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut found = BTreeMap::new();
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            for (name, bytes) in contents(&path) {
                found.insert(
                    format!("{}/{name}", path.file_name().unwrap().to_str().unwrap()),
                    bytes,
                );
            }
        } else {
            found.insert(
                path.file_name().unwrap().to_str().unwrap().into(),
                std::fs::read(path).unwrap(),
            );
        }
    }
    found
}
fn saves(folder: &Path) -> PathBuf {
    std::fs::create_dir_all(folder.join("slots")).unwrap();
    std::fs::write(folder.join("a.sav"), b"first a").unwrap();
    std::fs::write(folder.join("slots").join("b.sav"), b"first b").unwrap();
    folder.into()
}
/// The save as the person has it now: one file changed, one the same, one new.
fn play_on(folder: &Path) {
    std::fs::write(folder.join("a.sav"), b"second a").unwrap();
    std::fs::write(folder.join("slots").join("b.sav"), b"second b").unwrap();
    std::fs::write(folder.join("new.sav"), b"new").unwrap();
}

#[tokio::test]
async fn backs_up_and_restores_with_short_and_long_paths_and_through_a_moved_data_folder() {
    let temp = tempfile::tempdir().unwrap();
    // The data folder was moved and linked back: the engine is given where it really is.
    let moved = temp.path().join("library");
    std::fs::create_dir(&moved).unwrap();
    let link = temp.path().join("linked");
    junction(&link, &moved);
    let real = std::fs::canonicalize(&link).unwrap();
    for (name, long, linked) in [
        ("short", false, false),
        ("long", true, false),
        ("moved", false, true),
    ] {
        let folder = saves(&temp.path().join(name).join("Saves Ω"));
        let first = contents(&folder);
        let given = if long {
            PathBuf::from(format!(r"\\?\{}", folder.display()))
        } else {
            folder.clone()
        };
        let engine = if linked {
            engine_at(&moved, &real).await
        } else {
            engine(&temp.path().join(name).join("data")).await
        };
        let profile = approve(&engine, &given).await.unwrap();
        let copy = engine
            .backup(profile, "manual")
            .await
            .unwrap()
            .snapshot_id
            .unwrap();
        play_on(&folder);
        engine.restore(copy, true).await.unwrap();
        assert_eq!(contents(&folder), first, "{name}");
    }
}

#[tokio::test]
async fn a_link_is_refused_and_a_missing_folder_says_it_is_missing() {
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(&temp.path().join("data")).await;
    let real = saves(&temp.path().join("real"));
    let link = temp.path().join("link");
    junction(&link, &real);
    assert_eq!(approve(&engine, &link).await.unwrap_err(), "save_path_link");
    assert_eq!(
        approve(&engine, &link.join("slots")).await.unwrap_err(),
        "save_path_link"
    );

    // A link put inside an approved folder later is not followed either, and nothing is kept of the attempt.
    let folder = saves(&temp.path().join("approved"));
    let profile = approve(&engine, &folder).await.unwrap();
    junction(&folder.join("elsewhere"), &real);
    assert_eq!(
        engine.backup(profile.clone(), "manual").await.unwrap_err(),
        "save_path_link"
    );
    assert!(engine.store.headers(&profile).await.unwrap().is_empty());
    std::fs::remove_dir(folder.join("elsewhere")).unwrap();
    let copy = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();

    // The approved folder itself swapped for a link: neither read nor written.
    let aside = temp.path().join("aside");
    std::fs::rename(&folder, &aside).unwrap();
    junction(&folder, &real);
    play_on(&real);
    let untouched = contents(&real);
    assert_eq!(
        engine.backup(profile.clone(), "manual").await.unwrap_err(),
        "save_path_link"
    );
    assert_eq!(
        engine.restore(copy.clone(), true).await.unwrap_err(),
        "save_path_link"
    );
    assert_eq!(contents(&real), untouched);
    std::fs::remove_dir(&folder).unwrap();

    assert_eq!(
        engine.backup(profile.clone(), "manual").await.unwrap_err(),
        "save_path_missing"
    );
    assert_eq!(
        engine.restore(copy, true).await.unwrap_err(),
        "save_path_missing"
    );
    assert!(!folder.exists());
    assert_eq!(engine.store.headers(&profile).await.unwrap().len(), 1);
}

#[tokio::test]
async fn the_safety_copy_is_complete_before_the_first_file_is_touched_and_a_failure_puts_all_back()
{
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(&temp.path().join("data")).await;
    let folder = saves(&temp.path().join("saves"));
    let profile = approve(&engine, &folder).await.unwrap();
    let copy = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    play_on(&folder);
    let current = contents(&folder);
    // Three files change (one replaced, one replaced below a folder, one removed): stopped before the first,
    // the second and the third.
    for fail_after in 0..3 {
        let error = engine
            .restore_inner(&copy, Some(fail_after), None)
            .await
            .unwrap_err();
        assert!(error.contains("originals restored"), "{error}");
        assert_eq!(contents(&folder), current, "stopped at {fail_after}");
        let job = engine
            .store
            .jobs()
            .await
            .unwrap()
            .into_iter()
            .max_by_key(|job| job.created_at)
            .unwrap();
        assert_eq!(job.state, "rolled_back");
        // The safety copy of what was there is whole, and can itself be put back.
        let safety = engine.manifest(&job.safety_id).await.unwrap();
        assert_eq!(safety.reason, "pre_restore");
        engine.verify(job.safety_id.clone()).await.unwrap();
        assert_eq!(safety.files.len(), current.len());
        for file in &safety.files {
            assert_eq!(
                kept(&engine, &job.safety_id, &file.hash).await,
                current[&file.path]
            );
        }
    }
    // Not left in a state that needs mending: the same restore then works, and so does going back.
    let safety = {
        engine.restore(copy, true).await.unwrap();
        assert_eq!(contents(&folder)["a.sav"], b"first a");
        engine
            .store
            .jobs()
            .await
            .unwrap()
            .into_iter()
            .find(|job| job.state == "completed")
            .unwrap()
            .safety_id
    };
    engine.restore(safety, true).await.unwrap();
    assert_eq!(contents(&folder), current);
}

#[tokio::test]
async fn no_safety_copy_no_restore() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let engine = engine(&data).await;
    let folder = saves(&temp.path().join("saves"));
    let profile = approve(&engine, &folder).await.unwrap();
    let copy = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    play_on(&folder);
    let current = contents(&folder);
    // The game has a file open for writing, so it can't be copied: the restore stops there.
    let writing = std::fs::OpenOptions::new()
        .write(true)
        .open(folder.join("a.sav"))
        .unwrap();
    assert_eq!(
        engine.restore(copy.clone(), true).await.unwrap_err(),
        "save_file_busy_or_unavailable"
    );
    drop(writing);
    assert_eq!(contents(&folder), current);
    assert!(engine.store.jobs().await.unwrap().is_empty());
    assert_eq!(engine.store.headers(&profile).await.unwrap().len(), 1);

    // SHADOW HUB is closing: nothing is started.
    engine.shutdown().await;
    assert_eq!(
        engine.restore(copy, true).await.unwrap_err(),
        "save_cancelled"
    );
    assert_eq!(contents(&folder), current);
}

#[test]
fn stopping_while_files_are_prepared_or_swapped_leaves_the_save_as_it_was() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    std::fs::create_dir(&data).unwrap();
    let folder = saves(&temp.path().join("saves"));
    let (path, kind, identity) = fs::approve(&folder, &data).unwrap();
    let root = Root {
        id: id(),
        profile_id: id(),
        path,
        kind,
        identity,
        origin: "user".into(),
        confidence: "user".into(),
        filters_json: json(&Filters::default()).unwrap(),
    };
    let roots = [root.clone()];
    let go = AtomicBool::new(false);
    let stop = AtomicBool::new(true);
    let copy = || {
        let mut captured = fs::capture(&roots, &data, &go).unwrap();
        let manifest = Manifest {
            version: 1,
            id: id(),
            game_id: "game".into(),
            profile_id: root.profile_id.clone(),
            created_at: 1,
            reason: "manual".into(),
            parent_id: None,
            content_hash: Manifest::content_identity(&captured.entries).unwrap(),
            files: captured.entries.clone(),
        };
        captured.publish(&data, &manifest, &go).unwrap();
        manifest
    };
    let first = copy();
    play_on(&folder);
    let before = copy();
    let current = contents(&folder);
    let journal = restore::Journal::new(id(), &before, &first);

    assert!(restore::prepare(&journal, &roots, &data, &data, &first, &stop).is_err());
    assert_eq!(contents(&folder), current);

    let mut prepared = restore::prepare(&journal, &roots, &data, &data, &first, &go).unwrap();
    assert_eq!(prepared.apply(&stop, None).unwrap_err(), "save_cancelled");
    prepared.rollback().unwrap();
    drop(prepared);
    assert_eq!(contents(&folder), current);

    // The new files are ready but the program ends before the swap: the save still has its own files.
    let prepared = restore::prepare(&journal, &roots, &data, &data, &first, &go).unwrap();
    drop(prepared);
    assert_eq!(contents(&folder), current);
}
