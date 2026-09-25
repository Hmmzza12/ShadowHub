#![cfg(windows)]

use std::{fs, path::Path};

use shadow_hub_lib::sources::steam::{
    LocalInstallState, LocalSteamGame, LocalSteamIssueKind, LocalSteamScanner, SteamRootError,
};
use tempfile::TempDir;

const MODERN_FOLDERS: &str = include_str!("fixtures/steam/libraryfolders_modern.vdf");
const LEGACY_FOLDERS: &str = include_str!("fixtures/steam/libraryfolders_legacy.vdf");
const VALID_MANIFEST: &str = include_str!("fixtures/steam/appmanifest_valid.acf");
const PARTIAL_MANIFEST: &str = include_str!("fixtures/steam/appmanifest_partial.acf");
const MISSING_MANIFEST: &str = include_str!("fixtures/steam/appmanifest_missing_fields.acf");
const TRUNCATED_MANIFEST: &str = include_str!("fixtures/steam/appmanifest_truncated.acf");

struct Fixture {
    _temp: TempDir,
    root: std::path::PathBuf,
    secondary: std::path::PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let temp = TempDir::new().unwrap();
        let root = temp.path().join("Steam Main");
        let secondary = temp.path().join("Games Ω");
        prepare_library(&root);
        prepare_library(&secondary);
        Self {
            _temp: temp,
            root,
            secondary,
        }
    }

    fn write_folders(&self, template: &str) {
        let contents = template
            .replace("{{ROOT}}", &vdf_path(&self.root))
            .replace("{{SECONDARY}}", &vdf_path(&self.secondary));
        fs::write(
            self.root.join("steamapps").join("libraryfolders.vdf"),
            contents,
        )
        .unwrap();
    }

    fn manifest(&self, library: &Path, app_id: u32, template: &str, title: &str, dir: &str) {
        let contents = template
            .replace("{{APP_ID}}", &app_id.to_string())
            .replace("{{TITLE}}", title)
            .replace("{{INSTALL_DIR}}", dir);
        fs::write(
            library
                .join("steamapps")
                .join(format!("appmanifest_{app_id}.acf")),
            contents,
        )
        .unwrap();
    }

    fn scan(
        &self,
    ) -> (
        Vec<LocalSteamGame>,
        shadow_hub_lib::sources::steam::LocalSteamScan,
    ) {
        let mut games = Vec::new();
        let scan = LocalSteamScanner::new(Some(self.root.clone()))
            .scan(&mut |game| {
                games.push(game);
                true
            })
            .unwrap();
        (games, scan)
    }
}

#[test]
fn modern_folders_find_multiple_libraries_with_spaces_and_unicode() {
    let fixture = Fixture::new();
    fixture.write_folders(MODERN_FOLDERS);
    fixture.manifest(&fixture.root, 10, VALID_MANIFEST, "Root Game", "Root Game");
    fixture.manifest(
        &fixture.secondary,
        20,
        VALID_MANIFEST,
        "Unicode Ω Game",
        "Unicode Ω Game",
    );
    fs::create_dir_all(
        fixture
            .root
            .join("steamapps")
            .join("common")
            .join("Root Game"),
    )
    .unwrap();
    fs::create_dir_all(
        fixture
            .secondary
            .join("steamapps")
            .join("common")
            .join("Unicode Ω Game"),
    )
    .unwrap();

    let (mut games, scan) = fixture.scan();
    games.sort_by_key(|game| game.app_id);
    assert!(scan.complete, "unexpected issues: {:?}", scan.issues);
    assert_eq!(games.len(), 2);
    assert_eq!(games[0].app_id, 10);
    assert_eq!(games[1].title, "Unicode Ω Game");
    assert!(games
        .iter()
        .all(|game| game.state == LocalInstallState::Installed));
}

#[test]
fn legacy_library_folder_values_are_supported() {
    let fixture = Fixture::new();
    fixture.write_folders(LEGACY_FOLDERS);
    fixture.manifest(&fixture.secondary, 20, VALID_MANIFEST, "Legacy", "Legacy");

    let (games, scan) = fixture.scan();
    assert!(scan.complete);
    assert_eq!(
        games.iter().map(|game| game.app_id).collect::<Vec<_>>(),
        [20]
    );
}

