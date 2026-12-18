use std::{num::NonZeroUsize, sync::Arc};

use async_trait::async_trait;
use shadow_hub_lib::{
    domain::{
        Achievement, AchievementFetchResult, Availability, CanonicalGameId, FieldUpdate,
        GameIdentity, InstallationObservation, InstallationState, MetadataMatch, MetadataPatch,
        OwnershipState, ProviderError, ProviderId, ScanBatch, ScanCompletion, ScanContext,
        ScanObservation, ScanSinkError, ScanSummary, SourceError, SourceGameRef, SourceInstanceId,
        SourceTypeId,
    },
    plugins::{
        AchievementProvider, AchievementProviderRegistry, ConfigurationFieldDescriptor,
        ConfigurationFieldKind, LibrarySource, LibrarySourceRegistry, MetadataProvider,
        MetadataProviderRegistry, RegistryError, ScanSink, SourceCapabilities, SourceDescriptor,
    },
};

struct FakeLibrarySource {
    instance_id: SourceInstanceId,
    descriptor: SourceDescriptor,
    availability: Result<Availability, SourceError>,
    observations: Vec<ScanObservation>,
}

impl FakeLibrarySource {
    fn new(id: &str) -> Self {
        let instance_id = SourceInstanceId::new(id);
        Self {
            descriptor: SourceDescriptor {
                source_type_id: SourceTypeId::new("fake-source"),
                display_name: format!("Fake source {id}"),
                capabilities: SourceCapabilities {
                    library_scan: true,
                    launch_target: false,
                },
                required_configuration: vec![ConfigurationFieldDescriptor {
                    key: "credential".into(),
                    label: "Credential".into(),
                    kind: ConfigurationFieldKind::Secret,
                    required: true,
                }],
            },
            availability: Ok(Availability::Available),
            observations: vec![ScanObservation {
                reported_playtime_ms: None,
                reported_last_played_at: None,
                identifiers: vec![],
                game: SourceGameRef {
                    source_instance_id: instance_id.clone(),
                    source_game_id: "source-game-1".into(),
                },
                title: Some("Contract Test Game".into()),
                ownership: OwnershipState::Owned,
                installations: vec![InstallationObservation {
                    location_key: "default".into(),
                    state: InstallationState::Installed,
                    install_path: None,
                }],
            }],
            instance_id,
        }
    }

    fn failing_availability(id: &str) -> Self {
        Self {
            availability: Err(SourceError::Unavailable {
                reason: "test failure".into(),
            }),
            ..Self::new(id)
        }
    }
}

#[async_trait]
impl LibrarySource for FakeLibrarySource {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.instance_id
    }

    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }

    async fn availability(&self) -> Result<Availability, SourceError> {
        self.availability.clone()
    }

    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        if self.observations.is_empty() {
            return Ok(ScanSummary {
                observations: 0,
                batches: 0,
                completion: ScanCompletion::Complete,
            });
        }

        let batch = context.batch(self.observations.clone())?;
        let observation_count = batch.len() as u64;
        sink.send(batch).await?;
        Ok(ScanSummary {
            observations: observation_count,
            batches: 1,
            completion: ScanCompletion::Complete,
        })
    }
}

#[derive(Default)]
struct RecordingSink {
    observations: Vec<ScanObservation>,
}

#[async_trait]
impl ScanSink for RecordingSink {
    async fn send(&mut self, batch: ScanBatch) -> Result<(), ScanSinkError> {
        self.observations.extend(batch.into_observations());
        Ok(())
    }
}

struct FakeMetadataProvider {
    id: ProviderId,
    availability: Result<Availability, ProviderError>,
    patch: MetadataPatch,
}

impl FakeMetadataProvider {
    fn new(id: &str, title: FieldUpdate<String>) -> Self {
        Self {
            id: ProviderId::new(id),
            availability: Ok(Availability::Available),
            patch: MetadataPatch {
                title,
                ..Default::default()
            },
        }
    }

