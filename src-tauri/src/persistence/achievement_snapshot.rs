use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, Transaction};

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementSnapshot {
    pub providers: Vec<AchievementProviderSnapshot>,
    pub preferences: Vec<AchievementPreferenceSnapshot>,
    pub definitions: Vec<AchievementDefinitionSnapshot>,
    pub observations: Vec<AchievementObservationSnapshot>,
    pub sync_states: Vec<AchievementSyncSnapshot>,
    pub corrections: Vec<AchievementCorrectionSnapshot>,
    pub local_rules: Vec<LocalAchievementRuleSnapshot>,
    /// The person's own achievements and ticks (Round 3A); absent in older snapshots.
    #[serde(default)]
    pub custom_definitions: Vec<CustomDefinitionSnapshot>,
    #[serde(default)]
    pub manual_unlocks: Vec<ManualUnlockSnapshot>,
}

impl AchievementSnapshot {
    pub async fn export(transaction: &mut Transaction<'_, Sqlite>) -> Result<Self, sqlx::Error> {
        Ok(Self {
            providers: sqlx::query_as("SELECT * FROM achievement_providers ORDER BY id")
                .fetch_all(&mut **transaction)
                .await?,
            preferences: sqlx::query_as(
                "SELECT * FROM achievement_provider_preferences ORDER BY game_id",
            )
            .fetch_all(&mut **transaction)
            .await?,
            definitions: sqlx::query_as(
                "SELECT * FROM achievement_definitions ORDER BY game_id,provider_id,achievement_id",
            )
            .fetch_all(&mut **transaction)
            .await?,
            observations: sqlx::query_as(
                "SELECT * FROM achievement_observations ORDER BY game_id,provider_id,achievement_id,evidence_kind",
            )
            .fetch_all(&mut **transaction)
            .await?,
            sync_states: sqlx::query_as(
                "SELECT * FROM achievement_sync_state ORDER BY game_id,provider_id",
            )
            .fetch_all(&mut **transaction)
            .await?,
            corrections: sqlx::query_as(
                "SELECT * FROM achievement_user_corrections ORDER BY created_at,id",
            )
            .fetch_all(&mut **transaction)
            .await?,
            local_rules: sqlx::query_as(
                "SELECT * FROM local_achievement_rules ORDER BY game_id,provider_id,id",
            )
            .fetch_all(&mut **transaction)
            .await?,
            custom_definitions: sqlx::query_as(
                "SELECT * FROM achievement_custom_definitions ORDER BY game_id,position,achievement_id",
            )
            .fetch_all(&mut **transaction)
            .await?,
            manual_unlocks: sqlx::query_as(
                "SELECT * FROM achievement_manual_unlocks ORDER BY game_id,source,achievement_id",
            )
            .fetch_all(&mut **transaction)
            .await?,
        })
    }

    pub async fn clear(transaction: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
        for statement in [
            "DELETE FROM achievement_manual_unlocks",
            "DELETE FROM achievement_custom_definitions",
            // Matches are worked out again for the restored games; extras come back with the next read.
            "DELETE FROM rpcs3_trophy_matches",
            "DELETE FROM retro_achievements_matches",
            "DELETE FROM achievement_item_extras",
            "DELETE FROM achievement_game_summary",
            "DELETE FROM local_achievement_rules",
            "DELETE FROM achievement_user_corrections WHERE reverses_id IS NOT NULL",
            "DELETE FROM achievement_user_corrections",
            "DELETE FROM achievement_observations",
            "DELETE FROM achievement_sync_state",
            "DELETE FROM achievement_definitions",
            "DELETE FROM achievement_provider_preferences",
            "DELETE FROM achievement_providers",
        ] {
            sqlx::query(statement).execute(&mut **transaction).await?;
        }
        Ok(())
    }

