use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool};

/// This PC's own interface preferences (Settings, phase 5.7). Not synced to Cloud.
#[derive(Clone, Debug, Deserialize, Serialize, FromRow, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UiPreferences {
    /// "Reduce motion: Off": animate even when Windows asks for less motion. This is the default (D70).
    pub motion_ignore_system: bool,
    /// No animations, no rumble (lighter artwork follows with game-running mode).
    pub performance_mode: bool,
    /// TV: A on a game opens its details; when off, A plays and X opens details.
    pub open_details_first: bool,
    /// Key hints: "auto" follows the pad used last (D27), or always "xbox", "playstation", "keyboard".
    pub hint_style: String,
    /// Holding ≡ opens TV mode's power menu.
    pub hold_power_menu: bool,
    /// What the window does when a game starts, on the desktop and in TV mode (D39).
    pub launch_window_desktop: String,
    pub launch_window_tv: String,
    /// Interface sounds (D2): stored now, played once sounds exist.
    pub sound_enabled: bool,
    pub sound_volume: i64,
    pub sound_where: String,
    /// D53: the full sidebar stays open over the content (the rail is the default).
    #[serde(default)]
    pub sidebar_pinned: bool,
    /// D56: Studio's player bar is shown (on by default; only Studio has one).
    #[serde(default = "player_bar_default")]
    pub player_bar: bool,
    /// D61: which Aurora palette this PC uses, "graphite" (dark) or "silver" (light).
    #[serde(default = "aurora_palette_default")]
    pub aurora_palette: String,
    /// D65: what Glass shows behind its panels on the desktop, "art" (the current game's) or "desktop" (Mica).
    #[serde(default = "glass_background_default")]
    pub glass_background: String,
    /// D65: how much of that background shows through, "calm" (easier to read) or "strong".
    #[serde(default = "glass_strength_default")]
    pub glass_strength: String,
    /// D66: the short logo plays every time the app starts (on by default).
    #[serde(default = "startup_animation_default")]
    pub startup_animation: bool,
    /// D68: library tiles are "clean" (cover art only) or "detailed" (a slim strip under the art; where new
    /// users start, see migration 0059).
    #[serde(default = "library_tiles_default")]
    pub library_tiles: String,
    /// A game's own logo stands in for its name on its page and in the library's side panel (on by default).
    #[serde(default = "game_logos_default")]
    pub game_logos: bool,
}

fn game_logos_default() -> bool {
    true
}

fn startup_animation_default() -> bool {
    true
}

fn library_tiles_default() -> String {
    "detailed".into()
}

fn glass_background_default() -> String {
    "art".into()
}

fn glass_strength_default() -> String {
    "calm".into()
}

fn aurora_palette_default() -> String {
    "graphite".into()
}

fn player_bar_default() -> bool {
    true
}

impl Default for UiPreferences {
    fn default() -> Self {
        Self {
            motion_ignore_system: true,
            performance_mode: false,
            open_details_first: true,
            hint_style: "auto".into(),
            hold_power_menu: true,
            launch_window_desktop: "stay".into(),
            launch_window_tv: "minimize".into(),
            sound_enabled: true,
            sound_volume: 60,
            sound_where: "tv".into(),
            sidebar_pinned: false,
            player_bar: true,
            aurora_palette: aurora_palette_default(),
            glass_background: glass_background_default(),
            glass_strength: glass_strength_default(),
            startup_animation: startup_animation_default(),
            library_tiles: library_tiles_default(),
            game_logos: game_logos_default(),
        }
    }
}

const SELECT: &str = "SELECT motion_ignore_system,performance_mode,open_details_first,hint_style,\
     hold_power_menu,launch_window_desktop,launch_window_tv,sound_enabled,sound_volume,sound_where,\
     sidebar_pinned,player_bar,aurora_palette,glass_background,glass_strength,startup_animation,library_tiles,game_logos FROM ui_preferences WHERE singleton=1";

/// Whether this PC still shows the welcome (onboarding, 5.9): "pending" or "done".
pub async fn onboarding(pool: &SqlitePool) -> Result<String, String> {
    sqlx::query_scalar("SELECT onboarding FROM ui_preferences WHERE singleton=1")
        .fetch_one(pool)
        .await
        .map_err(|_| "Settings could not be read.".to_owned())
}