#[test]
fn malformed_and_missing_field_manifests_do_not_stop_valid_games() {
    let fixture = Fixture::new();
    fixture.write_folders(MODERN_FOLDERS);
    fixture.manifest(&fixture.root, 10, VALID_MANIFEST, "Valid", "Valid");
    fixture.manifest(&fixture.root, 11, TRUNCATED_MANIFEST, "", "");
    fixture.manifest(&fixture.root, 12, MISSING_MANIFEST, "", "");

    let (games, scan) = fixture.scan();
    assert_eq!(games.len(), 1);
    assert!(!scan.complete);
    assert!(scan
        .issues
        .iter()
        .any(|issue| issue.kind == LocalSteamIssueKind::ManifestMalformed));
    assert!(scan
        .issues
        .iter()
        .any(|issue| issue.kind == LocalSteamIssueKind::ManifestMissingFields));
}

#[test]
fn unavailable_and_unsafe_libraries_reduce_scope_without_stopping_the_root() {
    let fixture = Fixture::new();
    let missing = fixture._temp.path().join("Offline Library");
    let folders = MODERN_FOLDERS
        .replace("{{ROOT}}", &vdf_path(&missing))
        .replace("{{SECONDARY}}", "..\\escape");
    fs::write(
        fixture.root.join("steamapps").join("libraryfolders.vdf"),
        folders,
    )
    .unwrap();
    fixture.manifest(&fixture.root, 10, VALID_MANIFEST, "Known", "Known");

    let (games, scan) = fixture.scan();
    assert_eq!(games.len(), 1);
    assert!(!scan.complete);
    assert!(scan
        .issues
        .iter()
        .any(|issue| issue.kind == LocalSteamIssueKind::LibraryUnavailable));
    assert!(scan
        .issues
        .iter()
        .any(|issue| issue.kind == LocalSteamIssueKind::UnsafeLibraryPath));
}

#[test]
fn duplicate_app_ids_are_emitted_once_and_reported() {
    let fixture = Fixture::new();
    fixture.write_folders(MODERN_FOLDERS);
    fixture.manifest(&fixture.root, 10, VALID_MANIFEST, "First", "First");
    fixture.manifest(
        &fixture.secondary,
        10,
        VALID_MANIFEST,
        "Duplicate",
        "Duplicate",
    );

    let (games, scan) = fixture.scan();
    assert_eq!(games.len(), 1);
    assert_eq!(scan.discovered_games, 1);
    assert!(scan
        .issues
        .iter()
        .any(|issue| issue.kind == LocalSteamIssueKind::DuplicateAppId));
}

#[test]
fn partial_install_state_and_unsafe_install_directories_are_detected() {
    let fixture = Fixture::new();
    fixture.write_folders(MODERN_FOLDERS);
    fixture.manifest(
        &fixture.root,
        10,
        PARTIAL_MANIFEST,
        "Downloading",
        "Downloading",
    );
    fixture.manifest(&fixture.root, 11, VALID_MANIFEST, "Unsafe", "..\\escape");

    let (games, scan) = fixture.scan();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0].state, LocalInstallState::Partial);
    assert!(scan
        .issues
        .iter()
        .any(|issue| issue.kind == LocalSteamIssueKind::UnsafeInstallDirectory));
}

#[test]
fn configured_root_must_be_absolute_and_free_of_traversal() {
    let mut games = Vec::new();
    let error = LocalSteamScanner::new(Some("relative\\..\\Steam".into()))
        .scan(&mut |game| {
            games.push(game);
            true
        })
        .unwrap_err();
    assert!(matches!(error, SteamRootError::UnsafeConfiguredRoot));
}

fn prepare_library(path: &Path) {
    fs::create_dir_all(path.join("steamapps").join("common")).unwrap();
}

fn vdf_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "\\\\")
}
