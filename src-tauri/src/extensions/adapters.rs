use super::{
    api::{Output, Request, SelectedGame},
    manifest::{text, Manifest},
    service::{ExtensionRecord, ExtensionService},
};
use crate::{domain::*, plugins::*};
use async_trait::async_trait;
use std::collections::BTreeSet;

#[derive(Clone)]
pub struct Adapter {
    pub manifest: Manifest,
    pub hash: String,
    pub service: ExtensionService,
    id: ProviderId,
    instance: SourceInstanceId,
    descriptor: SourceDescriptor,
}
impl Adapter {
    pub fn new(service: ExtensionService, record: &ExtensionRecord) -> Result<Self, String> {
        record.validate()?;
        let manifest = record.manifest()?;
        Ok(Self {
            id: ProviderId::new(&manifest.id),
            instance: SourceInstanceId::new(format!("{}-source", manifest.id)),
            descriptor: SourceDescriptor {
                source_type_id: SourceTypeId::new(&manifest.id),
                display_name: manifest.name.clone(),
                capabilities: SourceCapabilities {
                    library_scan: true,
                    launch_target: false,
                },
                required_configuration: vec![],
            },
            manifest,
            hash: record.package_hash.clone(),
            service,
        })
    }
    pub async fn availability(&self) -> Availability {
        match self.service.record(&self.manifest.id).await {
            Ok(record) if record.package_hash != self.hash => Availability::Unavailable {
                reason: "Extension changed; restart SHADOW HUB to discover its updated contracts."
                    .into(),
            },
            _ => match self.service.availability(&self.manifest.id).await {
                Ok(()) => Availability::Available,
                Err(code) => Availability::Unavailable { reason: code },
            },
        }
    }
    pub fn selected(&self, game: &GameIdentity) -> Option<SelectedGame> {
        let sources: Vec<_> = self
            .manifest
            .compatible_games
            .iter()
            .filter(|allowed| {
                game.sources.iter().any(|s| {
                    s.source_instance_id.as_str() == allowed.source_instance_id
                        && s.source_game_id == allowed.external_id
                })
            })
            .cloned()
            .collect();
        (!sources.is_empty()).then(|| SelectedGame {
            canonical_id: game.canonical_id.as_str().to_owned(),
            sources,
        })
    }
    async fn call(&self, request: Request) -> Result<Output, ProviderError> {
        self.service
            .execute(&self.manifest.id, &self.hash, request)
            .await
            .map_err(|reason| ProviderError::Unavailable { reason })
    }
}
#[async_trait]
impl LibrarySource for Adapter {
    fn instance_id(&self) -> &SourceInstanceId {
        &self.instance
    }
    fn descriptor(&self) -> &SourceDescriptor {
        &self.descriptor
    }
    async fn availability(&self) -> Result<Availability, SourceError> {
        Ok(Adapter::availability(self).await)
    }
    async fn scan(
        &self,
        context: &ScanContext,
        sink: &mut dyn ScanSink,
    ) -> Result<ScanSummary, SourceError> {
        let mut cursor = None;
        let mut seen_cursors = BTreeSet::new();
        let mut seen_ids = BTreeSet::new();
        let mut summary = ScanSummary {
            observations: 0,
            batches: 0,
            completion: ScanCompletion::Complete,
        };
        for _ in 0..50 {
            if context.is_cancelled() {
                return Err(SourceError::ScanFailed {
                    reason: "cancelled".into(),
                });
            }
            let operation = self.call(Request::SourcePage {
                cursor: cursor.clone(),
            });
            tokio::pin!(operation);
            let output = loop {
                tokio::select! {
                    value = &mut operation => break value.map_err(|_| SourceError::ScanFailed { reason: "extension_execution_failed".into() })?,
                    _ = tokio::time::sleep(std::time::Duration::from_millis(25)) => {
                        if context.is_cancelled() { self.service.cancel(&self.manifest.id).await; }
                    }
                }
            };
            if context.is_cancelled() {
                return Err(SourceError::ScanFailed {
                    reason: "cancelled".into(),
                });
            }
            let Output::SourcePage { items, next_cursor } = output else {
                unreachable!("validated response kind")
            };
            if items.iter().any(|i| !seen_ids.insert(i.id.clone())) {
                return Err(SourceError::ScanFailed {
                    reason: "duplicate_extension_observation".into(),
                });
            }
            let observations: Vec<_> = items
                .into_iter()
                .map(|item| ScanObservation {
                    game: SourceGameRef {
                        source_instance_id: self.instance.clone(),
                        source_game_id: item.id,
                    },
                    title: Some(item.title),
                    ownership: OwnershipState::Owned,
                    installations: vec![],
                    identifiers: vec![],
                    reported_playtime_ms: None,
                    reported_last_played_at: None,
                })
                .collect();
            for chunk in observations.chunks(context.max_batch_size().get()) {
                if context.is_cancelled() {
                    return Err(SourceError::ScanFailed {
                        reason: "cancelled".into(),
                    });
                }
                sink.send(context.batch(chunk.to_vec())?).await?;
                summary.observations += chunk.len() as u64;
                summary.batches += 1;
            }
            match next_cursor {
                None => return Ok(summary),
                Some(next) if seen_cursors.insert(next.clone()) => cursor = Some(next),
                Some(_) => {
                    return Err(SourceError::ScanFailed {
                        reason: "extension_cursor_loop".into(),
                    })
                }
            }
        }
        summary.completion = ScanCompletion::Partial {
            reason: "Extension scan reached the 5,000-observation / 50-page limit.".into(),
        };
        Ok(summary)
    }
}
#[async_trait]
impl MetadataProvider for Adapter {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        &self.manifest.name
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Adapter::availability(self).await)
    }
    async fn search(&self, query: &str) -> Result<Vec<MetadataMatch>, ProviderError> {
        if !text(query, 512) {
            return Err(ProviderError::Safe {
                code: "invalid_query",
            });
        }
        let Output::MetadataMatches { items } = self
            .call(Request::MetadataSearch {
                query: query.into(),
            })
            .await?
        else {
            unreachable!("validated response kind")
        };
        Ok(items
            .into_iter()
            .map(|i| MetadataMatch {
                provider_match_id: i.id,
                display_name: i.title,
                ..Default::default()
            })
            .collect())
    }
    async fn fetch(&self, match_id: &str) -> Result<MetadataPatch, ProviderError> {
        if !text(match_id, 128) {
            return Err(ProviderError::Safe {
                code: "invalid_match",
            });
        }
        let Output::MetadataPatch { fields } = self
            .call(Request::MetadataFetch {
                match_id: match_id.into(),
            })
            .await?
        else {
            unreachable!("validated response kind")
        };
        let mut patch = MetadataPatch::default();
        for (field, value) in fields {
            if field == "title" {
                patch.title = match value.as_str() {
                    Some(title) => FieldUpdate::Set(title.into()),
                    None => FieldUpdate::Clear,
                };
            } else {
                patch.fields.insert(
                    field,
                    if value.is_null() {
                        FieldUpdate::Clear
                    } else {
                        FieldUpdate::Set(value.to_string())
                    },
                );
            }
        }
        Ok(patch)
    }
}
#[async_trait]
impl AchievementProvider for Adapter {
    fn id(&self) -> &ProviderId {
        &self.id
    }
    fn display_name(&self) -> &str {
        &self.manifest.name
    }
    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Local
    }
    fn supports(&self, game: &GameIdentity) -> bool {
        self.selected(game).is_some()
    }
    async fn availability(&self) -> Result<Availability, ProviderError> {
        Ok(Adapter::availability(self).await)
    }
    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        let Some(game) = self.selected(game) else {
            return Ok(AchievementFetchResult::Unsupported);
        };
        let Output::Achievements { complete, items } =
            self.call(Request::Achievements { game }).await?
        else {
            unreachable!("validated response kind")
        };
        let achievements = items
            .into_iter()
            .map(|i| Achievement {
                provider_achievement_id: i.id,
                name: i.name,
                unlocked: i.unlocked,
            })
            .collect();
        Ok(if complete {
            AchievementFetchResult::Complete(achievements)
        } else {
            AchievementFetchResult::Incomplete {
                achievements,
                reason: "Extension reported incomplete evidence.".into(),
            }
        })
    }
    async fn refresh(
        &self,
        game: &GameIdentity,
        context: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        let Some(game) = self.selected(game) else {
            return Ok(AchievementRefreshResult::Unsupported);
        };
        if context.is_cancelled() {
            return Err(ProviderError::Safe { code: "cancelled" });
        }
        let operation = self.call(Request::Achievements { game });
        tokio::pin!(operation);
        let output = loop {
            tokio::select! {
                value = &mut operation => break value?,
                _ = tokio::time::sleep(std::time::Duration::from_millis(25)) => { if context.is_cancelled() { self.service.cancel(&self.manifest.id).await; } }
            }
        };
        if context.is_cancelled() {
            return Err(ProviderError::Safe { code: "cancelled" });
        }
        let Output::Achievements { complete, items } = output else {
            unreachable!("validated response kind")
        };
        let snapshot = AchievementSnapshot {
            definitions: items
                .iter()
                .map(|i| AchievementDefinition {
                    id: i.id.clone(),
                    display_name: i.name.clone(),
                    description: i.description.clone(),
                    hidden: false,
                    icon_url: None,
                    icon_locked_url: None,
                    global_percent: None,
                })
                .collect(),
            observations: items
                .into_iter()
                .map(|i| AchievementObservation {
                    id: i.id,
                    state: if i.unlocked {
                        AchievementUnlockState::Unlocked
                    } else {
                        AchievementUnlockState::Locked
                    },
                    unlocked_at: None,
                    progress: None,
                })
                .collect(),
            observed_at: super::service::now(),
        };
        Ok(if complete {
            AchievementRefreshResult::Complete(snapshot)
        } else {
            AchievementRefreshResult::Incomplete {
                snapshot,
                reason: "Extension reported incomplete evidence.".into(),
            }
        })
    }
}