    fn failing_availability(id: &str) -> Self {
        Self {
            availability: Err(ProviderError::Unavailable {
                reason: "test failure".into(),
            }),
            ..Self::new(id, FieldUpdate::NoChange)
        }
    }
}

#[async_trait]
impl MetadataProvider for FakeMetadataProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "Fake metadata"
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        self.availability.clone()
    }

    async fn search(&self, query: &str) -> Result<Vec<MetadataMatch>, ProviderError> {
        Ok(vec![MetadataMatch {
            provider_match_id: "match-1".into(),
            display_name: query.into(),
            ..Default::default()
        }])
    }

    async fn fetch(&self, _match_id: &str) -> Result<MetadataPatch, ProviderError> {
        Ok(self.patch.clone())
    }
}

struct FakeAchievementProvider {
    id: ProviderId,
    availability: Result<Availability, ProviderError>,
    supports: bool,
    result: AchievementFetchResult,
}

impl FakeAchievementProvider {
    fn new(id: &str, supports: bool, result: AchievementFetchResult) -> Self {
        Self {
            id: ProviderId::new(id),
            availability: Ok(Availability::Available),
            supports,
            result,
        }
    }

    fn failing_availability(id: &str) -> Self {
        Self {
            availability: Err(ProviderError::Unavailable {
                reason: "test failure".into(),
            }),
            ..Self::new(id, false, AchievementFetchResult::Unsupported)
        }
    }
}

#[async_trait]
impl AchievementProvider for FakeAchievementProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "Fake achievements"
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        self.availability.clone()
    }

    fn supports(&self, _game: &GameIdentity) -> bool {
        self.supports
    }

    async fn fetch(&self, _game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        Ok(self.result.clone())
    }
}

fn game() -> GameIdentity {
    GameIdentity {
        canonical_id: CanonicalGameId::new("game-1"),
        sources: vec![SourceGameRef {
            source_instance_id: SourceInstanceId::new("source-a"),
            source_game_id: "external-1".into(),
        }],
        steam_app: None,
        identifiers: vec![],
    }
}

#[tokio::test]
async fn all_contracts_are_usable_through_trait_objects() {
    let source: Arc<dyn LibrarySource> = Arc::new(FakeLibrarySource::new("source-a"));
    assert_eq!(source.descriptor().source_type_id.as_str(), "fake-source");
    assert_eq!(source.source_type_id().as_str(), "fake-source");
    assert_eq!(source.display_name(), "Fake source source-a");
    assert_eq!(
        source.availability().await.unwrap(),
        Availability::Available
    );
    let mut sink = RecordingSink::default();
    let summary = source
        .scan(&ScanContext::default(), &mut sink)
        .await
        .unwrap();
    assert_eq!(summary.observations, 1);
    assert_eq!(sink.observations.len(), 1);

    let metadata: Arc<dyn MetadataProvider> = Arc::new(FakeMetadataProvider::new(
        "metadata-a",
        FieldUpdate::Set("Updated title".into()),
    ));
    assert_eq!(
        metadata.search("query").await.unwrap()[0].display_name,
        "query"
    );
    assert_eq!(
        metadata.fetch("match-1").await.unwrap().title,
        FieldUpdate::Set("Updated title".into())
    );

    let achievements: Arc<dyn AchievementProvider> = Arc::new(FakeAchievementProvider::new(
        "achievements-a",
        true,
        AchievementFetchResult::Complete(vec![]),
    ));
    assert!(achievements.supports(&game()));
    assert_eq!(
        achievements.fetch(&game()).await.unwrap(),
        AchievementFetchResult::Complete(vec![])
    );
}

