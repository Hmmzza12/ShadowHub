use super::{reader::ApprovedFile, rules::Pack};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, Transaction};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackRow {
    pub id: String,
    pub current_version: i64,
    pub removed: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VersionRow {
    pub pack_id: String,
    pub version: i64,
    pub content_json: String,
    pub installed_at: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub id: String,
    pub pack_id: String,
    pub game_id: String,
    pub profile: String,
    pub enabled: bool,
    pub grants_json: String,
    pub generation: i64,
    pub status: String,
    pub last_evaluated_at: Option<i64>,
    pub custom: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Audit {
    pub id: String,
    pub binding_id: String,
    pub achievement_id: String,
    pub pack_version: i64,
    pub rule_version: i64,
    pub evidence_hash: String,
    pub summary: String,
    pub observed_at: i64,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub packs: Vec<PackRow>,
    pub versions: Vec<VersionRow>,
    pub bindings: Vec<Binding>,
    pub audit: Vec<Audit>,
}
impl Snapshot {
    pub async fn export(tx: &mut Transaction<'_, Sqlite>) -> Result<Self, sqlx::Error> {
        Ok(Self {
            packs: sqlx::query_as("SELECT * FROM local_packs ORDER BY id")
                .fetch_all(&mut **tx)
                .await?,
            versions: sqlx::query_as("SELECT * FROM local_pack_versions ORDER BY pack_id,version")
                .fetch_all(&mut **tx)
                .await?,
            bindings: sqlx::query_as("SELECT * FROM local_bindings ORDER BY id")
                .fetch_all(&mut **tx)
                .await?,
            audit: sqlx::query_as("SELECT * FROM local_unlock_audit ORDER BY id")
                .fetch_all(&mut **tx)
                .await?,
        })
    }
    pub fn validate(
        &self,
        games: &BTreeSet<&str>,
        providers: &BTreeSet<&str>,
    ) -> Result<(), String> {
        if self.packs.len() > 128
            || self.versions.len() > 2048
            || self.bindings.len() > 256
            || self.audit.len() > 256000
        {
            return Err("local_snapshot_limit".into());
        }
        let mut versions = BTreeMap::new();
        for row in &self.versions {
            let pack = Pack::parse(row.content_json.as_bytes())?;
            if pack.id != row.pack_id
                || i64::from(pack.version) != row.version
                || row.installed_at < 0
                || versions
                    .insert((row.pack_id.as_str(), row.version), pack)
                    .is_some()
            {
                return Err("invalid_pack_history".into());
            }
        }
        let mut packs = BTreeMap::new();
        for row in &self.packs {
            if !versions.contains_key(&(row.id.as_str(), row.current_version))
                || packs.insert(row.id.as_str(), row).is_some()
            {
                return Err("invalid_current_pack".into());
            }
        }
        if self
            .versions
            .iter()
            .any(|v| !packs.contains_key(v.pack_id.as_str()))
        {
            return Err("orphan_pack_version".into());
        }
        let mut bindings = BTreeSet::new();
        let mut scopes = BTreeSet::new();
        for row in &self.bindings {
            if !row.id.starts_with("local-binding-")
                || !providers.contains(row.id.as_str())
                || !games.contains(row.game_id.as_str())
                || !packs.contains_key(row.pack_id.as_str())
                || !bindings.insert(row.id.as_str())
                || !scopes.insert((&row.pack_id, &row.game_id, &row.profile))
                || !crate::extensions::manifest::text(&row.profile, 80)
                || row.generation < 1
                || row.grants_json.len() > 140000
                || !crate::extensions::manifest::text(&row.status, 80)
                || (row.custom && !row.pack_id.starts_with("local-pack-custom-"))
                || row.last_evaluated_at.is_some_and(|t| t < 0)
            {
                return Err("invalid_local_binding".into());
            }
            let _: BTreeMap<String, ApprovedFile> =
                serde_json::from_str(&row.grants_json).map_err(|_| "invalid_local_grants")?;
        }
        let mut audit_ids = BTreeSet::new();
        let mut audit_keys = BTreeSet::new();
        for row in &self.audit {
            let rule = self
                .bindings
                .iter()
                .find(|b| b.id == row.binding_id)
                .and_then(|b| versions.get(&(b.pack_id.as_str(), row.pack_version)))
                .and_then(|p| p.rules.iter().find(|r| r.id == row.achievement_id));
            if !bindings.contains(row.binding_id.as_str())
                || !audit_ids.insert(&row.id)
                || !audit_keys.insert((&row.binding_id, &row.achievement_id))
                || rule.is_none_or(|r| i64::from(r.version) != row.rule_version)
                || !crate::extensions::manifest::text(&row.summary, 1024)
                || row.evidence_hash.len() != 64
                || !row.evidence_hash.bytes().all(|c| c.is_ascii_hexdigit())
                || row.observed_at < 0
            {
                return Err("invalid_local_audit".into());
            }
        }
        Ok(())
    }
    pub async fn clear(tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
        for sql in [
            "DELETE FROM local_unlock_audit",
            "DELETE FROM local_evaluation_state",
            "DELETE FROM local_bindings",
            "DELETE FROM local_pack_versions",
            "DELETE FROM local_packs",
        ] {
            sqlx::query(sql).execute(&mut **tx).await?;
        }
        Ok(())
    }
    pub async fn insert(&self, tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
        for r in &self.packs {
            sqlx::query("INSERT INTO local_packs VALUES(?,?,?)")
                .bind(&r.id)
                .bind(r.current_version)
                .bind(r.removed)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.versions {
            sqlx::query("INSERT INTO local_pack_versions VALUES(?,?,?,?)")
                .bind(&r.pack_id)
                .bind(r.version)
                .bind(&r.content_json)
                .bind(r.installed_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.bindings {
            // Restored paths/approval and stable-read checkpoints are NEVER trusted.
            sqlx::query("INSERT INTO local_bindings VALUES(?,?,?,?,0,'{}',1,'restored',?,?)")
                .bind(&r.id)
                .bind(&r.pack_id)
                .bind(&r.game_id)
                .bind(&r.profile)
                .bind(r.last_evaluated_at)
                .bind(r.custom)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.audit {
            sqlx::query("INSERT INTO local_unlock_audit VALUES(?,?,?,?,?,?,?,?)")
                .bind(&r.id)
                .bind(&r.binding_id)
                .bind(&r.achievement_id)
                .bind(r.pack_version)
                .bind(r.rule_version)
                .bind(&r.evidence_hash)
                .bind(&r.summary)
                .bind(r.observed_at)
                .execute(&mut **tx)
                .await?;
        }
        Ok(())
    }
}
