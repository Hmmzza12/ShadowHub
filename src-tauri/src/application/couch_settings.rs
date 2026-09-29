use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

#[derive(Clone, Debug, Deserialize, Serialize, FromRow, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CouchSettings {
    pub startup_fullscreen: bool,
    pub deadzone: f64,
    pub bindings_json: String,
    pub allow_unmapped: bool,
}
impl Default for CouchSettings {
    fn default() -> Self {
        Self {
            startup_fullscreen: false,
            deadzone: 0.3,
            bindings_json: "[0,1,2,3,4,5,6,7,9,8]".into(),
            allow_unmapped: false,
        }
    }
}
impl CouchSettings {
    pub fn validate(&self) -> Result<(), &'static str> {
        let bindings: Vec<u8> = serde_json::from_str(&self.bindings_json)
            .map_err(|_| "Invalid controller bindings.")?;
        if !self.deadzone.is_finite()
            || !(0.15..=0.75).contains(&self.deadzone)
            || bindings.len() != 10
            || bindings.iter().any(|b| *b > 31 || (12..=15).contains(b))
            || bindings
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != 10
        {
            return Err(
                "Use ten distinct button indices (0 to 31, excluding reserved D-pad 12 to 15) and a deadzone from 0.15 to 0.75.",
            );
        }
        Ok(())
    }
    pub async fn load(pool: &SqlitePool) -> Result<Self, sqlx::Error> {
        let settings: Self = sqlx::query_as("SELECT startup_fullscreen,deadzone,bindings_json,allow_unmapped FROM couch_settings WHERE singleton=1").fetch_one(pool).await?;
        settings
            .validate()
            .map_err(|message| sqlx::Error::Protocol(message.into()))?;
        Ok(settings)
    }
    pub async fn save(&self, pool: &SqlitePool) -> Result<(), String> {
        self.validate()?;
        sqlx::query("UPDATE couch_settings SET startup_fullscreen=?,deadzone=?,bindings_json=?,allow_unmapped=? WHERE singleton=1")
            .bind(self.startup_fullscreen).bind(self.deadzone).bind(&self.bindings_json).bind(self.allow_unmapped)
            .execute(pool).await.map_err(|_| "Display preferences could not be saved.")?;
        Ok(())
    }
}
