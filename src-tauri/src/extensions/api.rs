//! Version-one messages contain observations, never database commands or paths.
use super::manifest::{text, Manifest, Permission};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectedGame {
    pub canonical_id: String,
    pub sources: Vec<super::manifest::CompatibleGame>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "operation",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    SourcePage {
        cursor: Option<String>,
    },
    MetadataSearch {
        query: String,
    },
    MetadataFetch {
        match_id: String,
    },
    Achievements {
        game: SelectedGame,
    },
    Event {
        name: String,
        game: Option<SelectedGame>,
    },
    ContextAction {
        action_id: String,
        game: SelectedGame,
    },
}
impl Request {
    pub fn permission(&self) -> Permission {
        match self {
            Self::SourcePage { .. } => Permission::SourceObservations,
            Self::MetadataSearch { .. } | Self::MetadataFetch { .. } => Permission::MetadataPatches,
            Self::Achievements { .. } => Permission::AchievementEvidence,
            Self::Event { .. } => Permission::Events,
            Self::ContextAction { .. } => Permission::ContextActions,
        }
    }
    pub fn reveals_selection(&self) -> bool {
        matches!(
            self,
            Self::MetadataSearch { .. }
                | Self::MetadataFetch { .. }
                | Self::Achievements { .. }
                | Self::Event { game: Some(_), .. }
                | Self::ContextAction { .. }
        )
    }
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Item {
    pub id: String,
    pub title: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Evidence {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub unlocked: bool,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Output {
    SourcePage {
        items: Vec<Item>,
        next_cursor: Option<String>,
    },
    MetadataMatches {
        items: Vec<Item>,
    },
    MetadataPatch {
        fields: BTreeMap<String, Value>,
    },
    Achievements {
        complete: bool,
        items: Vec<Evidence>,
    },
    EventAck,
    ActionResult {
        message: String,
    },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Response {
    pub result: Output,
    pub settings: Option<BTreeMap<String, String>>,
}
impl Response {
    pub fn validate(&self, request: &Request, manifest: &Manifest) -> Result<(), String> {
        let invalid = || "invalid_provider_output".to_owned();
        if let Some(settings) = &self.settings {
            if !manifest.permissions.contains(&Permission::Storage) {
                return Err(invalid());
            }
            manifest
                .validate_settings(settings)
                .map_err(|_| invalid())?;
        }
        let items_valid = |items: &[Item]| {
            let ids: BTreeSet<_> = items.iter().map(|i| &i.id).collect();
            items.len() <= 100
                && ids.len() == items.len()
                && items
                    .iter()
                    .all(|i| text(&i.id, 128) && text(&i.title, 512))
        };
        let valid = match (request, &self.result) {
            (Request::SourcePage { .. }, Output::SourcePage { items, next_cursor }) => {
                items_valid(items) && next_cursor.as_ref().is_none_or(|c| text(c, 128))
            }
            (Request::MetadataSearch { .. }, Output::MetadataMatches { items }) => {
                items_valid(items)
            }
            (Request::MetadataFetch { .. }, Output::MetadataPatch { fields }) => {
                fields.len() <= 12
                    && fields.iter().all(|(key, value)| {
                        if key == "title" {
                            return value.is_null() || value.as_str().is_some_and(|v| text(v, 512));
                        }
                        let raw = value.to_string();
                        crate::domain::metadata::validate_field(
                            key,
                            if value.is_null() { None } else { Some(&raw) },
                        )
                        .is_ok()
                    })
            }
            (Request::Achievements { .. }, Output::Achievements { items, .. }) => {
                let ids: BTreeSet<_> = items.iter().map(|i| &i.id).collect();
                items.len() <= 100
                    && ids.len() == items.len()
                    && items.iter().all(|i| {
                        text(&i.id, 128)
                            && text(&i.name, 256)
                            && i.description.as_ref().is_none_or(|s| text(s, 2048))
                    })
            }
            (Request::Event { .. }, Output::EventAck) => true,
            (Request::ContextAction { action_id, .. }, Output::ActionResult { message }) => {
                manifest.actions.contains_key(action_id) && text(message, 512)
            }
            _ => false,
        };
        if valid {
            Ok(())
        } else {
            Err(invalid())
        }
    }
}
