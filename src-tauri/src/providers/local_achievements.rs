use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::Read,
    path::PathBuf,
};

use async_trait::async_trait;
use serde::Deserialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    domain::{
        Achievement, AchievementDefinition, AchievementFetchResult, AchievementObservation,
        AchievementProviderKind, AchievementRefreshContext, AchievementRefreshResult,
        AchievementSnapshot, AchievementUnlockState, Availability, GameIdentity, ProviderError,
        ProviderId,
    },
    plugins::AchievementProvider,
};

use super::failure;

const PROVIDER_ID: &str = "local-achievements";
const MAX_RULES: usize = 1_000;
const MAX_EVIDENCE_BYTES: u64 = 1024 * 1024;

pub struct LocalAchievementProvider {
    id: ProviderId,
    pool: SqlitePool,
    supported_games: BTreeSet<String>,
    read_only: bool,
}

impl LocalAchievementProvider {
    pub async fn load(pool: SqlitePool) -> Result<Self, ProviderError> {
        let supported_games = sqlx::query_scalar::<_, String>(
            "SELECT DISTINCT game_id FROM local_achievement_rules WHERE enabled=1 ORDER BY game_id LIMIT 1001",
        )
        .fetch_all(&pool)
        .await
        .map_err(|_| failure("database_unavailable"))?;
        if supported_games.len() > MAX_RULES {
            return Err(failure("rule_limit_exceeded"));
        }
        Ok(Self {
            id: PROVIDER_ID.into(),
            pool,
            supported_games: supported_games.into_iter().collect(),
            read_only: true,
        })
    }
}

#[derive(FromRow)]
struct RuleRow {
    id: String,
    achievement_id: String,
    display_name: String,
    description: Option<String>,
    hidden: bool,
    evidence_path: String,
    configuration_json: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JsonScalarRule {
    key: String,
    operator: String,
    value: serde_json::Value,
}

#[async_trait]
impl AchievementProvider for LocalAchievementProvider {
    fn id(&self) -> &ProviderId {
        &self.id
    }

    fn display_name(&self) -> &str {
        "SHADOW HUB local"
    }

    fn kind(&self) -> AchievementProviderKind {
        AchievementProviderKind::Local
    }

    async fn availability(&self) -> Result<Availability, ProviderError> {
        if self.read_only {
            return Ok(Availability::Unavailable {reason:"Legacy local evidence is cached only. Create a Phase 10 pack binding and approve exact files to evaluate again.".into()});
        }
        Ok(Availability::Available)
    }

    fn supports(&self, game: &GameIdentity) -> bool {
        self.supported_games.contains(game.canonical_id.as_str())
    }

    async fn fetch(&self, game: &GameIdentity) -> Result<AchievementFetchResult, ProviderError> {
        let context = AchievementRefreshContext::new(Default::default());
        Ok(match self.refresh(game, &context).await? {
            AchievementRefreshResult::Complete(snapshot) => {
                AchievementFetchResult::Complete(legacy(snapshot))
            }
            AchievementRefreshResult::Incomplete { snapshot, reason } => {
                AchievementFetchResult::Incomplete {
                    achievements: legacy(snapshot),
                    reason,
                }
            }
            AchievementRefreshResult::Unavailable { reason } => {
                AchievementFetchResult::Unavailable { reason }
            }
            AchievementRefreshResult::Unsupported => AchievementFetchResult::Unsupported,
        })
    }

