use crate::application::{
    media_editor::MediaEditor,
    steam_art::cdn_url,
    store_service::{valid_id, HttpStoreFeed, StoreFeed},
    title_art::TitleArtService,
};
use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

/// One picture the artwork picker offers for a kind.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerCandidate {
    /// Where it comes from: "steam" (the Steam store; no key needed).
    pub source: &'static str,
    /// The game on that source whose picture it is.
    pub title: String,
    /// Its address on the source's own picture host.
    pub url: String,
    /// It is the picture in use now.
    pub current: bool,
}

/// The picker's kinds: cover, wide, background, logo, icon and square.
fn check_kind(kind: &str) -> Result<(), String> {
    matches!(kind, "cover" | "wide" | "hero" | "logo" | "icon" | "square")
        .then_some(())
        .ok_or_else(|| "That kind of image is not supported.".to_owned())
}

/// The pictures the artwork picker offers for one kind: the game's own page on Steam first (when it has one, or was
/// matched to one), then the Steam games a search by name finds. Only addresses on Steam's own picture host.
#[tauri::command]
pub async fn art_picker_candidates(
    game_id: String,
    kind: String,
    term: Option<String>,
    database: State<'_, crate::persistence::Database>,
    art: State<'_, TitleArtService>,
) -> Result<Vec<PickerCandidate>, String> {
    check_kind(&kind)?;
    let own: Option<(String, String)> = sqlx::query_as(
        "SELECT x.app_id, g.title FROM games g JOIN ( \
           SELECT gs.game_id AS game_id, gs.external_id AS app_id FROM game_sources gs \
             JOIN source_instances si ON si.id=gs.source_instance_id WHERE si.source_type_id='steam' \
           UNION ALL SELECT game_id, store_app_id FROM art_matches WHERE linked=1 \
         ) x ON x.game_id=g.id WHERE g.id=? LIMIT 1",
    )
    .bind(&game_id)
    .fetch_optional(database.pool())
    .await
    .map_err(|_| "The pictures could not be listed.".to_owned())?;
    let current: Option<String> = sqlx::query_scalar(
        "SELECT source_url FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1 \
         UNION ALL SELECT source_url FROM artwork_variants WHERE game_id=? AND kind=? LIMIT 1",
    )
    .bind(&game_id)
    .bind(&kind)
    .bind(&game_id)
    .bind(&kind)
    .fetch_optional(database.pool())
    .await
    .map_err(|_| "The pictures could not be listed.".to_owned())?;
    let mut apps: Vec<(String, String)> = own.into_iter().collect();
    let term = term.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    if let Some(term) = term {
        if term.chars().count() > 200 {
            return Err("That name is too long to search for.".into());
        }
        for found in art.search(&term).await?.into_iter().take(8) {
            if valid_id(&found.app_id) && !apps.iter().any(|(id, _)| *id == found.app_id) {
                apps.push((found.app_id, found.title));
            }
        }
    }
    // Newer games keep each picture in a folder named by a hash, which only Steam's browse service tells; the plain
    // address is the fallback (and what older games use).
    let ids: Vec<String> = apps.iter().map(|(id, _)| id.clone()).collect();
    let assets = match HttpStoreFeed::new() {
        Ok(feed) => feed.assets(&ids).await.unwrap_or_default(),
        Err(_) => HashMap::new(),
    };
    Ok(apps
        .into_iter()
        .filter_map(|(app_id, title)| {
            // Steam has no square art; its wide art is the store's header capsule.
            if kind == "square" {
                return None;
            }
            if kind == "wide" {
                let url = format!(
                    "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/{app_id}/header.jpg"
                );
                return Some(PickerCandidate {
                    source: "steam",
                    title,
                    current: current.as_deref() == Some(url.as_str()),
                    url,
                });
            }
            let plain = cdn_url(&app_id, &kind)?;
            let url = assets
                .get(&app_id)
                .and_then(|found| match kind.as_str() {
                    "cover" => found.portrait.clone(),
                    "hero" => found.hero.clone(),
                    "logo" => found.logo.clone(),
                    _ => found.icon.clone(),
                })
                .unwrap_or_else(|| plain.clone());
            Some(PickerCandidate {
                source: "steam",
                title,
                current: current.as_deref() == Some(url.as_str())
                    || current.as_deref() == Some(plain.as_str()),
                url,
            })
        })
        .collect())
}

/// Uses a picture the picker offered (a Steam picture) for one kind: it is the person's pick, kept across refreshes.
#[tauri::command]
pub async fn art_picker_apply_url(
    game_id: String,
    kind: String,
    url: String,
    editor: State<'_, MediaEditor>,
) -> Result<(), String> {
    check_kind(&kind)?;
    editor.set_from_url(&game_id, &kind, &url).await
}