pub async fn set_onboarding(pool: &SqlitePool, state: &str) -> Result<(), String> {
    if !matches!(state, "pending" | "done") {
        return Err("That setting is not available.".into());
    }
    sqlx::query("UPDATE ui_preferences SET onboarding=? WHERE singleton=1")
        .bind(state)
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|_| "Settings could not be saved.".to_owned())
}

/// Developer options (System): shows Extensions, Local achievement packs and Save rules. A setting of this
/// PC only, kept apart from the preferences a library snapshot carries.
pub async fn developer_options(pool: &SqlitePool) -> Result<bool, String> {
    sqlx::query_scalar("SELECT developer_options FROM ui_preferences WHERE singleton=1")
        .fetch_one(pool)
        .await
        .map_err(|_| "Settings could not be read.".to_owned())
}

pub async fn set_developer_options(pool: &SqlitePool, on: bool) -> Result<(), String> {
    sqlx::query("UPDATE ui_preferences SET developer_options=? WHERE singleton=1")
        .bind(on)
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|_| "Settings could not be saved.".to_owned())
}

impl UiPreferences {
    pub fn validate(&self) -> Result<(), &'static str> {
        let window = |value: &str| matches!(value, "stay" | "minimize");
        if !matches!(
            self.hint_style.as_str(),
            "auto" | "xbox" | "playstation" | "keyboard"
        ) || !window(&self.launch_window_desktop)
            || !window(&self.launch_window_tv)
            || !matches!(self.sound_where.as_str(), "tv" | "everywhere")
            || !matches!(self.aurora_palette.as_str(), "graphite" | "silver")
            || !matches!(self.glass_background.as_str(), "art" | "desktop")
            || !matches!(self.glass_strength.as_str(), "calm" | "strong")
            || !matches!(self.library_tiles.as_str(), "clean" | "detailed")
            || !(0..=100).contains(&self.sound_volume)
        {
            return Err("That setting is not available.");
        }
        Ok(())
    }

    pub async fn load(pool: &SqlitePool) -> Result<Self, String> {
        let unreadable = |_| "Settings could not be read.".to_owned();
        let preferences: Self = sqlx::query_as(SELECT)
            .fetch_one(pool)
            .await
            .map_err(unreadable)?;
        preferences.validate()?;
        Ok(preferences)
    }

    pub async fn save(&self, pool: &SqlitePool) -> Result<(), String> {
        let mut connection = pool
            .acquire()
            .await
            .map_err(|_| "Settings could not be saved.".to_owned())?;
        self.write(&mut connection).await
    }

    /// Writes all preferences (also used when a library snapshot is restored).
    pub async fn write(&self, executor: &mut sqlx::SqliteConnection) -> Result<(), String> {
        self.validate()?;
        sqlx::query::<Sqlite>(
            "UPDATE ui_preferences SET motion_ignore_system=?,performance_mode=?,\
             open_details_first=?,hint_style=?,hold_power_menu=?,launch_window_desktop=?,\
             launch_window_tv=?,sound_enabled=?,sound_volume=?,sound_where=?,sidebar_pinned=?,player_bar=?,aurora_palette=?,glass_background=?,glass_strength=?,startup_animation=?,library_tiles=?,game_logos=? WHERE singleton=1",
        )
        .bind(self.motion_ignore_system)
        .bind(self.performance_mode)
        .bind(self.open_details_first)
        .bind(&self.hint_style)
        .bind(self.hold_power_menu)
        .bind(&self.launch_window_desktop)
        .bind(&self.launch_window_tv)
        .bind(self.sound_enabled)
        .bind(self.sound_volume)
        .bind(&self.sound_where)
        .bind(self.sidebar_pinned)
        .bind(self.player_bar)
        .bind(&self.aurora_palette)
        .bind(&self.glass_background)
        .bind(&self.glass_strength)
        .bind(self.startup_animation)
        .bind(&self.library_tiles)
        .bind(self.game_logos)
        .execute(executor)
        .await
        .map_err(|_| "Settings could not be saved.".to_owned())?;
        Ok(())
    }

    /// The preferences inside an open transaction (library snapshots).
    pub async fn read(executor: &mut sqlx::SqliteConnection) -> Result<Self, sqlx::Error> {
        sqlx::query_as(SELECT).fetch_one(executor).await
    }
}
