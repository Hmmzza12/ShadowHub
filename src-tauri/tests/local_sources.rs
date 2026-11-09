use async_trait::async_trait;
use shadow_hub_lib::{
    domain::*,
    plugins::{LibrarySource, ScanSink},
    sources::{
        gog::GogSource,
        local_support::{RegistryEntry, RegistryReader},
    },
};
use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
use std::{path::Path, sync::Arc};

#[derive(Default)]
struct Registry(Vec<RegistryEntry>);
impl RegistryReader for Registry {
    fn children(&self, _: &str, _: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        Ok(self.0.clone())
    }
}

#[derive(Default)]
struct KeyedRegistry {
    entries: std::collections::BTreeMap<String, Vec<RegistryEntry>>,
    fail: bool,
}
impl RegistryReader for KeyedRegistry {
    fn children(&self, path: &str, _: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        if self.fail {
            return Err(SourceError::Unavailable {
                reason: "synthetic denied access".into(),
            });
        }
        Ok(self.entries.get(path).cloned().unwrap_or_default())
    }
}
#[derive(Default)]
struct Sink(Vec<ScanObservation>);
#[async_trait]
impl ScanSink for Sink {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        self.0.extend(batch.into_observations());
        Ok(())
    }
}
async fn fixture(path: &Path, install: &Path) {
    let mut db = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    sqlx::raw_sql("CREATE TABLE Products(productId INTEGER,title TEXT); CREATE VIEW [Product Details View] AS SELECT * FROM Products; CREATE TABLE InstalledBaseProducts(productId INTEGER,installationPath TEXT); INSERT INTO Products VALUES(123,'Witcher Ω');").execute(&mut db).await.unwrap();
    for _ in 0..2 {
        sqlx::query("INSERT INTO InstalledBaseProducts VALUES(123,?)")
            .bind(install.to_str().unwrap())
            .execute(&mut db)
            .await
            .unwrap();
    }
    db.close().await.unwrap();
}

#[tokio::test]
async fn gog_database_is_readonly_unicode_and_deduplicated() {
    let temp = tempfile::tempdir().unwrap();
    let db = temp.path().join("galaxy.db");
    let install = temp.path().join("Games Ω");
    std::fs::create_dir(&install).unwrap();
    fixture(&db, &install).await;
    let before = std::fs::read(&db).unwrap();
    let source: Arc<dyn LibrarySource> =
        Arc::new(GogSource::new(db.clone(), Arc::new(Registry::default())));
    assert_eq!(
        source.availability().await.unwrap(),
        Availability::Available
    );
    let mut sink = Sink::default();
    let result = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(result.observations, 1);
    assert_eq!(sink.0[0].game.source_game_id, "123");
    assert_eq!(sink.0[0].title.as_deref(), Some("Witcher Ω"));
    assert_eq!(
        sink.0[0].installations[0].state,
        InstallationState::Installed
    );
    assert_eq!(std::fs::read(db).unwrap(), before);
}

#[tokio::test]
async fn gog_absent_and_registry_fallback() {
    let temp = tempfile::tempdir().unwrap();
    let missing = temp.path().join("missing.db");
    let absent = GogSource::new(missing.clone(), Arc::new(Registry::default()));
    assert!(matches!(
        absent.availability().await.unwrap(),
        Availability::Unavailable { .. }
    ));
    assert!(!missing.exists());
    let registry = Registry(vec![RegistryEntry {
        key: "42".into(),
        values: [
            ("gameName".into(), "Game Ω".into()),
            ("path".into(), temp.path().to_str().unwrap().into()),
        ]
        .into(),
    }]);
    let source = GogSource::new(missing, Arc::new(registry));
    assert!(matches!(
        source.availability().await.unwrap(),
        Availability::Degraded { .. }
    ));
    let mut sink = Sink::default();
    assert_eq!(
        source
            .scan(&ScanContext::default(), &mut sink)
            .await
            .unwrap()
            .observations,
        1
    );
}

#[tokio::test]
async fn gog_incompatible_and_malformed_are_isolated_errors() {
    let temp = tempfile::tempdir().unwrap();
    for malformed in [false, true] {
        let path = temp.path().join(if malformed {
            "malformed.db"
        } else {
            "incompatible.db"
        });
        if malformed {
            std::fs::write(&path, "not sqlite").unwrap();
        } else {
            SqliteConnection::connect_with(
                &SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true),
            )
            .await
            .unwrap()
            .close()
            .await
            .unwrap();
        }
        let source = GogSource::new(path, Arc::new(Registry::default()));
        assert!(source.availability().await.is_err());
        assert!(source
            .scan(&ScanContext::default(), &mut Sink::default())
            .await
            .is_err());
    }
}