    pub async fn insert(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
    ) -> Result<(), sqlx::Error> {
        for row in &self.providers {
            sqlx::query("INSERT INTO achievement_providers VALUES(?,?,?,?)")
                .bind(&row.id)
                .bind(&row.display_name)
                .bind(&row.provider_kind)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.preferences {
            sqlx::query("INSERT INTO achievement_provider_preferences VALUES(?,?,?)")
                .bind(&row.game_id)
                .bind(&row.provider_id)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.definitions {
            sqlx::query("INSERT INTO achievement_definitions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&row.game_id)
                .bind(&row.provider_id)
                .bind(&row.achievement_id)
                .bind(&row.display_name)
                .bind(&row.description)
                .bind(row.hidden)
                .bind(&row.icon_url)
                .bind(&row.icon_locked_url)
                .bind(&row.icon_path)
                .bind(&row.icon_locked_path)
                .bind(row.global_percent)
                .bind(row.observed_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.observations {
            sqlx::query("INSERT INTO achievement_observations VALUES(?,?,?,?,?,?,?,?,?)")
                .bind(&row.game_id)
                .bind(&row.provider_id)
                .bind(&row.achievement_id)
                .bind(&row.evidence_kind)
                .bind(&row.unlock_state)
                .bind(row.unlocked_at)
                .bind(row.progress_current)
                .bind(row.progress_target)
                .bind(row.observed_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.sync_states {
            sqlx::query("INSERT INTO achievement_sync_state VALUES(?,?,?,?,?,?,?,?,?)")
                .bind(&row.game_id)
                .bind(&row.provider_id)
                .bind(&row.state)
                .bind(&row.completeness)
                .bind(&row.error_code)
                .bind(&row.error_message)
                .bind(row.last_attempt_at)
                .bind(row.last_success_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for reversing in [false, true] {
            for row in self
                .corrections
                .iter()
                .filter(|row| row.reverses_id.is_some() == reversing)
            {
                sqlx::query("INSERT INTO achievement_user_corrections VALUES(?,?,?,?,?,?,?,?)")
                    .bind(&row.id)
                    .bind(&row.game_id)
                    .bind(&row.provider_id)
                    .bind(&row.achievement_id)
                    .bind(&row.unlock_state)
                    .bind(&row.reason)
                    .bind(row.created_at)
                    .bind(&row.reverses_id)
                    .execute(&mut **transaction)
                    .await?;
            }
        }
        for row in &self.local_rules {
            sqlx::query("INSERT INTO local_achievement_rules VALUES(?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&row.id)
                .bind(&row.game_id)
                .bind(&row.provider_id)
                .bind(&row.achievement_id)
                .bind(&row.rule_kind)
                .bind(&row.evidence_path)
                .bind(&row.configuration_json)
                .bind(row.enabled)
                .bind(row.approved_at)
                .bind(row.created_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.custom_definitions {
            sqlx::query("INSERT INTO achievement_custom_definitions VALUES(?,?,?,?,?,?,?,?,?,?)")
                .bind(&row.game_id)
                .bind(&row.achievement_id)
                .bind(&row.display_name)
                .bind(&row.description)
                .bind(row.hidden)
                .bind(&row.icon_kind)
                .bind(&row.icon_ref)
                .bind(row.position)
                .bind(row.created_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.manual_unlocks {
            sqlx::query("INSERT INTO achievement_manual_unlocks VALUES(?,?,?,?,?,?)")
                .bind(&row.game_id)
                .bind(&row.source)
                .bind(&row.achievement_id)
                .bind(row.unlocked_at)
                .bind(row.created_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        Ok(())
    }

    pub fn record_count(&self) -> usize {
        self.providers.len()
            + self.preferences.len()
            + self.definitions.len()
            + self.observations.len()
            + self.sync_states.len()
            + self.corrections.len()
            + self.local_rules.len()
            + self.custom_definitions.len()
            + self.manual_unlocks.len()
    }
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementProviderSnapshot {
    pub id: String,
    pub display_name: String,
    pub provider_kind: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementPreferenceSnapshot {
    pub game_id: String,
    pub provider_id: Option<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementDefinitionSnapshot {
    pub game_id: String,
    pub provider_id: String,
    pub achievement_id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub hidden: bool,
    pub icon_url: Option<String>,
    pub icon_locked_url: Option<String>,
    pub icon_path: Option<String>,
    pub icon_locked_path: Option<String>,
    pub global_percent: Option<f64>,
    pub observed_at: i64,
}

#[derive(Clone, Debug, Deserialize, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementObservationSnapshot {
    pub game_id: String,
    pub provider_id: String,
    pub achievement_id: String,
    pub evidence_kind: String,
    pub unlock_state: String,
    pub unlocked_at: Option<i64>,
    pub progress_current: Option<f64>,
    pub progress_target: Option<f64>,
    pub observed_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementSyncSnapshot {
    pub game_id: String,
    pub provider_id: String,
    pub state: String,
    pub completeness: String,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub last_attempt_at: Option<i64>,
    pub last_success_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AchievementCorrectionSnapshot {
    pub id: String,
    pub game_id: String,
    pub provider_id: String,
    pub achievement_id: String,
    pub unlock_state: String,
    pub reason: String,
    pub created_at: i64,
    pub reverses_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalAchievementRuleSnapshot {
    pub id: String,
    pub game_id: String,
    pub provider_id: String,
    pub achievement_id: String,
    pub rule_kind: String,
    pub evidence_path: String,
    pub configuration_json: String,
    pub enabled: bool,
    pub approved_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomDefinitionSnapshot {
    pub game_id: String,
    pub achievement_id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub hidden: bool,
    pub icon_kind: String,
    pub icon_ref: Option<String>,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManualUnlockSnapshot {
    pub game_id: String,
    pub source: String,
    pub achievement_id: String,
    pub unlocked_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}