#[test]
fn duplicate_registration_is_rejected_for_each_registry() {
    let source: Arc<dyn LibrarySource> = Arc::new(FakeLibrarySource::new("duplicate"));
    let source_error = LibrarySourceRegistry::new([source.clone(), source])
        .err()
        .unwrap();
    assert_eq!(
        source_error,
        RegistryError::DuplicateLibrarySource(SourceInstanceId::new("duplicate"))
    );

    let metadata: Arc<dyn MetadataProvider> = Arc::new(FakeMetadataProvider::new(
        "duplicate",
        FieldUpdate::NoChange,
    ));
    let metadata_error = MetadataProviderRegistry::new([metadata.clone(), metadata])
        .err()
        .unwrap();
    assert_eq!(
        metadata_error,
        RegistryError::DuplicateMetadataProvider(ProviderId::new("duplicate"))
    );

    let achievements: Arc<dyn AchievementProvider> = Arc::new(FakeAchievementProvider::new(
        "duplicate",
        false,
        AchievementFetchResult::Unsupported,
    ));
    let achievement_error = AchievementProviderRegistry::new([achievements.clone(), achievements])
        .err()
        .unwrap();
    assert_eq!(
        achievement_error,
        RegistryError::DuplicateAchievementProvider(ProviderId::new("duplicate"))
    );
}

#[test]
fn registries_list_and_lookup_entries_deterministically() {
    let sources: Vec<Arc<dyn LibrarySource>> = vec![
        Arc::new(FakeLibrarySource::new("z-source")),
        Arc::new(FakeLibrarySource::new("a-source")),
    ];
    let source_registry = LibrarySourceRegistry::new(sources).unwrap();
    assert_eq!(
        source_registry
            .list()
            .map(|source| source.instance_id().as_str())
            .collect::<Vec<_>>(),
        vec!["a-source", "z-source"]
    );
    assert!(source_registry
        .get(&SourceInstanceId::new("a-source"))
        .is_some());

    let metadata: Vec<Arc<dyn MetadataProvider>> = vec![
        Arc::new(FakeMetadataProvider::new(
            "z-provider",
            FieldUpdate::NoChange,
        )),
        Arc::new(FakeMetadataProvider::new(
            "a-provider",
            FieldUpdate::NoChange,
        )),
    ];
    let metadata_registry = MetadataProviderRegistry::new(metadata).unwrap();
    assert_eq!(
        metadata_registry
            .list()
            .map(|provider| provider.id().as_str())
            .collect::<Vec<_>>(),
        vec!["a-provider", "z-provider"]
    );
    assert!(metadata_registry
        .get(&ProviderId::new("z-provider"))
        .is_some());

    let achievements: Vec<Arc<dyn AchievementProvider>> = vec![
        Arc::new(FakeAchievementProvider::new(
            "z-provider",
            false,
            AchievementFetchResult::Unsupported,
        )),
        Arc::new(FakeAchievementProvider::new(
            "a-provider",
            false,
            AchievementFetchResult::Unsupported,
        )),
    ];
    let achievement_registry = AchievementProviderRegistry::new(achievements).unwrap();
    assert_eq!(
        achievement_registry
            .list()
            .map(|provider| provider.id().as_str())
            .collect::<Vec<_>>(),
        vec!["a-provider", "z-provider"]
    );
}

#[test]
fn empty_registries_are_valid() {
    let sources = LibrarySourceRegistry::default();
    let metadata = MetadataProviderRegistry::default();
    let achievements = AchievementProviderRegistry::default();

    assert!(sources.is_empty());
    assert!(metadata.is_empty());
    assert!(achievements.is_empty());
    assert_eq!(sources.len(), 0);
    assert_eq!(metadata.list().len(), 0);
    assert_eq!(achievements.list().len(), 0);
}

