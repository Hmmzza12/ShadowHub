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

#[test]
fn interrupted_restore_recovers_originals_without_clobbering_external_changes() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"one").unwrap();
    let root = root(&saves, &data);
    let roots = vec![root.clone()];
    let cancel = AtomicBool::new(false);
    let mut captured = fs::capture(&roots, &data, &cancel).unwrap();
    let one = manifest(&root, captured.entries.clone());
    captured.publish(&data, &one, &cancel).unwrap();
    drop(captured);
    std::fs::write(&file, b"two").unwrap();
    let captured = fs::capture(&roots, &data, &cancel).unwrap();
    let two = manifest(&root, captured.entries.clone());
    drop(captured);
    let journal = restore::Journal::new(id(), &two, &one);
    let mut job = restore::prepare(&journal, &roots, &data, &data, &one, &cancel).unwrap();
    job.apply(&cancel, None).unwrap();
    drop(job);
    std::fs::write(&file, b"external").unwrap();
    assert!(restore::recover(&journal, &roots, &data, false).is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"external");
    std::fs::write(&file, b"one").unwrap();
    restore::recover(&journal, &roots, &data, false).unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"two");
    restore::recover(&journal, &roots, &data, false).unwrap();
}

#[test]
fn directory_guards_prevent_replacement_and_file_guards_prevent_writes() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"one").unwrap();
    let root = root(&saves, &data);
    let captured = fs::capture(&[root], &data, &AtomicBool::new(false)).unwrap();
    assert!(std::fs::rename(&saves, temp.path().join("moved")).is_err());
    assert!(std::fs::write(&file, b"two").is_err());
    drop(captured);
    assert_eq!(std::fs::read(&file).unwrap(), b"one");
}

#[test]
fn cancelled_capture_hardlinks_and_oversized_files_fail_closed() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let saves = temp.path().join("saves");
    std::fs::create_dir(&data).unwrap();
    std::fs::create_dir(&saves).unwrap();
    let file = saves.join("slot.sav");
    std::fs::write(&file, b"original").unwrap();
    let roots = vec![root(&saves, &data)];
    assert!(fs::capture(&roots, &data, &AtomicBool::new(true)).is_err());
    let alias = temp.path().join("outside-alias.sav");
    std::fs::hard_link(&file, &alias).unwrap();
    assert!(fs::capture(&roots, &data, &AtomicBool::new(false)).is_err());
    std::fs::remove_file(&alias).unwrap();
    std::fs::File::create(saves.join("oversized.sav"))
        .unwrap()
        .set_len(MAX_FILE_BYTES + 1)
        .unwrap();
    assert!(fs::capture(&roots, &data, &AtomicBool::new(false)).is_err());
    assert_eq!(std::fs::read(file).unwrap(), b"original");
}

#[test]
fn copy_reports_disk_full_truncation_growth_and_cancellation() {
    struct Full;
    impl std::io::Write for Full {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::from_raw_os_error(112))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let cancel = AtomicBool::new(false);
    assert_eq!(
        fs::copy_checked(&mut &b"save"[..], &mut Full, 4, &cancel).unwrap_err(),
        "save_storage_write_failed"
    );
    assert!(fs::copy_checked(&mut &b"save"[..], &mut Vec::new(), 5, &cancel).is_err());
    assert!(fs::copy_checked(&mut &b"save"[..], &mut Vec::new(), 3, &cancel).is_err());
    let mut output = Vec::new();
    assert!(fs::copy_checked(&mut &b"save"[..], &mut output, 4, &AtomicBool::new(true)).is_err());
    assert!(output.is_empty());
}

#[test]
#[ignore = "requires an explicitly prepared junction pointing only to synthetic fixtures"]
fn junction_save_root_is_rejected() {
    let path = std::path::PathBuf::from(
        std::env::var_os("SHADOW_SAVE_REPARSE_TEST").expect("synthetic junction path"),
    );
    assert!(path.exists());
    assert!(fs::validate(&path).is_err());
}