#[tokio::test]
async fn epic_manifests_isolate_bad_files_and_preserve_composite_identity() {
    use shadow_hub_lib::sources::epic::EpicSource;
    let temp = tempfile::tempdir().unwrap();
    let manifest = serde_json::json!({"AppName":"artifact", "CatalogNamespace":"namespace", "CatalogItemId":"catalog", "DisplayName":"Game Ω", "InstallLocation":temp.path(), "UnknownField":42});
    for file in ["a.item", "b.item"] {
        std::fs::write(temp.path().join(file), manifest.to_string()).unwrap();
    }
    std::fs::write(temp.path().join("c.item"), "{broken").unwrap();
    std::fs::write(temp.path().join("d.item"), "{}").unwrap();
    let source = EpicSource::new(temp.path().into());
    let mut sink = Sink::default();
    let summary = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(summary.observations, 1);
    assert!(matches!(summary.completion, ScanCompletion::Partial { .. }));
    assert_eq!(
        sink.0[0].game.source_game_id,
        r#"["namespace","catalog","artifact"]"#
    );
    assert_eq!(
        sink.0[0].installations[0].state,
        InstallationState::Installed
    );
    assert!(matches!(
        EpicSource::new(temp.path().join("absent"))
            .availability()
            .await
            .unwrap(),
        Availability::Unavailable { .. }
    ));
}

#[tokio::test]
async fn epic_incomplete_and_unsafe_paths_are_not_installed() {
    use shadow_hub_lib::sources::epic::EpicSource;
    let temp = tempfile::tempdir().unwrap();
    for (name, path, incomplete) in [
        ("a", temp.path().to_path_buf(), true),
        ("b", "relative".into(), false),
    ] {
        std::fs::write(temp.path().join(format!("{name}.item")), serde_json::json!({"AppName":name,"DisplayName":name,"InstallLocation":path,"bIsIncompleteInstall":incomplete}).to_string()).unwrap();
    }
    let mut sink = Sink::default();
    let result = EpicSource::new(temp.path().into())
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(result.observations, 1);
    assert_eq!(sink.0[0].installations[0].state, InstallationState::Unknown);
    assert!(matches!(result.completion, ScanCompletion::Partial { .. }));
}

#[tokio::test]
async fn ubisoft_registry_identity_and_title_fallback_are_testable() {
    use shadow_hub_lib::sources::ubisoft::UbisoftSource;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("Game Ω");
    std::fs::create_dir(&path).unwrap();
    let mut registry = KeyedRegistry::default();
    registry.entries.insert(
        r"SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs".into(),
        vec![
            RegistryEntry {
                key: "80".into(),
                values: [("InstallDir".into(), path.to_str().unwrap().into())].into(),
            },
            RegistryEntry {
                key: "invalid".into(),
                ..Default::default()
            },
        ],
    );
    let source = UbisoftSource::new(Arc::new(registry));
    assert_eq!(
        source.availability().await.unwrap(),
        Availability::Available
    );
    let mut sink = Sink::default();
    let result = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(sink.0[0].game.source_game_id, "80");
    assert_eq!(sink.0[0].title.as_deref(), Some("Game Ω"));
    assert!(matches!(result.completion, ScanCompletion::Partial { .. }));
    assert!(matches!(
        UbisoftSource::new(Arc::new(KeyedRegistry::default()))
            .availability()
            .await
            .unwrap(),
        Availability::Unavailable { .. }
    ));
    assert!(UbisoftSource::new(Arc::new(KeyedRegistry {
        fail: true,
        ..Default::default()
    }))
    .availability()
    .await
    .is_err());
}

