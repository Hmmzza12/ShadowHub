#![cfg(windows)]
use shadow_hub_lib::saves::{fs, model::*, restore};
use std::{path::Path, sync::atomic::AtomicBool};
fn root(path: &Path, data: &Path) -> Root {
    let (path, kind, identity) = fs::approve(path, data).unwrap();
    Root {
        id: id(),
        profile_id: id(),
        path,
        kind,
        identity,
        origin: "user".into(),
        confidence: "user".into(),
        filters_json: json(&Filters::default()).unwrap(),
    }
}
fn manifest(root: &Root, entries: Vec<Entry>) -> Manifest {
    Manifest {
        version: 1,
        id: id(),
        game_id: "synthetic".into(),
        profile_id: root.profile_id.clone(),
        created_at: 1,
        reason: "manual".into(),
        parent_id: None,
        content_hash: Manifest::content_identity(&entries).unwrap(),
        files: entries,
    }
}
#[test]
fn stable_unicode_capture_publication_and_handle_restore_rollback() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("Synthetic Ω saves");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"first").unwrap();
    let root = root(&saves, &data);
    let roots = vec![root.clone()];
    let cancel = AtomicBool::new(false);
    let mut first = fs::capture(&roots, &data, &cancel).unwrap();
    let one = manifest(&root, first.entries.clone());
    first.publish(&data, &one, &cancel).unwrap();
    drop(first);
    fs::verify(&data, &one, &cancel).unwrap();
    std::fs::write(&file, b"second").unwrap();
    std::fs::write(saves.join("added.sav"), b"added").unwrap();
    let mut second = fs::capture(&roots, &data, &cancel).unwrap();
    let two = manifest(&root, second.entries.clone());
    second.publish(&data, &two, &cancel).unwrap();
    drop(second);
    let journal = restore::Journal::new(id(), &two, &one);
    let mut job = restore::prepare(&journal, &roots, &data, &data, &one, &cancel).unwrap();
    assert!(job.apply(&cancel, Some(1)).is_err());
    job.rollback().unwrap();
    drop(job);
    assert_eq!(std::fs::read(&file).unwrap(), b"second");
    assert!(saves.join("added.sav").exists());
    let journal = restore::Journal::new(id(), &two, &one);
    let mut job = restore::prepare(&journal, &roots, &data, &data, &one, &cancel).unwrap();
    job.apply(&cancel, None).unwrap();
    job.cleanup().unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"first");
    assert!(!saves.join("added.sav").exists());
}
#[test]
fn broad_roots_locked_files_and_corrupt_snapshots_fail_closed() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir(&saves).unwrap();
    let path = saves.join("test.sav");
    std::fs::write(&path, b"content").unwrap();
    assert!(fs::approve(Path::new("C:\\"), &data).is_err());
    assert!(fs::approve(&data, &data).is_err());
    let r = root(&saves, &data);
    let cancel = AtomicBool::new(false);
    let writer = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
    assert!(fs::capture(std::slice::from_ref(&r), &data, &cancel).is_err());
    drop(writer);
    let mut captured = fs::capture(std::slice::from_ref(&r), &data, &cancel).unwrap();
    let m = manifest(&r, captured.entries.clone());
    captured.publish(&data, &m, &cancel).unwrap();
    drop(captured);
    std::fs::write(data.join(&m.id).join(&m.files[0].hash), b"corrupt").unwrap();
    assert!(fs::verify(&data, &m, &cancel).is_err());
}
#[test]
fn hostile_manifest_paths_and_unsupported_patterns_are_rejected() {
    for path in [
        "../x",
        "/x",
        "a\\b",
        "a:b",
        "CON",
        "slot/../x",
        "a/",
        "nul.sav",
        "slot. ",
    ] {
        assert!(!valid_relative(path), "{path}");
    }
    assert!(valid_relative("キャラクター/slot 1.sav"));
    assert!(Filters {
        include: vec!["**/*.sav".into()],
        ..Default::default()
    }
    .validate()
    .is_err());
}