    async fn refresh(
        &self,
        game: &GameIdentity,
        context: &AchievementRefreshContext,
    ) -> Result<AchievementRefreshResult, ProviderError> {
        if self.read_only {
            return Ok(AchievementRefreshResult::Unavailable {
                reason: "Legacy rules require new exact-file consent.".into(),
            });
        }
        if !self.supports(game) {
            return Ok(AchievementRefreshResult::Unsupported);
        }
        let rows = sqlx::query_as::<_, RuleRow>(
            "SELECT r.id,r.achievement_id,d.display_name,d.description,d.hidden,r.evidence_path,r.configuration_json \
             FROM local_achievement_rules r JOIN achievement_definitions d \
             ON d.game_id=r.game_id AND d.provider_id=r.provider_id AND d.achievement_id=r.achievement_id \
             WHERE r.game_id=? AND r.provider_id=? AND r.enabled=1 ORDER BY r.id LIMIT 1001",
        )
        .bind(game.canonical_id.as_str())
        .bind(PROVIDER_ID)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| failure("database_unavailable"))?;
        if rows.len() > MAX_RULES {
            return Err(failure("rule_limit_exceeded"));
        }
        let mut definitions = BTreeMap::new();
        let mut observations = Vec::new();
        let mut incomplete = Vec::new();
        for row in rows {
            if context.is_cancelled() {
                return Err(failure("cancelled"));
            }
            definitions
                .entry(row.achievement_id.clone())
                .or_insert(AchievementDefinition {
                    id: row.achievement_id.clone(),
                    display_name: row.display_name,
                    description: row.description,
                    hidden: row.hidden,
                    icon_url: None,
                    icon_locked_url: None,
                    global_percent: None,
                });
            let rule: JsonScalarRule = serde_json::from_str(&row.configuration_json)
                .map_err(|_| failure("invalid_rule"))?;
            let path = PathBuf::from(&row.evidence_path);
            if !path.is_absolute() || rule.key.is_empty() || rule.key.len() > 128 {
                return Err(failure("invalid_rule"));
            }
            let evaluation = tokio::task::spawn_blocking(move || evaluate_file(path, rule))
                .await
                .map_err(|_| failure("rule_worker_failed"))?;
            match evaluation {
                Ok(unlocked) => observations.push(AchievementObservation {
                    id: row.achievement_id,
                    state: if unlocked {
                        AchievementUnlockState::Unlocked
                    } else {
                        AchievementUnlockState::Locked
                    },
                    unlocked_at: None,
                    progress: None,
                }),
                Err(code) => incomplete.push(format!("{}:{code}", row.id)),
            }
        }
        let snapshot = AchievementSnapshot {
            definitions: definitions.into_values().collect(),
            observations,
            observed_at: now_ms()?,
        };
        if incomplete.is_empty() {
            Ok(AchievementRefreshResult::Complete(snapshot))
        } else {
            Ok(AchievementRefreshResult::Incomplete {
                snapshot,
                reason: format!(
                    "{} local achievement rule(s) could not read their approved evidence.",
                    incomplete.len()
                ),
            })
        }
    }
}

fn evaluate_file(path: PathBuf, rule: JsonScalarRule) -> Result<bool, &'static str> {
    let canonical = path.canonicalize().map_err(|_| "evidence_missing")?;
    if !canonical.is_file() {
        return Err("evidence_missing");
    }
    let metadata = canonical.metadata().map_err(|_| "evidence_unavailable")?;
    if metadata.len() > MAX_EVIDENCE_BYTES {
        return Err("evidence_too_large");
    }
    let mut bytes = Vec::new();
    File::open(canonical)
        .map_err(|_| "evidence_unavailable")?
        .take(MAX_EVIDENCE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "evidence_unavailable")?;
    if bytes.len() as u64 > MAX_EVIDENCE_BYTES {
        return Err("evidence_too_large");
    }
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "evidence_malformed")?;
    let actual = value
        .as_object()
        .and_then(|object| object.get(&rule.key))
        .ok_or("evidence_key_missing")?;
    compare(actual, &rule.value, &rule.operator).ok_or("rule_type_mismatch")
}

fn compare(
    actual: &serde_json::Value,
    expected: &serde_json::Value,
    operator: &str,
) -> Option<bool> {
    match operator {
        "eq" => Some(actual == expected),
        "gte" => Some(actual.as_f64()? >= expected.as_f64()?),
        "lte" => Some(actual.as_f64()? <= expected.as_f64()?),
        _ => None,
    }
}

