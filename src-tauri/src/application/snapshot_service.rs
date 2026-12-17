use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::Value;
use thiserror::Error;
use uuid::Uuid;

use crate::persistence::{Database, LibrarySnapshot, SnapshotPersistenceError, SnapshotStore};

const FORMAT: &str = "shadow-hub-library";
const FORMAT_VERSION: u32 = 11;
const MAX_JSON_BYTES: usize = 64 * 1024 * 1024;
const MAX_RECORDS_PER_COLLECTION: usize = 100_000;
const MAX_TOTAL_RECORDS: usize = 500_000;
const MAX_ID_CHARS: usize = 512;
const MAX_TEXT_CHARS: usize = 4_096;
const MAX_PATH_CHARS: usize = 32_768;

#[derive(Clone)]
pub struct LibrarySnapshotService {
    store: SnapshotStore,
    database: Database,
}

/// "What will change" before a restore (Settings › System): the snapshot compared with this library.
/// Read-only: nothing is written.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreChanges {
    pub snapshot: SnapshotPreview,
    pub exported_at: i64,
    /// Games in the snapshot that this library doesn't have.
    pub games_added: usize,
    /// Games in both: their details, ratings and play time come back as they were in the snapshot.
    pub games_restored: usize,
    /// Games in this library but not in the snapshot: they leave the library (their files stay).
    pub games_leaving: usize,
    /// Play sessions in the snapshot that this library doesn't have.
    pub sessions_added: usize,
}

impl LibrarySnapshotService {
    pub fn new(database: &Database) -> Self {
        Self {
            store: SnapshotStore::new(database),
            database: database.clone(),
        }
    }

    pub async fn export_json(&self) -> Result<String, SnapshotError> {
        let snapshot = self.store.export().await?;
        validate(&snapshot)?;
        let json = serde_json::to_string_pretty(&snapshot)?;
        if json.len() > MAX_JSON_BYTES {
            return Err(SnapshotError::TooLarge);
        }
        Ok(json)
    }

    pub async fn compare_json(&self, json: &str) -> Result<RestoreChanges, SnapshotError> {
        let snapshot = parse_and_validate(json)?;
        let pool = self.database.pool();
        let games: HashSet<String> = sqlx::query_scalar("SELECT id FROM games")
            .fetch_all(pool)
            .await
            .map_err(|_| SnapshotError::Invalid("current library"))?
            .into_iter()
            .collect();
        let sessions: HashSet<String> = sqlx::query_scalar("SELECT id FROM play_sessions")
            .fetch_all(pool)
            .await
            .map_err(|_| SnapshotError::Invalid("current play sessions"))?
            .into_iter()
            .collect();
        let incoming: HashSet<&str> = snapshot.games.iter().map(|game| game.id.as_str()).collect();
        let games_added = incoming.iter().filter(|id| !games.contains(**id)).count();
        Ok(RestoreChanges {
            snapshot: SnapshotPreview::from(&snapshot),
            exported_at: snapshot.exported_at,
            games_added,
            games_restored: incoming.len() - games_added,
            games_leaving: games
                .iter()
                .filter(|id| !incoming.contains(id.as_str()))
                .count(),
            sessions_added: snapshot
                .play_sessions
                .iter()
                .filter(|session| !sessions.contains(&session.id))
                .count(),
        })
    }

    pub fn preview_json(&self, json: &str) -> Result<SnapshotPreview, SnapshotError> {
        let snapshot = parse_and_validate(json)?;
        Ok(SnapshotPreview::from(&snapshot))
    }
}

