use std::time::{SystemTime, SystemTimeError, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use thiserror::Error;

use super::Database;

pub const SNAPSHOT_FORMAT: &str = "shadow-hub-library";
pub const SNAPSHOT_FORMAT_VERSION: u32 = 11;

#[derive(Clone)]
pub struct SnapshotStore {
    pool: SqlitePool,
}

impl SnapshotStore {
    pub fn new(database: &Database) -> Self {
        Self {
            pool: database.pool().clone(),
        }
    }

    pub async fn export(&self) -> Result<LibrarySnapshot, SnapshotPersistenceError> {
        let mut transaction = self.pool.begin().await?;
        let (dataset_id, library_revision, created_at, updated_at) =
            sqlx::query_as::<_, (String, i64, i64, i64)>(
                "SELECT dataset_id, library_revision, created_at, updated_at \
                 FROM library_meta WHERE singleton = 1",
            )
            .fetch_one(&mut *transaction)
            .await?;
        let schema_version = sqlx::query_scalar::<_, i64>(
            "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = TRUE",
        )
        .fetch_one(&mut *transaction)
        .await?;

        let sources = sqlx::query_as::<_, SourceInstanceSnapshot>(
            "SELECT id, source_type_id, display_name, enabled, created_at, updated_at \
             FROM source_instances ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let games = sqlx::query_as::<_, GameSnapshot>(
            "SELECT id, title, title_sort, created_at, updated_at FROM games ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let game_sources = sqlx::query_as::<_, GameSourceSnapshot>(
            "SELECT id, game_id, source_instance_id, external_id, ownership_status, \
                    first_seen_at, last_seen_at, reported_title, matching_key \
             FROM game_sources ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let installations = sqlx::query_as::<_, InstallationSnapshot>(
            "SELECT id, game_source_id, location_key, state, install_path, \
                    discovered_at, updated_at \
             FROM installations ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let field_provenance = sqlx::query_as::<_, FieldProvenanceSnapshot>(
            "SELECT game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at \
             FROM field_provenance ORDER BY game_id, field_name",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let play_sessions = sqlx::query_as::<_, PlaySessionSnapshot>(
            "SELECT id, game_id, started_at, ended_at, created_at \
             FROM play_sessions ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let identifiers = sqlx::query_as::<_, IdentifierSnapshot>(
            "SELECT * FROM source_identifiers ORDER BY game_source_id,namespace,value",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let decisions = sqlx::query_as::<_, DecisionSnapshot>(
            "SELECT * FROM association_decisions ORDER BY left_id,right_id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let preserved_fields = sqlx::query_as::<_, PreservedFieldSnapshot>(
            "SELECT * FROM merge_preserved_fields ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let scan_paths = sqlx::query_as::<_, ScanPathSnapshot>(
            "SELECT * FROM source_scan_paths ORDER BY source_instance_id,path",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let manual_games = sqlx::query_as::<_, ManualGameSnapshot>(
            "SELECT program, title, created_at FROM manual_games ORDER BY program",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let removed_games = sqlx::query_as::<_, RemovedGameSnapshot>(
            "SELECT game_id, removed_at FROM removed_games ORDER BY game_id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let preferred_sources = sqlx::query_as::<_, PreferredSourceSnapshot>(
            "SELECT * FROM preferred_game_sources ORDER BY game_id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let tracking = sqlx::query_as::<_, super::playtime::SessionTracking>(
            "SELECT * FROM session_tracking ORDER BY session_id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let reported_playtime = sqlx::query_as::<_, super::playtime::ReportedPlaytime>(
            "SELECT * FROM reported_playtime ORDER BY game_source_id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let corrections = sqlx::query_as::<_, super::playtime::PlaytimeCorrection>(
            "SELECT * FROM playtime_corrections ORDER BY created_at,id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let metadata = super::metadata_snapshot::MetadataSnapshot::export(&mut transaction).await?;
        let achievements =
            super::achievement_snapshot::AchievementSnapshot::export(&mut transaction).await?;
        let emulation =
            super::emulation_snapshot::EmulationSnapshot::export(&mut transaction).await?;
        let presentation = sqlx::query_as::<_, PresentationSettingsSnapshot>(
            "SELECT theme_id, library_layout, tile_size, reduce_motion, updated_at \
             FROM presentation_settings WHERE singleton = 1",
        )
        .fetch_one(&mut *transaction)
        .await?;
        let couch = sqlx::query_as::<_, crate::application::couch_settings::CouchSettings>(
            "SELECT startup_fullscreen,deadzone,bindings_json,allow_unmapped,tv_layout,tv_library_style,rumble,tv_top_bar,tv_landscape_focus,open_on_connect,background_trailers FROM couch_settings WHERE singleton=1"
        ).fetch_one(&mut *transaction).await?;
        let ui = crate::application::ui_preferences::UiPreferences::read(&mut transaction).await?;
        let extensions = sqlx::query_as::<_, crate::extensions::service::ExtensionRecord>(
            "SELECT * FROM extension_settings ORDER BY id",
        )
        .fetch_all(&mut *transaction)
        .await?;
        let local_achievements =
            crate::local_achievements::store::Snapshot::export(&mut transaction).await?;
        let saves = crate::saves::store::Export::export(&mut transaction).await?;
        transaction.commit().await?;

        Ok(LibrarySnapshot {
            saves,
            local_achievements,
            extensions,
            couch,
            ui,
            achievements,
            metadata,
            emulation,
            presentation,
            format: SNAPSHOT_FORMAT.to_owned(),
            format_version: SNAPSHOT_FORMAT_VERSION,
            exported_at: unix_milliseconds()?,
            dataset: DatasetSnapshot {
                id: dataset_id,
                schema_version,
                library_revision,
                created_at,
                updated_at,
            },
            sources,
            games,
            game_sources,
            installations,
            field_provenance,
            play_sessions,
            identifiers,
            decisions,
            preserved_fields,
            scan_paths,
            manual_games,
            removed_games,
            preferred_sources,
            tracking,
            reported_playtime,
            corrections,
        })
    }

    pub async fn replace_with(
        &self,
        snapshot: &LibrarySnapshot,
    ) -> Result<(), SnapshotPersistenceError> {
        let mut transaction = self.pool.begin().await?;
        crate::local_achievements::store::Snapshot::clear(&mut transaction).await?;
        // Cloud authentication/device identities are not portable library data.
        // A replacement dataset must explicitly authenticate and bind roots again.
        for statement in [
            "DELETE FROM cloud_imports",
            "DELETE FROM cloud_jobs",
            "DELETE FROM cloud_bindings",
            "DELETE FROM cloud_account",
            // A replaced library joins sync again only through a new first sync.
            "DELETE FROM game_sync_keys",
            "DELETE FROM library_sync_games",
            "UPDATE library_sync_state SET enabled=0,remote_profile_id=NULL,remote_head=NULL,base_json=NULL,first_sync_done=0,settings_choice=NULL,undo_json=NULL,undo_until=NULL,pending_review=0,last_sync=NULL,error_code=NULL",
        ] {
            sqlx::query(statement).execute(&mut *transaction).await?;
        }
        crate::saves::store::Export::clear(&mut transaction).await?;
        sqlx::query("DELETE FROM extension_settings")
            .execute(&mut *transaction)
            .await?;
        for extension in &snapshot.extensions {
            // Executable bytes and permissions never become trusted by restore.
            sqlx::query("INSERT INTO extension_settings(id,manifest_json,package_hash,enabled,grants_json,settings_json,generation,failures,status,error_code,updated_at) VALUES(?,?,?,0,'[]',?,1,0,'restored',NULL,?)")
                .bind(&extension.id).bind(&extension.manifest_json).bind(&extension.package_hash)
                .bind(&extension.settings_json).bind(extension.updated_at).execute(&mut *transaction).await?;
        }
        super::achievement_snapshot::AchievementSnapshot::clear(&mut transaction).await?;
        super::metadata_snapshot::MetadataSnapshot::clear(&mut transaction).await?;
        super::emulation_snapshot::EmulationSnapshot::clear(&mut transaction).await?;
        for statement in [
            "DELETE FROM session_tracking",
            "DELETE FROM reported_playtime",
            "DELETE FROM playtime_corrections WHERE reverses_id IS NOT NULL",
            "DELETE FROM playtime_corrections",
            "DELETE FROM preferred_game_sources",
            "DELETE FROM source_scan_paths",
            "DELETE FROM manual_games",
            "DELETE FROM removed_games",
            "DELETE FROM merge_preserved_fields",
            "DELETE FROM association_decisions",
            "DELETE FROM source_identifiers",
            "DELETE FROM scan_runs",
            "DELETE FROM play_sessions",
            "DELETE FROM field_provenance",
            "DELETE FROM installations",
            "DELETE FROM game_sources",
            "DELETE FROM games",
            "DELETE FROM source_instances",
            "DELETE FROM library_meta",
        ] {
            sqlx::query(statement).execute(&mut *transaction).await?;
        }

        sqlx::query(
            "INSERT INTO library_meta \
             (singleton, dataset_id, library_revision, created_at, updated_at) \
             VALUES (1, ?, ?, ?, ?)",
        )
        .bind(&snapshot.dataset.id)
        .bind(snapshot.dataset.library_revision)
        .bind(snapshot.dataset.created_at)
        .bind(snapshot.dataset.updated_at)
        .execute(&mut *transaction)
        .await?;

        for source in &snapshot.sources {
            sqlx::query(
                "INSERT INTO source_instances \
                 (id, source_type_id, display_name, enabled, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&source.id)
            .bind(&source.source_type_id)
            .bind(&source.display_name)
            .bind(source.enabled)
            .bind(source.created_at)
            .bind(source.updated_at)
            .execute(&mut *transaction)
            .await?;
        }
        snapshot.emulation.insert(&mut transaction).await?;
        for game in &snapshot.games {
            sqlx::query(
                "INSERT INTO games (id, title, title_sort, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(&game.id)
            .bind(&game.title)
            .bind(&game.title_sort)
            .bind(game.created_at)
            .bind(game.updated_at)
            .execute(&mut *transaction)
            .await?;
        }
        for association in &snapshot.game_sources {
            sqlx::query(
                "INSERT INTO game_sources \
                 (id, game_id, source_instance_id, external_id, ownership_status, \
                  first_seen_at, last_seen_at, reported_title, matching_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&association.id)
            .bind(&association.game_id)
            .bind(&association.source_instance_id)
            .bind(&association.external_id)
            .bind(&association.ownership_status)
            .bind(association.first_seen_at)
            .bind(association.last_seen_at)
            .bind(&association.reported_title)
            .bind(&association.matching_key)
            .execute(&mut *transaction)
            .await?;
        }
        for installation in &snapshot.installations {
            sqlx::query(
                "INSERT INTO installations \
                 (id, game_source_id, location_key, state, install_path, discovered_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&installation.id)
            .bind(&installation.game_source_id)
            .bind(&installation.location_key)
            .bind(&installation.state)
            .bind(&installation.install_path)
            .bind(installation.discovered_at)
            .bind(installation.updated_at)
            .execute(&mut *transaction)
            .await?;
        }
        for provenance in &snapshot.field_provenance {
            sqlx::query(
                "INSERT INTO field_provenance \
                 (game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&provenance.game_id)
            .bind(&provenance.field_name)
            .bind(&provenance.provenance_kind)
            .bind(&provenance.game_source_id)
            .bind(&provenance.provider_id)
            .bind(provenance.updated_at)
            .execute(&mut *transaction)
            .await?;
        }
        for session in &snapshot.play_sessions {
            sqlx::query(
                "INSERT INTO play_sessions (id, game_id, started_at, ended_at, created_at) \
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(&session.id)
            .bind(&session.game_id)
            .bind(session.started_at)
            .bind(session.ended_at)
            .bind(session.created_at)
            .execute(&mut *transaction)
            .await?;
        }
        for item in &snapshot.identifiers {
            sqlx::query("INSERT INTO source_identifiers VALUES(?,?,?)")
                .bind(&item.game_source_id)
                .bind(&item.namespace)
                .bind(&item.value)
                .execute(&mut *transaction)
                .await?;
        }
        for item in &snapshot.decisions {
            sqlx::query("INSERT INTO association_decisions VALUES(?,?,?,?,?,?)")
                .bind(&item.left_id)
                .bind(&item.right_id)
                .bind(&item.decision)
                .bind(&item.origin)
                .bind(&item.reason)
                .bind(item.decided_at)
                .execute(&mut *transaction)
                .await?;
        }
        for item in &snapshot.preserved_fields {
            sqlx::query("INSERT INTO merge_preserved_fields VALUES(?,?,?,?,?,?,?,?,?)")
                .bind(&item.id)
                .bind(&item.original_game_id)
                .bind(&item.retained_game_id)
                .bind(&item.field_name)
                .bind(&item.value)
                .bind(&item.provenance_kind)
                .bind(&item.game_source_id)
                .bind(&item.provider_id)
                .bind(item.preserved_at)
                .execute(&mut *transaction)
                .await?;
        }
        for item in &snapshot.scan_paths {
            sqlx::query("INSERT INTO source_scan_paths VALUES(?,?)")
                .bind(&item.source_instance_id)
                .bind(&item.path)
                .execute(&mut *transaction)
                .await?;
        }
        for item in &snapshot.removed_games {
            sqlx::query("INSERT INTO removed_games(game_id,removed_at) VALUES(?,?)")
                .bind(&item.game_id)
                .bind(item.removed_at)
                .execute(&mut *transaction)
                .await?;
        }
        for item in &snapshot.manual_games {
            sqlx::query("INSERT INTO manual_games(program,title,created_at) VALUES(?,?,?)")
                .bind(&item.program)
                .bind(&item.title)
                .bind(item.created_at)
                .execute(&mut *transaction)
                .await?;
        }
        for item in &snapshot.preferred_sources {
            sqlx::query("INSERT INTO preferred_game_sources VALUES(?,?)")
                .bind(&item.game_id)
                .bind(&item.game_source_id)
                .execute(&mut *transaction)
                .await?;
        }
        for t in &snapshot.tracking {
            sqlx::query("INSERT INTO session_tracking VALUES(?,?,?,?,?)")
                .bind(&t.session_id)
                .bind(&t.game_source_id)
                .bind(&t.state)
                .bind(t.last_observed_at)
                .bind(&t.end_reason)
                .execute(&mut *transaction)
                .await?;
        }
        for t in &snapshot.reported_playtime {
            sqlx::query("INSERT INTO reported_playtime(game_source_id,reported_ms,observed_at,provenance,last_played_at) VALUES(?,?,?,?,?)")
                .bind(&t.game_source_id)
                .bind(t.reported_ms)
                .bind(t.observed_at)
                .bind(&t.provenance)
                .bind(t.last_played_at)
                .execute(&mut *transaction)
                .await?;
        }
        // Insert originals first; reversals reference them regardless of supplied order.
        for t in snapshot
            .corrections
            .iter()
            .filter(|t| t.reverses_id.is_none())
            .chain(
                snapshot
                    .corrections
                    .iter()
                    .filter(|t| t.reverses_id.is_some()),
            )
        {
            sqlx::query("INSERT INTO playtime_corrections VALUES(?,?,?,?,?,?)")
                .bind(&t.id)
                .bind(&t.game_id)
                .bind(t.delta_ms)
                .bind(&t.reason)
                .bind(t.created_at)
                .bind(&t.reverses_id)
                .execute(&mut *transaction)
                .await?;
        }
        snapshot.metadata.insert(&mut transaction).await?;
        snapshot.achievements.insert(&mut transaction).await?;
        snapshot.local_achievements.insert(&mut transaction).await?;
        snapshot.saves.insert(&mut transaction).await?;
        sqlx::query(
            "INSERT INTO presentation_settings \
             (singleton, theme_id, library_layout, tile_size, reduce_motion, updated_at) \
             VALUES (1, ?, ?, ?, ?, ?) \
             ON CONFLICT(singleton) DO UPDATE SET \
             theme_id=excluded.theme_id, library_layout=excluded.library_layout, \
             tile_size=excluded.tile_size, reduce_motion=excluded.reduce_motion, \
             updated_at=excluded.updated_at",
        )
        .bind(&snapshot.presentation.theme_id)
        .bind(&snapshot.presentation.library_layout)
        .bind(snapshot.presentation.tile_size)
        .bind(snapshot.presentation.reduce_motion)
        .bind(snapshot.presentation.updated_at)
        .execute(&mut *transaction)
        .await?;
        sqlx::query("UPDATE couch_settings SET startup_fullscreen=?,deadzone=?,bindings_json=?,allow_unmapped=?,tv_layout=?,tv_library_style=?,rumble=?,tv_top_bar=?,tv_landscape_focus=?,open_on_connect=?,background_trailers=? WHERE singleton=1")
            .bind(snapshot.couch.startup_fullscreen).bind(snapshot.couch.deadzone)
            .bind(&snapshot.couch.bindings_json).bind(snapshot.couch.allow_unmapped)
            .bind(&snapshot.couch.tv_layout).bind(&snapshot.couch.tv_library_style).bind(snapshot.couch.rumble)
            .bind(&snapshot.couch.tv_top_bar).bind(snapshot.couch.tv_landscape_focus)
            .bind(snapshot.couch.open_on_connect).bind(snapshot.couch.background_trailers)
            .execute(&mut *transaction).await?;
        snapshot
            .ui
            .write(&mut transaction)
            .await
            .map_err(sqlx::Error::Protocol)?;
        transaction.commit().await?;
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LibrarySnapshot {
    #[serde(default)]
    pub saves: crate::saves::store::Export,
    #[serde(default)]
    pub local_achievements: crate::local_achievements::store::Snapshot,
    #[serde(default)]
    pub extensions: Vec<crate::extensions::service::ExtensionRecord>,
    #[serde(default)]
    pub couch: crate::application::couch_settings::CouchSettings,
    /// This PC's interface preferences (5.7); older snapshots restore the defaults.
    #[serde(default)]
    pub ui: crate::application::ui_preferences::UiPreferences,
    #[serde(default)]
    pub achievements: super::achievement_snapshot::AchievementSnapshot,
    #[serde(default)]
    pub metadata: super::metadata_snapshot::MetadataSnapshot,
    #[serde(default)]
    pub emulation: super::emulation_snapshot::EmulationSnapshot,
    #[serde(default)]
    pub presentation: PresentationSettingsSnapshot,
    pub format: String,
    pub format_version: u32,
    pub exported_at: i64,
    pub dataset: DatasetSnapshot,
    pub sources: Vec<SourceInstanceSnapshot>,
    pub games: Vec<GameSnapshot>,
    pub game_sources: Vec<GameSourceSnapshot>,
    pub installations: Vec<InstallationSnapshot>,
    pub field_provenance: Vec<FieldProvenanceSnapshot>,
    pub play_sessions: Vec<PlaySessionSnapshot>,
    #[serde(default)]
    pub identifiers: Vec<IdentifierSnapshot>,
    #[serde(default)]
    pub decisions: Vec<DecisionSnapshot>,
    #[serde(default)]
    pub preserved_fields: Vec<PreservedFieldSnapshot>,
    #[serde(default)]
    pub scan_paths: Vec<ScanPathSnapshot>,
    /// Games added by the user (0023); older snapshots have none.
    #[serde(default)]
    pub manual_games: Vec<ManualGameSnapshot>,
    /// Games removed from the library (5.7); older snapshots have none.
    #[serde(default)]
    pub removed_games: Vec<RemovedGameSnapshot>,
    #[serde(default)]
    pub preferred_sources: Vec<PreferredSourceSnapshot>,
    #[serde(default)]
    pub tracking: Vec<super::playtime::SessionTracking>,
    #[serde(default)]
    pub reported_playtime: Vec<super::playtime::ReportedPlaytime>,
    #[serde(default)]
    pub corrections: Vec<super::playtime::PlaytimeCorrection>,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresentationSettingsSnapshot {
    pub theme_id: String,
    pub library_layout: String,
    pub tile_size: i64,
    pub reduce_motion: bool,
    pub updated_at: i64,
}

impl Default for PresentationSettingsSnapshot {
    fn default() -> Self {
        Self {
            theme_id: "obsidian".into(),
            library_layout: "cover_grid".into(),
            tile_size: 180,
            reduce_motion: false,
            updated_at: 0,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatasetSnapshot {
    pub id: String,
    pub schema_version: i64,
    pub library_revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceInstanceSnapshot {
    pub id: String,
    pub source_type_id: String,
    pub display_name: String,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameSnapshot {
    pub id: String,
    pub title: String,
    pub title_sort: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameSourceSnapshot {
    pub id: String,
    pub game_id: String,
    pub source_instance_id: String,
    pub external_id: String,
    pub ownership_status: String,
    pub first_seen_at: i64,
    pub last_seen_at: i64,
    #[serde(default)]
    pub reported_title: Option<String>,
    #[serde(default)]
    pub matching_key: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdentifierSnapshot {
    pub game_source_id: String,
    pub namespace: String,
    pub value: String,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DecisionSnapshot {
    pub left_id: String,
    pub right_id: String,
    pub decision: String,
    pub origin: String,
    pub reason: String,
    pub decided_at: i64,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreservedFieldSnapshot {
    pub id: String,
    pub original_game_id: String,
    pub retained_game_id: String,
    pub field_name: String,
    pub value: String,
    pub provenance_kind: String,
    pub game_source_id: Option<String>,
    pub provider_id: Option<String>,
    pub preserved_at: i64,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScanPathSnapshot {
    pub source_instance_id: String,
    pub path: String,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemovedGameSnapshot {
    pub game_id: String,
    pub removed_at: i64,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManualGameSnapshot {
    pub program: String,
    pub title: String,
    pub created_at: i64,
}
#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreferredSourceSnapshot {
    pub game_id: String,
    pub game_source_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallationSnapshot {
    pub id: String,
    pub game_source_id: String,
    pub location_key: String,
    pub state: String,
    pub install_path: Option<String>,
    pub discovered_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FieldProvenanceSnapshot {
    pub game_id: String,
    pub field_name: String,
    pub provenance_kind: String,
    pub game_source_id: Option<String>,
    pub provider_id: Option<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaySessionSnapshot {
    pub id: String,
    pub game_id: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub created_at: i64,
}

fn unix_milliseconds() -> Result<i64, SnapshotPersistenceError> {
    let value = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    i64::try_from(value).map_err(|_| SnapshotPersistenceError::TimestampOverflow)
}

#[derive(Debug, Error)]
pub enum SnapshotPersistenceError {
    #[error("the library snapshot database read failed: {0}")]
    Database(#[from] sqlx::Error),
    #[error("the system clock is before the Unix epoch: {0}")]
    Clock(#[from] SystemTimeError),
    #[error("the current timestamp cannot be represented as signed milliseconds")]
    TimestampOverflow,
}