/// Uses a picture pasted from the clipboard for one kind.
#[tauri::command]
pub async fn art_picker_apply_bytes(
    request: tauri::ipc::Request<'_>,
    editor: State<'_, MediaEditor>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No picture was given.".into());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let (Some(game), Some(kind)) = (header("x-game-id"), header("x-kind")) else {
        return Err("No picture was given.".into());
    };
    check_kind(&kind)?;
    editor.set_from_bytes(&game, &kind, bytes.clone()).await
}

// ---- SteamGridDB (Round 3C): only with the person's own key ----

use crate::application::{
    media_editor::{ArtworkCredit, SgdbPick},
    sgdb_browser::{SgdbBrowser, SgdbFilters, SgdbGame, SgdbImage},
};

/// What the picker needs to know first: whether a key is saved, the Steam app the game is (when known) and
/// the SteamGridDB game for it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SgdbStart {
    pub has_key: bool,
    pub steam_app_id: Option<u32>,
    pub game: Option<SgdbGame>,
}

#[tauri::command]
pub async fn sgdb_start(
    game_id: String,
    database: State<'_, crate::persistence::Database>,
    browser: State<'_, SgdbBrowser>,
) -> Result<SgdbStart, String> {
    let has_key = browser.key_state()?;
    let app: Option<String> = sqlx::query_scalar(
        "SELECT app_id FROM ( \
           SELECT gs.external_id AS app_id, 0 AS ord FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
           WHERE si.source_type_id='steam' AND gs.game_id=?1 \
           UNION ALL SELECT store_app_id, 1 FROM art_matches WHERE game_id=?1 AND linked=1 \
         ) ORDER BY ord LIMIT 1",
    )
    .bind(&game_id)
    .fetch_optional(database.pool())
    .await
    .map_err(|_| "sgdb_unreachable".to_owned())?;
    let steam_app_id = app
        .and_then(|id| id.trim().parse::<u32>().ok())
        .filter(|id| *id > 0);
    let game = match (has_key, steam_app_id) {
        (true, Some(app)) => browser.game_for_steam(app).await?,
        _ => None,
    };
    Ok(SgdbStart {
        has_key,
        steam_app_id,
        game,
    })
}

#[tauri::command]
pub async fn sgdb_search(
    term: String,
    browser: State<'_, SgdbBrowser>,
) -> Result<Vec<SgdbGame>, String> {
    browser.search(&term).await
}

/// One page of a SteamGridDB game's pictures for a kind. The content flags come from the person's
/// settings, never from the page.
#[tauri::command]
pub async fn sgdb_images(
    sgdb_game_id: u64,
    kind: String,
    mut filters: SgdbFilters,
    database: State<'_, crate::persistence::Database>,
    browser: State<'_, SgdbBrowser>,
) -> Result<Vec<SgdbImage>, String> {
    check_kind(&kind).map_err(|_| "sgdb_bad_kind".to_owned())?;
    let prefs = preferences(database.pool()).await?;
    filters.show_nsfw = prefs.show_nsfw;
    filters.show_humor = prefs.show_humor;
    filters.show_epilepsy = prefs.show_epilepsy;
    browser.images(sgdb_game_id, &kind, &filters).await
}

#[tauri::command]
pub async fn sgdb_apply(
    game_id: String,
    kind: String,
    pick: SgdbPick,
    editor: State<'_, MediaEditor>,
) -> Result<(), String> {
    check_kind(&kind)?;
    editor.set_from_sgdb(&game_id, &kind, &pick).await
}

/// "Art by ... · SteamGridDB" for each kind that has a SteamGridDB pick.
#[tauri::command]
pub async fn artwork_credits(
    game_id: String,
    editor: State<'_, MediaEditor>,
) -> Result<Vec<ArtworkCredit>, String> {
    editor.credits(&game_id).await
}

/// A game's Wide or Square picture (empty when none was picked).
#[tauri::command]
pub async fn artwork_variant_bytes(
    game_id: String,
    kind: String,
    editor: State<'_, MediaEditor>,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(
        editor.variant_bytes(&game_id, &kind).await?,
    ))
}

/// An animated original (`animated/<hash>.<ext>`), for the page to play.
#[tauri::command]
pub fn artwork_animated_bytes(
    relative_path: String,
    editor: State<'_, MediaEditor>,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(
        editor.animated_bytes(&relative_path)?,
    ))
}

#[derive(Clone, Debug, Serialize, serde::Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtworkPreferences {
    /// "always", "hover" (on hover or focus) or "never".
    pub animated: String,
    pub show_nsfw: bool,
    pub show_humor: bool,
    pub show_epilepsy: bool,
}

