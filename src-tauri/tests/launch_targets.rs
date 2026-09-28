use shadow_hub_lib::{
    domain::*,
    plugins::LibrarySource,
    sources::{
        battle_net::BattleNetSource,
        ea::EaSource,
        epic::EpicSource,
        folder::FolderSource,
        gog::GogSource,
        local_support::{RegistryEntry, RegistryReader},
        steam::*,
        ubisoft::UbisoftSource,
    },
};
use std::sync::Arc;
struct Empty;
impl RegistryReader for Empty {
    fn children(&self, _: &str, _: &[&str]) -> Result<Vec<RegistryEntry>, SourceError> {
        Ok(vec![])
    }
}
impl SteamCredentialProvider for Empty {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
        Ok(None)
    }
}
fn game(source: &dyn LibrarySource, id: &str) -> SourceGameRef {
    SourceGameRef {
        source_instance_id: source.instance_id().clone(),
        source_game_id: id.into(),
    }
}
#[test]
fn adapter_owned_uris_validate_identifiers_and_do_not_execute_anything() {
    let sources: Vec<(Box<dyn LibrarySource>, &str, &str)> = vec![
        (
            Box::new(SteamSource::new(Arc::new(Empty))),
            "620",
            "steam://rungameid/620",
        ),
        (
            Box::new(GogSource::new("absent.db".into(), Arc::new(Empty))),
            "123",
            "goggalaxy://openGameView/123",
        ),
        (
            Box::new(UbisoftSource::new(Arc::new(Empty))),
            "184",
            "uplay://launch/184/0",
        ),
        (
            Box::new(EaSource::new("absent".into(), Arc::new(Empty))),
            "Origin.OFR.50:123",
            "origin2://game/launch?offerIds=Origin.OFR.50%3A123",
        ),
        (
            Box::new(EpicSource::new("absent".into())),
            r#"["namespace","catalog","artifact"]"#,
            "com.epicgames.launcher://apps/namespace%3Acatalog%3Aartifact?action=launch",
        ),
    ];
    for (source, id, expected) in sources {
        let LaunchTarget::Uri(uri) = source.launch_target(&game(source.as_ref(), id)).unwrap()
        else {
            panic!("Expected URI")
        };
        assert_eq!(uri, expected);
        assert!(source.descriptor().capabilities.launch_target);
        for invalid in [
            "",
            "0&other=1",
            "../123",
            "123\n",
            "123\"",
            "steam://run/1",
            "%26command",
            r#"["ns","cat","artifact?evil=1"]"#,
        ] {
            assert!(
                source
                    .launch_target(&game(source.as_ref(), invalid))
                    .is_err(),
                "{invalid}"
            );
        }
        let mut wrong = game(source.as_ref(), id);
        wrong.source_instance_id = "foreign".into();
        assert!(source.launch_target(&wrong).is_err());
    }
    let source = BattleNetSource::new("absent".into(), "absent.db".into(), Arc::new(Empty));
    assert!(matches!(
        source.launch_target(&game(&source, "WoW")),
        Err(SourceError::UnsupportedOperation { .. })
    ));
}
#[test]
fn folder_launch_is_structured_and_unsafe_windows_schemes_are_rejected() {
    use shadow_hub_lib::infrastructure::launch::{Launcher, NativeLauncher};
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("Harmless Ω");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("Harmless.exe"), b"not executed").unwrap();
    let source = FolderSource::new(vec![temp.path().into()]);
    let LaunchTarget::Executable {
        program,
        arguments,
        working_directory,
    } = source
        .launch_target(&game(&source, root.to_str().unwrap()))
        .unwrap()
    else {
        panic!("Expected executable")
    };
    assert_eq!(program, root.join("Harmless.exe"));
    assert!(arguments.is_empty());
    assert!(working_directory.is_none());
    for uri in [
        "file://C:/Windows/notepad.exe",
        "https://example.com",
        "ms-settings://privacy",
        "steam://rungameid/620\"",
        "not-a-real-handler://game",
    ] {
        assert!(NativeLauncher
            .validate(&LaunchTarget::Uri(uri.into()))
            .is_err());
    }
}
