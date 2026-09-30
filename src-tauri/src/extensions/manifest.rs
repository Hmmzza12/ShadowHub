use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_PACKAGE: usize = 512 * 1024;
pub const MAX_WASM: usize = 256 * 1024;
pub const MAX_EXTENSIONS: usize = 32;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    LibrarySource,
    MetadataProvider,
    AchievementProvider,
    Events,
    ContextActions,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    SourceObservations,
    MetadataPatches,
    AchievementEvidence,
    SelectedGame,
    Storage,
    Events,
    ContextActions,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompatibleGame {
    pub source_instance_id: String,
    pub external_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub description: String,
    pub api_version: u32,
    pub runtime: String,
    pub entrypoint: String,
    pub capabilities: BTreeSet<Capability>,
    pub permissions: BTreeSet<Permission>,
    #[serde(default)]
    pub platforms: Vec<String>,
    #[serde(default)]
    pub compatible_games: Vec<CompatibleGame>,
    /// v1 configuration is a map of non-secret string keys to human labels.
    #[serde(default)]
    pub configuration: BTreeMap<String, String>,
    /// Neutral built-in icon identifiers only, never a guest path or URL.
    #[serde(default)]
    pub icon: Option<String>,
    /// Bounded plain-text game-menu actions; never arbitrary frontend code.
    #[serde(default)]
    pub actions: BTreeMap<String, String>,
}

pub fn safe_id(value: &str) -> bool {
    (3..=80).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && value.as_bytes()[0].is_ascii_lowercase()
}
pub fn text(value: &str, maximum: usize) -> bool {
    !value.trim().is_empty() && value.len() <= maximum && !value.chars().any(char::is_control)
}
impl Capability {
    pub fn permission(&self) -> Permission {
        match self {
            Self::LibrarySource => Permission::SourceObservations,
            Self::MetadataProvider => Permission::MetadataPatches,
            Self::AchievementProvider => Permission::AchievementEvidence,
            Self::Events => Permission::Events,
            Self::ContextActions => Permission::ContextActions,
        }
    }
}
impl Manifest {
    pub fn validate(&self) -> Result<(), String> {
        if !safe_id(&self.id)
            || !self.id.starts_with("ext-")
            || !text(&self.name, 100)
            || !text(&self.author, 160)
            || !text(&self.description, 2048)
            || self.version.split('.').count() != 3
            || !self
                .version
                .split('.')
                .all(|n| !n.is_empty() && n.len() <= 6 && n.bytes().all(|b| b.is_ascii_digit()))
            || self.api_version != 1
            || self.runtime != "wasm32-v1"
            || self.entrypoint != "extension.wasm"
            || self.capabilities.is_empty()
            || self.platforms.len() > 1
            || self.platforms.iter().any(|p| p != "windows")
            || self
                .icon
                .as_deref()
                .is_some_and(|i| !matches!(i, "puzzle" | "library" | "metadata" | "achievement"))
        {
            return Err("Invalid or incompatible extension manifest.".into());
        }
        if self
            .capabilities
            .iter()
            .any(|c| !self.permissions.contains(&c.permission()))
            || self.permissions.iter().any(|p| {
                !matches!(p, Permission::SelectedGame | Permission::Storage)
                    && !self.capabilities.iter().any(|c| c.permission() == *p)
            })
            || ((self.capabilities.contains(&Capability::AchievementProvider)
                || self.capabilities.contains(&Capability::MetadataProvider)
                || self.capabilities.contains(&Capability::ContextActions))
                && !self.permissions.contains(&Permission::SelectedGame))
        {
            return Err("Capabilities and requested permissions do not agree.".into());
        }
        if self.compatible_games.len() > 128
            || self.actions.len() > 4
            || self
                .actions
                .iter()
                .any(|(id, label)| !safe_id(id) || !text(label, 80))
            || (self.capabilities.contains(&Capability::ContextActions)
                && (self.actions.is_empty() || self.compatible_games.is_empty()))
            || (!self.capabilities.contains(&Capability::ContextActions)
                && !self.actions.is_empty())
            || self
                .compatible_games
                .iter()
                .any(|g| !text(&g.source_instance_id, 128) || !text(&g.external_id, 256))
            || (self.capabilities.contains(&Capability::AchievementProvider)
                && self.compatible_games.is_empty())
            || self.configuration.len() > 16
            || self.configuration.iter().any(|(k, v)| {
                !safe_id(k)
                    || !text(v, 120)
                    || ["secret", "password", "token", "credential", "api-key"]
                        .iter()
                        .any(|part| k.contains(part))
            })
        {
            return Err("Invalid compatibility or non-secret configuration schema.".into());
        }
        Ok(())
    }
    pub fn validate_settings(&self, settings: &BTreeMap<String, String>) -> Result<(), String> {
        if settings.len() > 16
            || settings.iter().any(|(k, v)| {
                !self.configuration.contains_key(k)
                    || v.len() > 1024
                    || v.chars().any(char::is_control)
            })
        {
            return Err(
                "Settings must match the non-secret extension configuration schema.".into(),
            );
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Package {
    pub format_version: u32,
    pub manifest: Manifest,
    pub wasm_base64: String,
}
impl Package {
    pub fn parse(bytes: &[u8]) -> Result<(Self, Vec<u8>, String), String> {
        if bytes.len() > MAX_PACKAGE {
            return Err("Package exceeds 512 KiB.".into());
        }
        let package: Self = serde_json::from_slice(bytes).map_err(|_| {
            "Expected a .shadowext JSON package, not an archive or native executable."
        })?;
        package.manifest.validate()?;
        if package.format_version != 1 {
            return Err("Unsupported package version.".into());
        }
        let wasm = STANDARD
            .decode(&package.wasm_base64)
            .map_err(|_| "Invalid module encoding.")?;
        if wasm.len() > MAX_WASM || !wasm.starts_with(b"\0asm\x01\0\0\0") {
            return Err("Expected bounded WebAssembly v1 binary.".into());
        }
        let hash = format!("{:x}", Sha256::digest(bytes));
        Ok((package, wasm, hash))
    }
}