pub(crate) fn parse_and_validate(json: &str) -> Result<LibrarySnapshot, SnapshotError> {
    if json.len() > MAX_JSON_BYTES {
        return Err(SnapshotError::TooLarge);
    }
    let value: Value = serde_json::from_str(json)?;
    let format = value
        .get("format")
        .and_then(Value::as_str)
        .ok_or(SnapshotError::Invalid("format header"))?;
    if format != FORMAT {
        return Err(SnapshotError::Invalid("format identifier"));
    }
    let version = value
        .get("formatVersion")
        .and_then(Value::as_u64)
        .ok_or(SnapshotError::Invalid("format version"))?;
    if !(1..=u64::from(FORMAT_VERSION)).contains(&version) {
        return Err(SnapshotError::UnsupportedVersion(version));
    }
    let snapshot: LibrarySnapshot = serde_json::from_value(value)?;
    validate(&snapshot)?;
    Ok(snapshot)
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPreview {
    pub format_version: u32,
    pub dataset_id: String,
    pub schema_version: i64,
    pub library_revision: i64,
    pub sources: usize,
    pub games: usize,
    pub game_sources: usize,
    pub installations: usize,
    pub field_provenance: usize,
    pub play_sessions: usize,
}

impl From<&LibrarySnapshot> for SnapshotPreview {
    fn from(snapshot: &LibrarySnapshot) -> Self {
        Self {
            format_version: snapshot.format_version,
            dataset_id: snapshot.dataset.id.clone(),
            schema_version: snapshot.dataset.schema_version,
            library_revision: snapshot.dataset.library_revision,
            sources: snapshot.sources.len(),
            games: snapshot.games.len(),
            game_sources: snapshot.game_sources.len(),
            installations: snapshot.installations.len(),
            field_provenance: snapshot.field_provenance.len(),
            play_sessions: snapshot.play_sessions.len(),
        }
    }
}

fn validate(snapshot: &LibrarySnapshot) -> Result<(), SnapshotError> {
    if snapshot.format != FORMAT || !(1..=FORMAT_VERSION).contains(&snapshot.format_version) {
        return Err(SnapshotError::Invalid("format header"));
    }
    if snapshot.exported_at < 0
        || Uuid::parse_str(&snapshot.dataset.id).is_err()
        || !(1..=crate::persistence::latest_schema_version())
            .contains(&snapshot.dataset.schema_version)
        || snapshot.dataset.library_revision < 0
        || snapshot.dataset.created_at < 0
        || snapshot.dataset.updated_at < snapshot.dataset.created_at
    {
        return Err(SnapshotError::Invalid("dataset metadata"));
    }
    validate_counts(snapshot)?;
    // Games added by the user (0023): one entry per program, bounded text.
    let mut programs = std::collections::BTreeSet::new();
    if snapshot.manual_games.len() > 100_000
        || snapshot.manual_games.iter().any(|game| {
            !(4..=1024).contains(&game.program.len())
                || game.title.trim().is_empty()
                || game.title.chars().count() > 512
                || game.created_at < 0
                || !programs.insert(game.program.as_str())
        })
    {
        return Err(SnapshotError::Invalid("games added by you"));
    }
    // Games removed from the library (0025): each a known game, once.
    let games: std::collections::BTreeSet<&str> =
        snapshot.games.iter().map(|game| game.id.as_str()).collect();
    let mut removed = std::collections::BTreeSet::new();
    if snapshot.removed_games.iter().any(|entry| {
        entry.removed_at < 0
            || !games.contains(entry.game_id.as_str())
            || !removed.insert(entry.game_id.as_str())
    }) {
        return Err(SnapshotError::Invalid("games removed from the library"));
    }
    snapshot
        .saves
        .validate(snapshot)
        .map_err(|_| SnapshotError::Invalid("save metadata"))?;
    snapshot.couch.validate().map_err(SnapshotError::Invalid)?;
    if snapshot.extensions.len() > crate::extensions::manifest::MAX_EXTENSIONS {
        return Err(SnapshotError::Invalid("extension count"));
    }
    let mut extension_ids = HashSet::new();
    for extension in &snapshot.extensions {
        unique(&mut extension_ids, &extension.id, "extension ID")?;
        extension
            .validate()
            .map_err(|_| SnapshotError::Invalid("extension configuration"))?;
    }
    snapshot
        .metadata
        .validate(snapshot)
        .map_err(SnapshotError::Invalid)?;
    validate_achievements(snapshot)?;
    if snapshot.local_achievements.bindings.iter().any(|b| {
        snapshot
            .achievements
            .providers
            .iter()
            .any(|p| p.id == b.id && p.provider_kind != "local")
    }) {
        return Err(SnapshotError::Invalid(
            "local binding cannot impersonate official provider",
        ));
    }
    snapshot
        .local_achievements
        .validate(
            &snapshot.games.iter().map(|g| g.id.as_str()).collect(),
            &snapshot
                .achievements
                .providers
                .iter()
                .map(|p| p.id.as_str())
                .collect(),
        )
        .map_err(|_| SnapshotError::Invalid("local achievement configuration"))?;
    if snapshot.presentation.theme_id.trim().is_empty()
        || snapshot.presentation.theme_id.chars().count() > 64
        || !matches!(
            snapshot.presentation.library_layout.as_str(),
            "cover_grid" | "detailed_list" | "compact_list"
        )
        || !(120..=280).contains(&snapshot.presentation.tile_size)
        || snapshot.presentation.updated_at < 0
    {
        return Err(SnapshotError::Invalid("presentation settings"));
    }
    validate_emulation(snapshot)?;

    let mut source_ids = HashSet::new();
    for source in &snapshot.sources {
        unique(&mut source_ids, &source.id, "source ID")?;
        required(&source.source_type_id, MAX_ID_CHARS, "source type ID")?;
        required(&source.display_name, MAX_TEXT_CHARS, "source label")?;
        valid_times(source.created_at, source.updated_at, "source timestamps")?;
    }

    let mut game_ids = HashSet::new();
    for game in &snapshot.games {
        unique(&mut game_ids, &game.id, "game ID")?;
        required(&game.title, MAX_TEXT_CHARS, "game title")?;
        required(&game.title_sort, MAX_TEXT_CHARS, "game sort title")?;
        valid_times(game.created_at, game.updated_at, "game timestamps")?;
    }

    let mut game_source_ids = HashSet::new();
    let mut source_external_ids = HashSet::new();
    let mut game_source_games = HashMap::new();
    for association in &snapshot.game_sources {
        unique(&mut game_source_ids, &association.id, "game source ID")?;
        if !game_ids.contains(association.game_id.as_str())
            || !source_ids.contains(association.source_instance_id.as_str())
        {
            return Err(SnapshotError::Invalid("game source reference"));
        }
        required(&association.external_id, MAX_ID_CHARS, "external game ID")?;
        if !matches!(
            association.ownership_status.as_str(),
            "unknown" | "owned" | "accessible"
        ) || association.first_seen_at < 0
            || association.last_seen_at < association.first_seen_at
        {
            return Err(SnapshotError::Invalid("game source data"));
        }
        if !source_external_ids.insert((
            association.source_instance_id.as_str(),
            association.external_id.as_str(),
        )) {
            return Err(SnapshotError::Invalid("duplicate source game"));
        }
        game_source_games.insert(association.id.as_str(), association.game_id.as_str());
    }

    let mut installation_ids = HashSet::new();
    let mut installation_locations = HashSet::new();
    for installation in &snapshot.installations {
        unique(&mut installation_ids, &installation.id, "installation ID")?;
        if !game_source_ids.contains(installation.game_source_id.as_str()) {
            return Err(SnapshotError::Invalid("installation reference"));
        }
        required(
            &installation.location_key,
            MAX_PATH_CHARS,
            "installation location",
        )?;
        if !matches!(
            installation.state.as_str(),
            "unknown" | "installed" | "not_installed"
        ) || installation.discovered_at < 0
            || installation.updated_at < installation.discovered_at
            || installation
                .install_path
                .as_deref()
                .is_some_and(|path| path.trim().is_empty() || path.chars().count() > MAX_PATH_CHARS)
        {
            return Err(SnapshotError::Invalid("installation data"));
        }
        if !installation_locations.insert((
            installation.game_source_id.as_str(),
            installation.location_key.as_str(),
        )) {
            return Err(SnapshotError::Invalid("duplicate installation"));
        }
    }

    let mut provenance_fields = HashSet::new();
    for provenance in &snapshot.field_provenance {
        if !game_ids.contains(provenance.game_id.as_str()) {
            return Err(SnapshotError::Invalid("provenance game reference"));
        }
        required(&provenance.field_name, MAX_ID_CHARS, "provenance field")?;
        if provenance.updated_at < 0
            || !provenance_fields
                .insert((provenance.game_id.as_str(), provenance.field_name.as_str()))
        {
            return Err(SnapshotError::Invalid("duplicate provenance winner"));
        }
        match provenance.provenance_kind.as_str() {
            "source" => {
                let source = provenance
                    .game_source_id
                    .as_deref()
                    .and_then(|id| game_source_games.get(id).copied());
                if source != Some(provenance.game_id.as_str()) || provenance.provider_id.is_some() {
                    return Err(SnapshotError::Invalid("source provenance"));
                }
            }
            "provider" => {
                if provenance.game_source_id.is_some()
                    || provenance
                        .provider_id
                        .as_deref()
                        .is_none_or(|id| id.trim().is_empty() || id.chars().count() > MAX_ID_CHARS)
                {
                    return Err(SnapshotError::Invalid("provider provenance"));
                }
            }
            "user" | "system" => {
                if provenance.game_source_id.is_some() || provenance.provider_id.is_some() {
                    return Err(SnapshotError::Invalid("direct provenance"));
                }
            }
            _ => return Err(SnapshotError::Invalid("provenance kind")),
        }
    }

    let mut session_ids = HashSet::new();
    for session in &snapshot.play_sessions {
        unique(&mut session_ids, &session.id, "play session ID")?;
        if !game_ids.contains(session.game_id.as_str())
            || session.started_at < 0
            || session.created_at < 0
            || session
                .ended_at
                .is_some_and(|ended| ended < session.started_at)
        {
            return Err(SnapshotError::Invalid("play session data"));
        }
    }
    let mut identities = HashSet::new();
    for item in &snapshot.identifiers {
        required(&item.namespace, MAX_ID_CHARS, "identifier namespace")?;
        required(&item.value, MAX_ID_CHARS, "identifier value")?;
        if !game_source_ids.contains(item.game_source_id.as_str())
            || !identities.insert((&item.game_source_id, &item.namespace, &item.value))
        {
            return Err(SnapshotError::Invalid("source identifier"));
        }
    }
    let mut decisions = HashSet::new();
    for item in &snapshot.decisions {
        required(&item.reason, MAX_TEXT_CHARS, "decision reason")?;
        if item.left_id >= item.right_id
            || !game_source_ids.contains(item.left_id.as_str())
            || !game_source_ids.contains(item.right_id.as_str())
            || !decisions.insert((&item.left_id, &item.right_id))
            || !matches!(item.decision.as_str(), "merge" | "separate")
            || !matches!(item.origin.as_str(), "user" | "automatic")
            || (item.decision == "separate" && item.origin != "user")
            || item.decided_at < 0
        {
            return Err(SnapshotError::Invalid("association decision"));
        }
    }
    let mut preserved = HashSet::new();
    for item in &snapshot.preserved_fields {
        unique(&mut preserved, &item.id, "preserved field ID")?;
        required(&item.original_game_id, MAX_ID_CHARS, "original game ID")?;
        required(&item.value, MAX_TEXT_CHARS, "preserved field value")?;
        if !game_ids.contains(item.retained_game_id.as_str())
            || item.field_name != "title"
            || !matches!(
                item.provenance_kind.as_str(),
                "source" | "provider" | "user" | "system"
            )
            || item.preserved_at < 0
            || item
                .game_source_id
                .as_deref()
                .is_some_and(|id| !game_source_ids.contains(id))
        {
            return Err(SnapshotError::Invalid("preserved field"));
        }
    }
    let mut paths = HashSet::new();
    for item in &snapshot.scan_paths {
        required(&item.path, MAX_PATH_CHARS, "scan path")?;
        if !source_ids.contains(item.source_instance_id.as_str())
            || !paths.insert((&item.source_instance_id, &item.path))
            || !crate::sources::local_support::safe_absolute(std::path::Path::new(&item.path))
        {
            return Err(SnapshotError::Invalid("scan path"));
        }
    }
    let mut preferred = HashSet::new();
    for item in &snapshot.preferred_sources {
        if !preferred.insert(&item.game_id)
            || game_source_games.get(item.game_source_id.as_str()).copied()
                != Some(item.game_id.as_str())
        {
            return Err(SnapshotError::Invalid("preferred source"));
        }
    }
    let mut tracked = HashSet::new();
    let sessions_by_id: HashMap<_, _> = snapshot
        .play_sessions
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();
    let tracking_by_id: HashMap<_, _> = snapshot
        .tracking
        .iter()
        .map(|t| (t.session_id.as_str(), t))
        .collect();
    let corrections_by_id: HashMap<_, _> = snapshot
        .corrections
        .iter()
        .map(|c| (c.id.as_str(), c))
        .collect();
    for t in &snapshot.tracking {
        let session = sessions_by_id
            .get(t.session_id.as_str())
            .ok_or(SnapshotError::Invalid("tracking session reference"))?;
        if !tracked.insert(&t.session_id)
            || !game_source_ids.contains(t.game_source_id.as_str())
            || t.last_observed_at < session.started_at
            || !matches!(t.state.as_str(), "running" | "completed" | "interrupted")
            || (t.state == "running" && (session.ended_at.is_some() || t.end_reason.is_some()))
            || (t.state != "running"
                && (session.ended_at != Some(t.last_observed_at)
                    || t.end_reason
                        .as_ref()
                        .is_none_or(|r| r.trim().is_empty() || r.len() > 512)))
        {
            return Err(SnapshotError::Invalid("session tracking"));
        }
    }
    let mut reports = HashSet::new();
    for t in &snapshot.reported_playtime {
        if !reports.insert(&t.game_source_id)
            || !game_source_ids.contains(t.game_source_id.as_str())
            || !(0..=crate::persistence::playtime::MAX_PLAYTIME_MS).contains(&t.reported_ms)
            || t.observed_at < 0
            || t.provenance != "platform"
        {
            return Err(SnapshotError::Invalid("reported playtime"));
        }
    }
    let mut corrections = HashSet::new();
    let mut reversals = HashSet::new();
    for t in &snapshot.corrections {
        unique(&mut corrections, &t.id, "correction ID")?;
        required(&t.reason, 512, "correction reason")?;
        if !game_ids.contains(t.game_id.as_str())
            || t.delta_ms == 0
            || t.delta_ms.unsigned_abs() > crate::persistence::playtime::MAX_PLAYTIME_MS as u64
            || t.created_at < 0
        {
            return Err(SnapshotError::Invalid("playtime correction"));
        }
        if let Some(id) = &t.reverses_id {
            let original = corrections_by_id
                .get(id.as_str())
                .ok_or(SnapshotError::Invalid("correction reversal reference"))?;
            if !reversals.insert(id)
                || original.reverses_id.is_some()
                || original.id == t.id
                || original.game_id != t.game_id
                || original.delta_ms != -t.delta_ms
            {
                return Err(SnapshotError::Invalid("correction reversal"));
            }
        }
    }
    // Validate aggregate invariants too; individually valid negative adjustments
    // must not manufacture a negative total in a restored dataset.
    let mut totals: HashMap<&str, i128> = HashMap::new();
    for s in &snapshot.play_sessions {
        let end = s
            .ended_at
            .or_else(|| {
                tracking_by_id
                    .get(s.id.as_str())
                    .map(|t| t.last_observed_at)
            })
            .unwrap_or(s.started_at);
        *totals.entry(&s.game_id).or_default() += i128::from(end) - i128::from(s.started_at);
    }
    for c in &snapshot.corrections {
        *totals.entry(&c.game_id).or_default() += i128::from(c.delta_ms);
    }
    if totals
        .values()
        .any(|v| *v < 0 || *v > i128::from(crate::persistence::playtime::MAX_PLAYTIME_MS))
    {
        return Err(SnapshotError::Invalid("playtime total"));
    }
    Ok(())
}

fn validate_counts(snapshot: &LibrarySnapshot) -> Result<(), SnapshotError> {
    let counts = [
        snapshot.sources.len(),
        snapshot.games.len(),
        snapshot.game_sources.len(),
        snapshot.installations.len(),
        snapshot.field_provenance.len(),
        snapshot.play_sessions.len(),
        snapshot.identifiers.len(),
        snapshot.decisions.len(),
        snapshot.preserved_fields.len(),
        snapshot.scan_paths.len(),
        snapshot.preferred_sources.len(),
        snapshot.tracking.len(),
        snapshot.reported_playtime.len(),
        snapshot.corrections.len(),
        snapshot.metadata.record_count(),
        snapshot.emulation.record_count(),
        snapshot.achievements.record_count(),
    ];
    if counts
        .iter()
        .any(|count| *count > MAX_RECORDS_PER_COLLECTION)
        || counts.iter().sum::<usize>() > MAX_TOTAL_RECORDS
    {
        return Err(SnapshotError::TooManyRecords);
    }
    Ok(())
}

fn validate_achievements(snapshot: &LibrarySnapshot) -> Result<(), SnapshotError> {
    use std::path::Path;

    let achievements = &snapshot.achievements;
    let games: HashSet<_> = snapshot.games.iter().map(|game| game.id.as_str()).collect();
    let mut providers = HashMap::new();
    for provider in &achievements.providers {
        required(&provider.id, 128, "achievement provider ID")?;
        required(&provider.display_name, 128, "achievement provider label")?;
        if !matches!(provider.provider_kind.as_str(), "official" | "local")
            || provider.updated_at < 0
            || providers
                .insert(provider.id.as_str(), provider.provider_kind.as_str())
                .is_some()
        {
            return Err(SnapshotError::Invalid("achievement provider"));
        }
    }
    let mut preferences = HashSet::new();
    for preference in &achievements.preferences {
        if !games.contains(preference.game_id.as_str())
            || !preferences.insert(preference.game_id.as_str())
            || preference.updated_at < 0
            || preference
                .provider_id
                .as_deref()
                .is_some_and(|id| !providers.contains_key(id))
        {
            return Err(SnapshotError::Invalid("achievement preference"));
        }
    }
    let mut definitions = HashSet::new();
    for definition in &achievements.definitions {
        required(&definition.achievement_id, 512, "achievement ID")?;
        required(&definition.display_name, 512, "achievement name")?;
        if !games.contains(definition.game_id.as_str())
            || !providers.contains_key(definition.provider_id.as_str())
            || definition
                .description
                .as_ref()
                .is_some_and(|value| value.len() > 4096)
            || definition
                .global_percent
                .is_some_and(|value| !value.is_finite() || !(0.0..=100.0).contains(&value))
            || definition.observed_at < 0
            || !definitions.insert((
                definition.game_id.as_str(),
                definition.provider_id.as_str(),
                definition.achievement_id.as_str(),
            ))
        {
            return Err(SnapshotError::Invalid("achievement definition"));
        }
        for url in [
            definition.icon_url.as_deref(),
            definition.icon_locked_url.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            crate::persistence::metadata_snapshot::validate_artwork_url(url)
                .map_err(SnapshotError::Invalid)?;
        }
        for path in [
            definition.icon_path.as_deref(),
            definition.icon_locked_path.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            if !crate::persistence::metadata_snapshot::valid_image_path(path) {
                return Err(SnapshotError::Invalid("achievement icon path"));
            }
        }
    }
    let mut observations = HashSet::new();
    for observation in &achievements.observations {
        let key = (
            observation.game_id.as_str(),
            observation.provider_id.as_str(),
            observation.achievement_id.as_str(),
        );
        if !definitions.contains(&key)
            || !matches!(observation.evidence_kind.as_str(), "official" | "local")
            || providers.get(observation.provider_id.as_str()).copied()
                != Some(observation.evidence_kind.as_str())
            || !matches!(
                observation.unlock_state.as_str(),
                "unknown" | "locked" | "unlocked"
            )
            || observation.unlocked_at.is_some_and(|value| value < 0)
            || (observation.unlocked_at.is_some() && observation.unlock_state != "unlocked")
            || observation
                .progress_current
                .is_some_and(|value| !value.is_finite() || value < 0.0)
            || observation
                .progress_target
                .is_some_and(|value| !value.is_finite() || value <= 0.0)
            || observation
                .progress_current
                .zip(observation.progress_target)
                .is_some_and(|(current, target)| current > target)
            || observation.progress_current.is_some() != observation.progress_target.is_some()
            || observation.observed_at < 0
            || !observations.insert((key, observation.evidence_kind.as_str()))
        {
            return Err(SnapshotError::Invalid("achievement observation"));
        }
    }
    let mut sync = HashSet::new();
    for state in &achievements.sync_states {
        if !games.contains(state.game_id.as_str())
            || !providers.contains_key(state.provider_id.as_str())
            || !sync.insert((state.game_id.as_str(), state.provider_id.as_str()))
            || !matches!(
                state.state.as_str(),
                "idle"
                    | "running"
                    | "completed"
                    | "incomplete"
                    | "unavailable"
                    | "failed"
                    | "cancelled"
            )
            || !matches!(state.completeness.as_str(), "none" | "partial" | "complete")
            || state.last_attempt_at.is_some_and(|value| value < 0)
            || state.last_success_at.is_some_and(|value| value < 0)
            || state.updated_at < 0
        {
            return Err(SnapshotError::Invalid("achievement sync state"));
        }
    }
    let mut correction_ids = HashSet::new();
    for correction in &achievements.corrections {
        let key = (
            correction.game_id.as_str(),
            correction.provider_id.as_str(),
            correction.achievement_id.as_str(),
        );
        required(&correction.id, 128, "achievement correction ID")?;
        required(&correction.reason, 512, "achievement correction reason")?;
        if !definitions.contains(&key)
            || providers.get(correction.provider_id.as_str()).copied() != Some("local")
            || !matches!(correction.unlock_state.as_str(), "locked" | "unlocked")
            || correction.created_at < 0
            || !correction_ids.insert(correction.id.as_str())
        {
            return Err(SnapshotError::Invalid("achievement correction"));
        }
    }
    if achievements.corrections.iter().any(|correction| {
        correction
            .reverses_id
            .as_deref()
            .is_some_and(|id| id == correction.id || !correction_ids.contains(id))
    }) {
        return Err(SnapshotError::Invalid("achievement correction reversal"));
    }
    let mut rules = HashSet::new();
    for rule in &achievements.local_rules {
        let key = (
            rule.game_id.as_str(),
            rule.provider_id.as_str(),
            rule.achievement_id.as_str(),
        );
        required(&rule.id, 128, "local achievement rule ID")?;
        if !definitions.contains(&key)
            || providers.get(rule.provider_id.as_str()).copied() != Some("local")
            || rule.rule_kind != "json_scalar"
            || !crate::sources::local_support::safe_absolute(Path::new(&rule.evidence_path))
            || serde_json::from_str::<serde_json::Value>(&rule.configuration_json)
                .ok()
                .and_then(|value| value.as_object().cloned())
                .is_none()
            || rule.approved_at < 0
            || rule.created_at < 0
            || rule.updated_at < rule.created_at
            || !rules.insert(rule.id.as_str())
        {
            return Err(SnapshotError::Invalid("local achievement rule"));
        }
    }
    Ok(())
}

fn validate_emulation(snapshot: &LibrarySnapshot) -> Result<(), SnapshotError> {
    use std::path::{Component, Path};

    let emulation = &snapshot.emulation;
    let mut profile_ids = HashSet::new();
    let mut profile_platforms = HashMap::new();
    let mut profile_extensions = HashMap::new();
    for profile in &emulation.profiles {
        unique(&mut profile_ids, &profile.id, "emulator profile ID")?;
        required(&profile.name, 128, "emulator profile name")?;
        required(&profile.platform, 64, "emulator platform")?;
        required(
            &profile.executable_path,
            MAX_PATH_CHARS,
            "emulator executable path",
        )?;
        if !crate::sources::local_support::safe_absolute(Path::new(&profile.executable_path))
            || profile.working_directory.as_deref().is_some_and(|path| {
                !crate::sources::local_support::safe_absolute(Path::new(path))
                    || path.chars().count() > MAX_PATH_CHARS
            })
            || crate::sources::emulation::validate_argument_template(&profile.argument_template)
                .is_err()
        {
            return Err(SnapshotError::Invalid("emulator profile configuration"));
        }
        if let Some(kind) = &profile.preset_kind {
            required(kind, 64, "emulator preset kind")?;
        }
        valid_times(
            profile.created_at,
            profile.updated_at,
            "emulator profile timestamps",
        )?;
        let extensions = snapshot_extensions(&profile.supported_extensions_json)?;
        profile_platforms.insert(profile.id.as_str(), profile.platform.as_str());
        profile_extensions.insert(profile.id.as_str(), extensions);
    }

    let mut source_ids = HashSet::new();
    let mut source_paths = HashSet::new();
    let mut source_platforms = HashMap::new();
    for source in &emulation.rom_sources {
        unique(&mut source_ids, &source.id, "ROM source ID")?;
        required(&source.label, 128, "ROM source label")?;
        required(&source.platform, 64, "ROM source platform")?;
        required(&source.directory_path, MAX_PATH_CHARS, "ROM source path")?;
        if !crate::sources::local_support::safe_absolute(Path::new(&source.directory_path))
            || source.directory_key != emulation_path_key(&source.directory_path)
            || !source_paths.insert((&source.directory_key, &source.platform))
            || profile_platforms
                .get(source.emulator_profile_id.as_str())
                .copied()
                != Some(source.platform.as_str())
        {
            return Err(SnapshotError::Invalid("ROM source configuration"));
        }
        let extensions = snapshot_extensions(&source.supported_extensions_json)?;
        let supported = profile_extensions
            .get(source.emulator_profile_id.as_str())
            .ok_or(SnapshotError::Invalid("ROM source profile"))?;
        if extensions
            .iter()
            .any(|extension| !supported.contains(extension))
        {
            return Err(SnapshotError::Invalid("ROM source extensions"));
        }
        valid_times(
            source.created_at,
            source.updated_at,
            "ROM source timestamps",
        )?;
        source_platforms.insert(source.id.as_str(), source.platform.as_str());
    }

    let mut group_ids = HashSet::new();
    let mut group_keys = HashSet::new();
    let mut group_sources = HashMap::new();
    for group in &emulation.rom_groups {
        unique(&mut group_ids, &group.id, "ROM group ID")?;
        required(&group.group_key, 1024, "ROM group key")?;
        required(&group.imported_title, 512, "ROM imported title")?;
        if !source_ids.contains(group.rom_source_id.as_str())
            || !group_keys.insert((&group.rom_source_id, &group.group_key))
            || group
                .user_title_override
                .as_deref()
                .is_some_and(|title| title.trim().is_empty() || title.chars().count() > 512)
        {
            return Err(SnapshotError::Invalid("ROM group"));
        }
        valid_times(group.created_at, group.updated_at, "ROM group timestamps")?;
        group_sources.insert(group.id.as_str(), group.rom_source_id.as_str());
    }

    let mut file_ids = HashSet::new();
    let mut file_paths = HashSet::new();
    let mut file_groups = HashMap::new();
    for file in &emulation.rom_files {
        unique(&mut file_ids, &file.id, "ROM file ID")?;
        required(&file.relative_path, MAX_PATH_CHARS, "ROM relative path")?;
        let relative = Path::new(&file.relative_path);
        if relative.is_absolute()
            || relative.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir
                        | Component::CurDir
                        | Component::RootDir
                        | Component::Prefix(_)
                )
            })
            || file.normalized_relative_path != file.relative_path.replace('/', "\\").to_lowercase()
            || file.file_size < 0
            || file.modified_at < 0
            || file.last_seen_at < 0
            || file
                .disc_number
                .is_some_and(|disc| !(1..=99).contains(&disc))
            || group_sources.get(file.rom_group_id.as_str()).copied()
                != Some(file.rom_source_id.as_str())
            || !file_paths.insert((&file.rom_source_id, &file.normalized_relative_path))
        {
            return Err(SnapshotError::Invalid("ROM file"));
        }
        file_groups.insert(file.id.as_str(), file.rom_group_id.as_str());
    }

    let mut preferences = HashSet::new();
    for preference in &emulation.launch_preferences {
        if !preferences.insert(&preference.rom_group_id)
            || file_groups.get(preference.rom_file_id.as_str()).copied()
                != Some(preference.rom_group_id.as_str())
            || preference.updated_at < 0
        {
            return Err(SnapshotError::Invalid("ROM launch preference"));
        }
        let group_source = group_sources
            .get(preference.rom_group_id.as_str())
            .and_then(|source| source_platforms.get(source).copied());
        if group_source
            != profile_platforms
                .get(preference.emulator_profile_id.as_str())
                .copied()
        {
            return Err(SnapshotError::Invalid("ROM launch profile"));
        }
    }

    for association in &snapshot.game_sources {
        if association.source_instance_id == crate::sources::emulation::SOURCE_INSTANCE_ID
            && !group_ids.contains(association.external_id.as_str())
        {
            return Err(SnapshotError::Invalid("emulated game association"));
        }
    }
    Ok(())
}