#[tokio::test]
async fn availability_failures_do_not_prevent_registry_construction() {
    let source_registry = LibrarySourceRegistry::new([Arc::new(
        FakeLibrarySource::failing_availability("source-failure"),
    ) as Arc<dyn LibrarySource>])
    .unwrap();
    assert!(source_registry
        .get(&SourceInstanceId::new("source-failure"))
        .unwrap()
        .availability()
        .await
        .is_err());

    let metadata_registry = MetadataProviderRegistry::new([Arc::new(
        FakeMetadataProvider::failing_availability("metadata-failure"),
    ) as Arc<dyn MetadataProvider>])
    .unwrap();
    assert!(metadata_registry
        .get(&ProviderId::new("metadata-failure"))
        .unwrap()
        .availability()
        .await
        .is_err());

    let achievement_registry = AchievementProviderRegistry::new([Arc::new(
        FakeAchievementProvider::failing_availability("achievement-failure"),
    )
        as Arc<dyn AchievementProvider>])
    .unwrap();
    assert!(achievement_registry
        .get(&ProviderId::new("achievement-failure"))
        .unwrap()
        .availability()
        .await
        .is_err());
}

#[test]
fn phase_one_launch_target_is_unsupported() {
    let source: Arc<dyn LibrarySource> = Arc::new(FakeLibrarySource::new("source-a"));
    let error = source
        .launch_target(&SourceGameRef {
            source_instance_id: SourceInstanceId::new("source-a"),
            source_game_id: "game-a".into(),
        })
        .unwrap_err();
    assert_eq!(
        error,
        SourceError::UnsupportedOperation {
            operation: "launch_target"
        }
    );
}

#[tokio::test]
async fn metadata_preserves_no_change_set_and_clear_semantics() {
    let cases = [
        FieldUpdate::NoChange,
        FieldUpdate::Set("Replacement".into()),
        FieldUpdate::Clear,
    ];

    for (index, expected) in cases.into_iter().enumerate() {
        let provider: Arc<dyn MetadataProvider> = Arc::new(FakeMetadataProvider::new(
            &format!("metadata-{index}"),
            expected.clone(),
        ));
        assert_eq!(provider.fetch("match").await.unwrap().title, expected);
    }
}

#[tokio::test]
async fn achievement_results_distinguish_complete_incomplete_unavailable_and_unsupported() {
    let achievement = Achievement {
        provider_achievement_id: "achievement-1".into(),
        name: "First".into(),
        unlocked: true,
    };
    let cases = [
        (
            true,
            AchievementFetchResult::Complete(vec![achievement.clone()]),
        ),
        (
            true,
            AchievementFetchResult::Incomplete {
                achievements: vec![achievement],
                reason: "second endpoint unavailable".into(),
            },
        ),
        (
            true,
            AchievementFetchResult::Unavailable {
                reason: "offline".into(),
            },
        ),
        (false, AchievementFetchResult::Unsupported),
    ];

    for (index, (supports, expected)) in cases.into_iter().enumerate() {
        let provider: Arc<dyn AchievementProvider> = Arc::new(FakeAchievementProvider::new(
            &format!("achievements-{index}"),
            supports,
            expected.clone(),
        ));
        assert_eq!(provider.supports(&game()), supports);
        assert_eq!(provider.fetch(&game()).await.unwrap(), expected);
    }
}

#[test]
fn scan_batches_are_bounded_by_the_context() {
    let context = ScanContext::new(NonZeroUsize::new(1).unwrap());
    let observation = FakeLibrarySource::new("source-a").observations[0].clone();
    assert!(context.batch(vec![observation.clone()]).is_ok());
    assert!(context
        .batch(vec![observation.clone(), observation])
        .is_err());
    assert!(context.batch(vec![]).is_err());
}

#[test]
fn contracts_and_registries_meet_send_sync_expectations() {
    fn assert_send_sync<T: Send + Sync>() {}
    fn assert_send<T: Send>() {}

    assert_send_sync::<Arc<dyn LibrarySource>>();
    assert_send_sync::<Arc<dyn MetadataProvider>>();
    assert_send_sync::<Arc<dyn AchievementProvider>>();
    assert_send_sync::<LibrarySourceRegistry>();
    assert_send_sync::<MetadataProviderRegistry>();
    assert_send_sync::<AchievementProviderRegistry>();
    assert_send::<RecordingSink>();
}
