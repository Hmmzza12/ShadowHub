use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, Transaction};

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EmulationSnapshot {
    pub profiles: Vec<EmulatorProfileSnapshot>,
    pub rom_sources: Vec<RomSourceSnapshot>,
    pub rom_groups: Vec<RomGroupSnapshot>,
    pub rom_files: Vec<RomFileSnapshot>,
    pub launch_preferences: Vec<RomLaunchPreferenceSnapshot>,
}

impl EmulationSnapshot {
    pub async fn export(transaction: &mut Transaction<'_, Sqlite>) -> Result<Self, sqlx::Error> {
        Ok(Self {
            profiles: sqlx::query_as("SELECT * FROM emulator_profiles ORDER BY id")
                .fetch_all(&mut **transaction)
                .await?,
            rom_sources: sqlx::query_as("SELECT * FROM rom_sources ORDER BY id")
                .fetch_all(&mut **transaction)
                .await?,
            rom_groups: sqlx::query_as("SELECT * FROM rom_groups ORDER BY id")
                .fetch_all(&mut **transaction)
                .await?,
            rom_files: sqlx::query_as("SELECT * FROM rom_files ORDER BY id")
                .fetch_all(&mut **transaction)
                .await?,
            launch_preferences: sqlx::query_as(
                "SELECT * FROM rom_launch_preferences ORDER BY rom_group_id",
            )
            .fetch_all(&mut **transaction)
            .await?,
        })
    }

    pub async fn clear(transaction: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
        for statement in [
            "DELETE FROM rom_launch_preferences",
            "DELETE FROM rom_files",
            "DELETE FROM rom_groups",
            "DELETE FROM rom_sources",
            "DELETE FROM emulator_profiles",
        ] {
            sqlx::query(statement).execute(&mut **transaction).await?;
        }
        Ok(())
    }

    pub async fn insert(
        &self,
        transaction: &mut Transaction<'_, Sqlite>,
    ) -> Result<(), sqlx::Error> {
        for row in &self.profiles {
            sqlx::query("INSERT INTO emulator_profiles VALUES(?,?,?,?,?,?,?,?,?,?)")
                .bind(&row.id)
                .bind(&row.name)
                .bind(&row.preset_kind)
                .bind(&row.platform)
                .bind(&row.executable_path)
                .bind(&row.argument_template)
                .bind(&row.working_directory)
                .bind(&row.supported_extensions_json)
                .bind(row.created_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.rom_sources {
            sqlx::query("INSERT INTO rom_sources VALUES(?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&row.id)
                .bind(&row.label)
                .bind(&row.directory_path)
                .bind(&row.directory_key)
                .bind(&row.platform)
                .bind(&row.emulator_profile_id)
                .bind(&row.supported_extensions_json)
                .bind(row.recursive)
                .bind(row.enabled)
                .bind(row.created_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.rom_groups {
            sqlx::query("INSERT INTO rom_groups VALUES(?,?,?,?,?,?,?)")
                .bind(&row.id)
                .bind(&row.rom_source_id)
                .bind(&row.group_key)
                .bind(&row.imported_title)
                .bind(&row.user_title_override)
                .bind(row.created_at)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.rom_files {
            sqlx::query("INSERT INTO rom_files VALUES(?,?,?,?,?,?,?,?,?,?,?)")
                .bind(&row.id)
                .bind(&row.rom_source_id)
                .bind(&row.rom_group_id)
                .bind(&row.relative_path)
                .bind(&row.normalized_relative_path)
                .bind(row.file_size)
                .bind(row.modified_at)
                .bind(row.disc_number)
                .bind(row.is_playlist)
                .bind(row.available)
                .bind(row.last_seen_at)
                .execute(&mut **transaction)
                .await?;
        }
        for row in &self.launch_preferences {
            sqlx::query("INSERT INTO rom_launch_preferences VALUES(?,?,?,?)")
                .bind(&row.rom_group_id)
                .bind(&row.emulator_profile_id)
                .bind(&row.rom_file_id)
                .bind(row.updated_at)
                .execute(&mut **transaction)
                .await?;
        }
        Ok(())
    }

    pub fn record_count(&self) -> usize {
        self.profiles.len()
            + self.rom_sources.len()
            + self.rom_groups.len()
            + self.rom_files.len()
            + self.launch_preferences.len()
    }
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EmulatorProfileSnapshot {
    pub id: String,
    pub name: String,
    pub preset_kind: Option<String>,
    pub platform: String,
    pub executable_path: String,
    pub argument_template: String,
    pub working_directory: Option<String>,
    pub supported_extensions_json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RomSourceSnapshot {
    pub id: String,
    pub label: String,
    pub directory_path: String,
    pub directory_key: String,
    pub platform: String,
    pub emulator_profile_id: String,
    pub supported_extensions_json: String,
    pub recursive: bool,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RomGroupSnapshot {
    pub id: String,
    pub rom_source_id: String,
    pub group_key: String,
    pub imported_title: String,
    pub user_title_override: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RomFileSnapshot {
    pub id: String,
    pub rom_source_id: String,
    pub rom_group_id: String,
    pub relative_path: String,
    pub normalized_relative_path: String,
    pub file_size: i64,
    pub modified_at: i64,
    pub disc_number: Option<i64>,
    pub is_playlist: bool,
    pub available: bool,
    pub last_seen_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, FromRow, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RomLaunchPreferenceSnapshot {
    pub rom_group_id: String,
    pub emulator_profile_id: String,
    pub rom_file_id: String,
    pub updated_at: i64,
}