fn now_ms() -> Result<i64, ProviderError> {
    std::time::SystemTime::now()
        .duration_since(std::time::SystemTime::UNIX_EPOCH)
        .ok()
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .ok_or(failure("clock_invalid"))
}

fn legacy(snapshot: AchievementSnapshot) -> Vec<Achievement> {
    let states: BTreeMap<_, _> = snapshot
        .observations
        .into_iter()
        .map(|row| (row.id, row.state))
        .collect();
    snapshot
        .definitions
        .into_iter()
        .map(|definition| Achievement {
            unlocked: states.get(&definition.id) == Some(&AchievementUnlockState::Unlocked),
            provider_achievement_id: definition.id,
            name: definition.display_name,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{infrastructure::storage::StoragePaths, persistence::Database};

    #[tokio::test]
    async fn synthetic_rule_is_bounded_deterministic_and_missing_files_are_incomplete() {
        let temp = tempfile::tempdir().unwrap();
        let paths = StoragePaths {
            root: temp.path().into(),
            database: temp.path().join("library.db"),
            logs: temp.path().join("logs"),
            backups: temp.path().join("backups"),
            temp: temp.path().join("temp"),
            webview: temp.path().join("webview"),
        };
        std::fs::create_dir(&paths.backups).unwrap();
        let database = Database::initialize(&paths).await.unwrap();
        let evidence = temp.path().join("stats Ω.json");
        std::fs::write(&evidence, br#"{"wins":3}"#).unwrap();
        sqlx::raw_sql("INSERT INTO games VALUES('g','Fixture','fixture',1,1); INSERT INTO achievement_providers VALUES('local-achievements','SHADOW HUB local','local',1); INSERT INTO achievement_definitions VALUES('g','local-achievements','WIN','Winner','Win twice',0,NULL,NULL,NULL,NULL,NULL,1);")
            .execute(database.pool()).await.unwrap();
        sqlx::query("INSERT INTO local_achievement_rules VALUES('r','g','local-achievements','WIN','json_scalar',?,'{\"key\":\"wins\",\"operator\":\"gte\",\"value\":2}',1,1,1,1)")
            .bind(evidence.to_string_lossy().into_owned()).execute(database.pool()).await.unwrap();
        let mut provider = LocalAchievementProvider::load(database.pool().clone())
            .await
            .unwrap();
        let game = GameIdentity {
            canonical_id: "g".into(),
            sources: vec![],
            steam_app: None,
            identifiers: vec![],
        };
        assert!(matches!(
            provider
                .refresh(&game, &AchievementRefreshContext::new(Default::default()))
                .await
                .unwrap(),
            AchievementRefreshResult::Unavailable { .. }
        ));
        // Retained decoder regression only. Production load is always read-only.
        provider.read_only = false;
        assert!(
            matches!(provider.refresh(&game, &AchievementRefreshContext::new(Default::default())).await.unwrap(), AchievementRefreshResult::Complete(snapshot) if snapshot.observations[0].state == AchievementUnlockState::Unlocked)
        );
        std::fs::remove_file(evidence).unwrap();
        assert!(
            matches!(provider.refresh(&game, &AchievementRefreshContext::new(Default::default())).await.unwrap(), AchievementRefreshResult::Incomplete { snapshot, .. } if snapshot.observations.is_empty())
        );
    }

    #[test]
    fn scalar_operators_reject_type_confusion() {
        assert_eq!(compare(&3.into(), &2.into(), "gte"), Some(true));
        assert_eq!(compare(&"3".into(), &2.into(), "gte"), None);
        assert_eq!(compare(&true.into(), &true.into(), "eq"), Some(true));
        assert_eq!(compare(&3.into(), &2.into(), "script"), None);
    }
}