#[tokio::test]
async fn ea_manifest_evidence_is_installed_only_and_isolates_bad_files() {
    use shadow_hub_lib::sources::ea::EaSource;
    let temp = tempfile::tempdir().unwrap();
    let content = temp.path().join("content");
    let directory = content.join("Game Ω");
    std::fs::create_dir_all(&directory).unwrap();
    let text = form_urlencoded::Serializer::new(String::new())
        .append_pair("id", "OFB-EAST:52209")
        .append_pair("dipinstallpath", directory.to_str().unwrap())
        .append_pair("currentstate", "kReadyToStart")
        .finish();
    std::fs::write(directory.join("game.mfst"), text).unwrap();
    std::fs::write(directory.join("broken.mfst"), "not a manifest").unwrap();
    let source = EaSource::new(content, Arc::new(KeyedRegistry::default()));
    let mut sink = Sink::default();
    let summary = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(sink.0.len(), 1);
    assert_eq!(sink.0[0].game.source_game_id, "OFB-EAST:52209");
    assert_eq!(
        sink.0[0].installations[0].state,
        InstallationState::Installed
    );
    assert!(matches!(summary.completion, ScanCompletion::Partial { .. }));
    // A clean read (here: no installed EA games at all) keeps unseen games but is not reported
    // as games that couldn't be read.
    let empty = temp.path().join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    let clean = EaSource::new(empty, Arc::new(KeyedRegistry::default()))
        .scan(&ScanContext::default(), &mut Sink::default())
        .await
        .unwrap();
    assert_eq!(clean.completion, ScanCompletion::CoverageUnproven);
    let missing = EaSource::new(
        temp.path().join("changed-layout"),
        Arc::new(KeyedRegistry::default()),
    );
    assert!(matches!(
        missing.availability().await.unwrap(),
        Availability::Unavailable { .. }
    ));
    assert!(missing
        .scan(&ScanContext::default(), &mut Sink::default())
        .await
        .is_err());
}

#[tokio::test]
async fn battle_net_requires_config_and_unique_registry_evidence() {
    use shadow_hub_lib::sources::battle_net::BattleNetSource;
    let temp = tempfile::tempdir().unwrap();
    let config = temp.path().join("Battle.net.config");
    std::fs::write(&config, r#"{"Games":{"osi_beta":{"ServerUid":"osi_beta","LastActioned":"123"},"unknown":{"ServerUid":"unknown"}}}"#).unwrap();
    let mut registry = KeyedRegistry::default();
    registry.entries.insert(
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall".into(),
        vec![RegistryEntry {
            key: "game".into(),
            values: [
                (
                    "UninstallString".into(),
                    r#""C:\Battle.net\Battle.net.exe" --uid=osi_beta --uninstall"#.into(),
                ),
                (
                    "InstallLocation".into(),
                    temp.path().to_str().unwrap().into(),
                ),
                ("DisplayName".into(), "Game Beta Ω".into()),
            ]
            .into(),
        }],
    );
    let source = BattleNetSource::new(
        config.clone(),
        temp.path().join("product.db"),
        Arc::new(registry),
    );
    let mut sink = Sink::default();
    let result = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(sink.0.len(), 1);
    assert_eq!(sink.0[0].game.source_game_id, "osi_beta");
    assert!(matches!(result.completion, ScanCompletion::Partial { .. }));
    std::fs::write(&config, "broken json").unwrap();
    assert!(source
        .scan(&ScanContext::default(), &mut Sink::default())
        .await
        .is_err());
    let binary = temp.path().join("product.db");
    std::fs::write(&binary, [0x08, 0xff]).unwrap();
    let source = BattleNetSource::new(
        temp.path().join("absent"),
        binary,
        Arc::new(KeyedRegistry::default()),
    );
    assert!(matches!(
        source.availability().await.unwrap(),
        Availability::Unavailable { .. }
    ));
}

#[tokio::test]
async fn folder_scanner_filters_junk_and_handles_unreal_unicode_and_missing_roots() {
    use shadow_hub_lib::sources::folder::FolderSource;
    let temp = tempfile::tempdir().unwrap();
    for path in [
        "Unity Ω/Unity Ω.exe",
        "Unity Ω/Launcher.exe",
        "Unreal/Binaries/Win64/Unreal-Win64-Shipping.exe",
        "Unreal/Engine/Binaries/ThirdParty/helper.exe",
        "Junk/redist/helper.exe",
        "Junk/setup.exe",
        "Junk/unins000.exe",
        "Junk/crashreport.exe",
    ] {
        let path = temp.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"fixture; never execute").unwrap();
    }
    let source = FolderSource::new(vec![temp.path().into(), temp.path().join("inaccessible")]);
    let mut sink = Sink::default();
    let result = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(sink.0.len(), 2);
    assert!(sink.0.iter().any(|g| g.title.as_deref() == Some("Unity Ω")));
    assert!(matches!(result.completion, ScanCompletion::Partial { .. }));
    assert!(matches!(
        FolderSource::new(vec![]).availability().await.unwrap(),
        Availability::RequiresConfiguration { .. }
    ));
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(
        FolderSource::new(vec![empty.path().into()])
            .scan(&ScanContext::default(), &mut Sink::default())
            .await
            .unwrap()
            .observations,
        0
    );
}
