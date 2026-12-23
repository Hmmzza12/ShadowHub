use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

#[derive(Clone, Debug, Deserialize, Serialize, FromRow, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CouchSettings {
    pub startup_fullscreen: bool,
    pub deadzone: f64,
    pub bindings_json: String,
    pub allow_unmapped: bool,
    /// TV Home layout; None follows the theme (D44).
    #[serde(default)]
    pub tv_layout: Option<String>,
    /// TV Library style ("portrait" or "landscape"); None follows the theme.
    #[serde(default)]
    pub tv_library_style: Option<String>,
    /// Controller rumble; always off while a game runs and in performance mode.
    #[serde(default = "rumble_on")]
    pub rumble: bool,
    /// The top bar ("icons" or "tabs"); None follows the theme.
    #[serde(default)]
    pub tv_top_bar: Option<String>,
    /// Spotlight: the focused tile opens to a landscape picture.
    #[serde(default = "rumble_on")]
    pub tv_landscape_focus: bool,
    /// Shadow Mode opens by itself when a controller is connected.
    #[serde(default = "rumble_on")]
    pub open_on_connect: bool,
    /// Shadow Mode: a game's trailer plays, without sound, behind its page after a moment.
    #[serde(default = "rumble_on")]
    pub background_trailers: bool,
}

fn rumble_on() -> bool {
    true
}
impl Default for CouchSettings {
    fn default() -> Self {
        Self {
            startup_fullscreen: false,
            deadzone: 0.3,
            bindings_json: "[0,1,2,3,4,5,6,7,9,8]".into(),
            allow_unmapped: false,
            tv_layout: None,
            tv_library_style: None,
            rumble: true,
            tv_top_bar: None,
            tv_landscape_focus: true,
            open_on_connect: true,
            background_trailers: true,
        }
    }
}
impl CouchSettings {
    pub fn validate(&self) -> Result<(), &'static str> {
        let bindings: Vec<u8> = serde_json::from_str(&self.bindings_json)
            .map_err(|_| "Invalid controller bindings.")?;
        if self.tv_layout.as_deref().is_some_and(|layout| {
            !matches!(
                layout,
                "spotlight" | "rows" | "inspector" | "shelf" | "wall"
            )
        }) || self
            .tv_library_style
            .as_deref()
            .is_some_and(|style| !matches!(style, "portrait" | "landscape"))
            || self
                .tv_top_bar
                .as_deref()
                .is_some_and(|bar| !matches!(bar, "icons" | "tabs"))
        {
            return Err("That TV layout is not available.");
        }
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
        let settings: Self = sqlx::query_as("SELECT startup_fullscreen,deadzone,bindings_json,allow_unmapped,tv_layout,tv_library_style,rumble,tv_top_bar,tv_landscape_focus,open_on_connect,background_trailers FROM couch_settings WHERE singleton=1").fetch_one(pool).await?;
        settings
            .validate()
            .map_err(|message| sqlx::Error::Protocol(message.into()))?;
        Ok(settings)
    }
    pub async fn save(&self, pool: &SqlitePool) -> Result<(), String> {
        self.validate()?;
        sqlx::query("UPDATE couch_settings SET startup_fullscreen=?,deadzone=?,bindings_json=?,allow_unmapped=?,tv_layout=?,tv_library_style=?,rumble=?,tv_top_bar=?,tv_landscape_focus=?,open_on_connect=?,background_trailers=? WHERE singleton=1")
            .bind(self.startup_fullscreen).bind(self.deadzone).bind(&self.bindings_json).bind(self.allow_unmapped)
            .bind(&self.tv_layout).bind(&self.tv_library_style).bind(self.rumble)
            .bind(&self.tv_top_bar).bind(self.tv_landscape_focus)
            .bind(self.open_on_connect).bind(self.background_trailers)
            .execute(pool).await.map_err(|_| "Display preferences could not be saved.")?;
        Ok(())
    }
}
