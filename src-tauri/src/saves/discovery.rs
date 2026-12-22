//! Declarative, host-resolved discovery. Definitions confer no filesystem grants.
use super::{fs, model::*, service::RootInput};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Definition {
    pub version: u32,
    pub id: String,
    pub game_id: Option<String>,
    pub source: Option<SourceIdentity>,
    pub roots: Vec<Template>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceIdentity {
    pub source_type: String,
    pub external_id: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Template {
    pub base: String,
    pub relative: String,
    pub profile: String,
    /// A single wildcard directory component expands to a bounded profile name.
    #[serde(default)]
    pub filters: Filters,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub definition_id: String,
    pub profile: String,
    pub path: PathBuf,
    pub available: bool,
    pub message: String,
    pub filters: Filters,
}
pub trait SaveDiscovery: Send + Sync {
    fn discover(&self, definition: &Definition, data: &Path) -> Result<Vec<Candidate>>;
}
#[async_trait::async_trait]
pub trait SourceSaveDiscovery: Send + Sync {
    async fn discover(
        &self,
        pool: &sqlx::SqlitePool,
        game: &str,
        data: &Path,
    ) -> Result<Vec<Candidate>>;
    /// The save folders of all this source's games at once, to suggest after a scan. A source that can't look
    /// for them suggests nothing.
    async fn suggest(
        &self,
        _pool: &sqlx::SqlitePool,
        _data: &Path,
    ) -> Result<Vec<super::suggestions::Found>> {
        Ok(vec![])
    }
}
pub struct KnownRoots(pub BTreeMap<String, Vec<PathBuf>>);
impl SaveDiscovery for KnownRoots {
    fn discover(&self, d: &Definition, data: &Path) -> Result<Vec<Candidate>> {
        d.validate()?;
        let mut found = vec![];
        for t in &d.roots {
            let bases = self
                .0
                .get(&t.base)
                .ok_or("save_discovery_base_unavailable")?;
            for base in bases {
                let parts: Vec<_> = t.relative.split('/').collect();
                let mut paths = vec![(base.clone(), t.profile.clone())];
                for part in parts {
                    if part == "*" {
                        let mut expanded = vec![];
                        for (path, _) in paths {
                            if !path.exists() {
                                continue;
                            }
                            let _guard = fs::guard(&path)?;
                            let children = std::fs::read_dir(&path)
                                .map_err(|_| "save_discovery_unavailable")?;
                            for (index, child) in children.enumerate() {
                                if index >= 64 {
                                    return Err("save_discovery_profile_limit".into());
                                }
                                let child = child.map_err(|_| "save_discovery_unavailable")?;
                                fs::validate(&child.path())?;
                                if child.path().is_dir() {
                                    let name = child
                                        .file_name()
                                        .into_string()
                                        .map_err(|_| "save_path_encoding")?;
                                    if !valid_relative(&name)
                                        || !crate::extensions::manifest::text(&name, 80)
                                    {
                                        return Err("save_profile_name_invalid".into());
                                    }
                                    expanded.push((child.path(), name));
                                }
                            }
                        }
                        paths = expanded;
                    } else {
                        for (path, _) in &mut paths {
                            path.push(part);
                        }
                    }
                }
                for (path, profile) in paths {
                    let check = fs::approve(&path, data);
                    found.push(Candidate {
                        definition_id: d.id.clone(),
                        profile,
                        path,
                        available: check.is_ok(),
                        message: check.err().unwrap_or(
                            "Exact definition candidate; review and approve before backup.".into(),
                        ),
                        filters: t.filters.clone(),
                    });
                    if found.len() > 128 {
                        return Err("save_discovery_candidate_limit".into());
                    }
                }
            }
        }
        found.sort_by(|a, b| (&a.profile, &a.path).cmp(&(&b.profile, &b.path)));
        Ok(found)
    }
}
impl Definition {
    pub fn parse(json: &str) -> Result<Self> {
        if json.len() > 128 * 1024 {
            return Err("save_definition_limit".into());
        }
        let d: Self = serde_json::from_str(json).map_err(|_| "invalid_save_definition")?;
        d.validate()?;
        Ok(d)
    }
    pub fn validate(&self) -> Result<()> {
        if self.version != 1
            || !crate::extensions::manifest::text(&self.id, 128)
            || self.roots.is_empty()
            || self.roots.len() > 16
            || self.game_id.is_none() == self.source.is_none()
        {
            return Err("invalid_save_definition".into());
        }
        if self
            .game_id
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 512)
            || self.source.as_ref().is_some_and(|s| {
                s.source_type.is_empty()
                    || s.source_type.len() > 80
                    || s.external_id.is_empty()
                    || s.external_id.len() > 512
            })
        {
            return Err("invalid_save_compatibility".into());
        }
        for t in &self.roots {
            if !matches!(
                t.base.as_str(),
                "documents" | "saved_games" | "local" | "roaming" | "local_low" | "installation"
            ) || t.relative.split('/').filter(|p| *p == "*").count() > 1
                || t.relative.starts_with('*')
                || t.relative.split('/').any(|p| p.contains('*') && p != "*")
                || !valid_relative(&t.relative.replace('*', "profile"))
                || !crate::extensions::manifest::text(&t.profile, 80)
            {
                return Err("unsupported_save_template".into());
            }
            t.filters.validate()?;
        }
        Ok(())
    }
    pub fn candidate_inputs(candidates: &[Candidate], profile: &str) -> Result<Vec<RootInput>> {
        let inputs: Vec<_> = candidates
            .iter()
            .filter(|c| c.profile == profile && c.available)
            .map(|c| RootInput {
                path: c.path.clone(),
                filters: c.filters.clone(),
            })
            .collect();
        if inputs.is_empty() || inputs.len() > MAX_ROOTS {
            return Err("save_discovery_selection_empty_or_ambiguous".into());
        }
        Ok(inputs)
    }
}
pub async fn native_bases(pool: &sqlx::SqlitePool, game: &str) -> Result<KnownRoots> {
    let mut bases = known_folders()?;
    let paths:Vec<String>=sqlx::query_scalar("SELECT DISTINCT i.install_path FROM installations i JOIN game_sources gs ON gs.id=i.game_source_id WHERE gs.game_id=? AND i.state='installed' AND i.install_path IS NOT NULL LIMIT 17").bind(game).fetch_all(pool).await.map_err(|_|"save_discovery_database")?;
    if paths.len() > 16 {
        return Err("save_discovery_installation_limit".into());
    }
    bases.insert(
        "installation".into(),
        paths.into_iter().map(PathBuf::from).collect(),
    );
    Ok(KnownRoots(bases))
}
#[cfg(windows)]
fn known_folders() -> Result<BTreeMap<String, Vec<PathBuf>>> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::{System::Com::CoTaskMemFree, UI::Shell::*};
    let mut roots = BTreeMap::new();
    for (name, id) in [
        ("documents", FOLDERID_Documents),
        ("saved_games", FOLDERID_SavedGames),
        ("local", FOLDERID_LocalAppData),
        ("roaming", FOLDERID_RoamingAppData),
        ("local_low", FOLDERID_LocalAppDataLow),
    ] {
        let mut ptr = std::ptr::null_mut();
        if unsafe { SHGetKnownFolderPath(&id, 0, std::ptr::null_mut(), &mut ptr) } >= 0
            && !ptr.is_null()
        {
            let mut len = 0;
            unsafe {
                while len < 32768 && *ptr.add(len) != 0 {
                    len += 1;
                }
                if len < 32768 {
                    roots.insert(
                        name.into(),
                        vec![PathBuf::from(std::ffi::OsString::from_wide(
                            std::slice::from_raw_parts(ptr, len),
                        ))],
                    );
                }
                CoTaskMemFree(ptr.cast());
            }
        }
    }
    Ok(roots)
}
#[cfg(not(windows))]
fn known_folders() -> Result<BTreeMap<String, Vec<PathBuf>>> {
    Err("save_unsupported_os".into())
}