fn snapshot_extensions(json: &str) -> Result<HashSet<String>, SnapshotError> {
    let values: Vec<String> =
        serde_json::from_str(json).map_err(|_| SnapshotError::Invalid("ROM extensions JSON"))?;
    if values.is_empty()
        || values.len() > 32
        || values.iter().any(|value| {
            value.is_empty()
                || value.len() > 16
                || value.starts_with('.')
                || value != &value.to_ascii_lowercase()
                || !value.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
    {
        return Err(SnapshotError::Invalid("ROM extensions"));
    }
    let count = values.len();
    let unique: HashSet<_> = values.into_iter().collect();
    if unique.len() != count {
        return Err(SnapshotError::Invalid("ROM extensions"));
    }
    Ok(unique)
}

fn emulation_path_key(value: &str) -> String {
    value
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn unique<'a>(
    values: &mut HashSet<&'a str>,
    value: &'a str,
    field: &'static str,
) -> Result<(), SnapshotError> {
    required(value, MAX_ID_CHARS, field)?;
    if !values.insert(value) {
        return Err(SnapshotError::Invalid(field));
    }
    Ok(())
}

fn required(value: &str, maximum: usize, field: &'static str) -> Result<(), SnapshotError> {
    if value.trim().is_empty() || value.chars().count() > maximum {
        return Err(SnapshotError::Invalid(field));
    }
    Ok(())
}

fn valid_times(created: i64, updated: i64, field: &'static str) -> Result<(), SnapshotError> {
    if created < 0 || updated < created {
        return Err(SnapshotError::Invalid(field));
    }
    Ok(())
}

#[derive(Debug, Error)]
pub enum SnapshotError {
    #[error(transparent)]
    Persistence(#[from] SnapshotPersistenceError),
    #[error("snapshot JSON is malformed: {0}")]
    Json(#[from] serde_json::Error),
    #[error("snapshot format version {0} is not supported")]
    UnsupportedVersion(u64),
    #[error("snapshot payload exceeds the safety limit")]
    TooLarge,
    #[error("snapshot contains too many records")]
    TooManyRecords,
    #[error("snapshot validation failed for {0}")]
    Invalid(&'static str),
}