async fn preferences(pool: &sqlx::SqlitePool) -> Result<ArtworkPreferences, String> {
    sqlx::query_as(
        "SELECT animated,show_nsfw,show_humor,show_epilepsy FROM artwork_preferences WHERE singleton=1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|_| "The artwork settings could not be read.".to_owned())
    .map(|row| {
        row.unwrap_or(ArtworkPreferences {
            animated: "hover".into(),
            show_nsfw: false,
            show_humor: false,
            show_epilepsy: false,
        })
    })
}

#[tauri::command]
pub async fn artwork_preferences(
    database: State<'_, crate::persistence::Database>,
) -> Result<ArtworkPreferences, String> {
    preferences(database.pool()).await
}

/// Saves the artwork settings. Showing epilepsy-flagged images needs `epilepsy_confirmed` (the page
/// shows the warning first).
#[tauri::command]
pub async fn set_artwork_preferences(
    preferences: ArtworkPreferences,
    epilepsy_confirmed: bool,
    database: State<'_, crate::persistence::Database>,
) -> Result<(), String> {
    if !matches!(preferences.animated.as_str(), "always" | "hover" | "never") {
        return Err("That animated artwork setting is not supported.".into());
    }
    if preferences.show_epilepsy && !epilepsy_confirmed {
        return Err("Confirm the warning before showing images flagged for epilepsy.".into());
    }
    sqlx::query(
        "INSERT INTO artwork_preferences(singleton,animated,show_nsfw,show_humor,show_epilepsy,updated_at) VALUES(1,?,?,?,?,?) \
         ON CONFLICT(singleton) DO UPDATE SET animated=excluded.animated,show_nsfw=excluded.show_nsfw,show_humor=excluded.show_humor, \
         show_epilepsy=excluded.show_epilepsy,updated_at=excluded.updated_at",
    )
    .bind(&preferences.animated)
    .bind(preferences.show_nsfw)
    .bind(preferences.show_humor)
    .bind(preferences.show_epilepsy)
    .bind(crate::persistence::playtime::now_ms().unwrap_or(0))
    .execute(database.pool())
    .await
    .map_err(|_| "The artwork settings could not be saved.".to_owned())?;
    crate::events::notify("artwork");
    Ok(())
}

/// The games that have a Wide (or Square) pick, so a long library asks for pictures only where there are some.
#[tauri::command]
pub async fn artwork_variant_games(
    kind: String,
    database: State<'_, crate::persistence::Database>,
) -> Result<Vec<String>, String> {
    if !matches!(kind.as_str(), "wide" | "square") {
        return Err("That kind of image is not supported.".into());
    }
    sqlx::query_scalar("SELECT game_id FROM artwork_variants WHERE kind=? ORDER BY game_id")
        .bind(&kind)
        .fetch_all(database.pool())
        .await
        .map_err(|_| "The pictures could not be listed.".to_owned())
}

/// Opens SteamGridDB's API key page in the default browser.
#[tauri::command]
pub fn sgdb_open_api_page() -> Result<(), String> {
    crate::infrastructure::external_lookup::open_steamgriddb_api_page()
}

/// What saving a SteamGridDB key did.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SgdbKeySaved {
    /// SteamGridDB accepted the key (false: saved without asking, because SteamGridDB could not be reached).
    pub checked: bool,
}

/// Saves the person's SteamGridDB key after asking SteamGridDB whether it works. Spaces and line breaks
/// from a paste are dropped. A refused key is not saved (`sgdb_refused`). The key is never logged.
#[tauri::command]
pub async fn sgdb_save_key(
    key: String,
    browser: State<'_, SgdbBrowser>,
    settings: State<'_, crate::providers::settings::ProviderSettings>,
    metadata: State<'_, crate::application::metadata_service::MetadataService>,
) -> Result<SgdbKeySaved, String> {
    let key: String = key.chars().filter(|c| !c.is_whitespace()).collect();
    if key.len() < 8
        || key.len() > 512
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("sgdb_bad_format".into());
    }
    let checked = match browser.check_key(&key).await {
        Ok(true) => true,
        Ok(false) => return Err("sgdb_refused".into()),
        Err(error) if error == "sgdb_unreachable" || error == "sgdb_rate_limited" => false,
        Err(error) => return Err(error),
    };
    metadata.cancel().await?;
    settings
        .save("steamgriddb", "", &key)
        .map_err(|_| "sgdb_keychain".to_owned())?;
    Ok(SgdbKeySaved { checked })
}

/// Removes the saved SteamGridDB key.
#[tauri::command]
pub async fn sgdb_remove_key(
    settings: State<'_, crate::providers::settings::ProviderSettings>,
    metadata: State<'_, crate::application::metadata_service::MetadataService>,
) -> Result<(), String> {
    metadata.cancel().await?;
    settings
        .remove("steamgriddb")
        .map_err(|_| "sgdb_keychain".to_owned())
}
