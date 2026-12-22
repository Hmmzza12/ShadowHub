use crate::application::{
    media_editor::MediaEditor,
    steam_art::cdn_url,
    store_service::{valid_id, HttpStoreFeed, StoreFeed},
    title_art::TitleArtService,
    web_images::WebImages,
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
    web: State<'_, WebImages>,
) -> Result<(), String> {
    check_kind(&kind)?;
    if crate::persistence::metadata_snapshot::validate_artwork_url(&url).is_ok() {
        return editor.set_from_url(&game_id, &kind, &url).await;
    }
    // A link to another site (pasted or dropped): from the public internet only, kept as a web pick.
    let bytes = web.download(&url).await?;
    let domain = crate::application::web_images::domain_of(&url).unwrap_or_default();
    editor.set_from_web(&game_id, &kind, bytes, &domain).await
}

/// Searches the web for pictures (DuckDuckGo, else Google Images; SafeSearch on). Only when the person
/// opens the Web tab or presses Search; at least two seconds apart.
#[tauri::command]
pub async fn web_image_search(
    query: String,
    web: State<'_, WebImages>,
) -> Result<Vec<crate::application::web_images::WebImage>, String> {
    web.search(&query).await
}

/// A web result's thumbnail, converted and not stored.
#[tauri::command]
pub async fn web_image_thumbnail(
    url: String,
    web: State<'_, WebImages>,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(web.thumbnail(&url).await?))
}

/// A web result as Apply would keep it for this kind (downloaded from the public internet, not stored).
#[tauri::command]
pub async fn web_image_preview(
    kind: String,
    url: String,
    web: State<'_, WebImages>,
) -> Result<tauri::ipc::Response, String> {
    check_kind(&kind)?;
    let bytes = web.download(&url).await?;
    let size = crate::application::media_editor::fit(&kind);
    let png = tokio::task::spawn_blocking(move || {
        crate::infrastructure::artwork::convert_pick(&bytes, size)
    })
    .await
    .map_err(|_| "This picture could not be opened.".to_owned())??;
    Ok(tauri::ipc::Response::new(png))
}

/// Uses a web result for one kind. The page's site (else the picture's) is kept as its attribution.
#[tauri::command]
pub async fn web_image_apply(
    game_id: String,
    kind: String,
    url: String,
    page: Option<String>,
    editor: State<'_, MediaEditor>,
    web: State<'_, WebImages>,
) -> Result<(), String> {
    check_kind(&kind)?;
    let bytes = web.download(&url).await?;
    let domain = page
        .as_deref()
        .and_then(crate::application::web_images::domain_of)
        .or_else(|| crate::application::web_images::domain_of(&url))
        .unwrap_or_default();
    editor.set_from_web(&game_id, &kind, bytes, &domain).await
}

/// Opens the same image search in the browser (when the picker's search cannot answer).
#[tauri::command]
pub fn web_image_open_search(query: String) -> Result<(), String> {
    crate::infrastructure::external_lookup::open_web_image_search(&query)
}

/// The official pictures of the game's own stores (Epic's local catalog, GOG's public product data), every
/// kind at once; empty when its stores have none, and the picker then hides the Store tab.
#[tauri::command]
pub async fn art_picker_store(
    game_id: String,
    database: State<'_, crate::persistence::Database>,
    store: State<'_, crate::application::store_art::StoreArt>,
) -> Result<Vec<crate::application::store_art::StoreImage>, String> {
    let sources: Vec<(String, String)> = sqlx::query_as(
        "SELECT si.source_type_id, gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
         WHERE gs.game_id=? AND si.source_type_id IN ('epic','gog') ORDER BY gs.id",
    )
    .bind(&game_id)
    .fetch_all(database.pool())
    .await
    .map_err(|_| "The store's pictures could not be listed.".to_owned())?;
    Ok(store.images(&sources).await)
}

/// A picture the picker offers (Steam's or SteamGridDB's), converted as Apply would keep it for this kind.
#[tauri::command]
pub async fn art_picker_preview(
    kind: String,
    url: String,
    editor: State<'_, MediaEditor>,
) -> Result<tauri::ipc::Response, String> {
    check_kind(&kind)?;
    Ok(tauri::ipc::Response::new(
        editor.preview(&kind, &url).await?,
    ))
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

/// What the picker needs to know first: whether a key is saved, the Steam app the game is (when known), the
/// SteamGridDB game for it and how it was found: `steam`, `egs`, `gog`, `uplay`, `origin` or `bnet` (the
/// game's own store ID), `store` (its Steam Store match) or `name`. A game added by hand is matched by the
/// person, with the chooser.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SgdbStart {
    pub has_key: bool,
    pub steam_app_id: Option<u32>,
    pub game: Option<SgdbGame>,
    pub matched_by: Option<&'static str>,
    pub added_by_hand: bool,
}

/// The SteamGridDB platform and ID for one of the game's store sources: Epic's app name (the third part of
/// `[namespace, catalogItemId, appName]`), GOG's product ID, Ubisoft's launcher ID, EA's offer ID,
/// Battle.net's product code or the Steam app.
fn sgdb_platform(source_type: &str, external_id: &str) -> Option<(&'static str, String)> {
    let id = external_id.trim();
    match source_type {
        "steam" => Some(("steam", id.to_owned())),
        "epic" => serde_json::from_str::<Vec<String>>(id)
            .ok()?
            .get(2)
            .filter(|name| !name.is_empty())
            .map(|name| ("egs", name.clone())),
        "gog" => Some(("gog", id.to_owned())),
        "ubisoft" => Some(("uplay", id.to_owned())),
        "ea" => Some(("origin", id.to_owned())),
        "battle-net" => Some(("bnet", id.to_owned())),
        _ => None,
    }
}

/// Errors that end the lookup (no key, a refused key, a rate limit, the keychain); anything else only means
/// this ID found nothing and the next way is tried.
fn sgdb_stops(error: &str) -> bool {
    matches!(
        error,
        "sgdb_no_key" | "sgdb_bad_key" | "sgdb_rate_limited" | "sgdb_keychain"
    )
}

#[tauri::command]
pub async fn sgdb_start(
    game_id: String,
    database: State<'_, crate::persistence::Database>,
    browser: State<'_, SgdbBrowser>,
) -> Result<SgdbStart, String> {
    let has_key = browser.key_state()?;
    let read = |_| "sgdb_unreachable".to_owned();
    let pool = database.pool();
    let sources: Vec<(String, String)> = sqlx::query_as(
        "SELECT si.source_type_id, gs.external_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
         WHERE gs.game_id=? ORDER BY gs.id",
    )
    .bind(&game_id)
    .fetch_all(pool)
    .await
    .map_err(read)?;
    let store_match: Option<String> = sqlx::query_scalar(
        "SELECT store_app_id FROM art_matches WHERE game_id=? AND linked=1 ORDER BY chosen DESC LIMIT 1",
    )
    .bind(&game_id)
    .fetch_optional(pool)
    .await
    .map_err(read)?;
    let chosen: Option<String> = sqlx::query_scalar(
        "SELECT match_id FROM provider_matches WHERE game_id=? AND provider_id='steamgriddb' AND manual=1 AND disabled=0",
    )
    .bind(&game_id)
    .fetch_optional(pool)
    .await
    .map_err(read)?
    .flatten();
    let title: Option<String> = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
        .bind(&game_id)
        .fetch_optional(pool)
        .await
        .map_err(read)?;
    let app_number = |id: &str| id.trim().parse::<u32>().ok().filter(|id| *id > 0);
    let steam_app_id = sources
        .iter()
        .find(|(kind, _)| kind == "steam")
        .and_then(|(_, id)| app_number(id))
        .or_else(|| store_match.as_deref().and_then(app_number));
    let added_by_hand = !sources
        .iter()
        .any(|(kind, id)| sgdb_platform(kind, id).is_some());
    let mut game = None;
    let mut matched_by = None;
    if has_key {
        // 0. The game the person chose before.
        if let Some(id) = chosen.as_deref().and_then(|id| id.parse::<u64>().ok()) {
            match browser.game_by_id(id).await {
                Ok(Some(found)) => {
                    game = Some(found);
                    matched_by = Some("choice");
                }
                Ok(None) => {}
                Err(error) if sgdb_stops(&error) => return Err(error),
                Err(_) => {}
            }
        }
        // 1. The game's own store ID (each of its stores in turn).
        let by_choice = game.is_some();
        for (kind, id) in sources.iter().filter(|_| !by_choice) {
            let Some((platform, id)) = sgdb_platform(kind, id) else {
                continue;
            };
            match browser.game_for_platform(platform, &id).await {
                Ok(Some(found)) => {
                    game = Some(found);
                    matched_by = Some(platform);
                    break;
                }
                Ok(None) => {}
                Err(error) if sgdb_stops(&error) => return Err(error),
                Err(_) => {}
            }
        }
        // 2. Its Steam Store match.
        if game.is_none() {
            if let Some(app) = store_match.as_deref().and_then(app_number) {
                match browser.game_for_steam(app).await {
                    Ok(Some(found)) => {
                        game = Some(found);
                        matched_by = Some("store");
                    }
                    Ok(None) => {}
                    Err(error) if sgdb_stops(&error) => return Err(error),
                    Err(_) => {}
                }
            }
        }
        // 3. Its name, only when the best result is clearly the same title (a game added by hand chooses).
        if game.is_none() && !added_by_hand {
            if let Some(title) = title.as_deref().filter(|t| !t.trim().is_empty()) {
                let term: String = title.chars().take(200).collect();
                if let Ok(found) = browser.search(&term).await {
                    let best = found.into_iter().next().filter(|candidate| {
                        crate::application::title_art::similarity(title, &candidate.name) >= 0.9
                    });
                    if let Some(best) = best {
                        game = Some(best);
                        matched_by = Some("name");
                    }
                }
            }
        }
    }
    Ok(SgdbStart {
        has_key,
        steam_app_id,
        game,
        matched_by,
        added_by_hand,
    })
}

/// Saves the SteamGridDB game the person chose for this game ("matched by your choice"), as the manual
/// SteamGridDB match the metadata editor also uses.
#[tauri::command]
pub async fn sgdb_choose_game(
    game_id: String,
    sgdb_game_id: u64,
    metadata: State<'_, crate::application::metadata_service::MetadataService>,
) -> Result<(), String> {
    if sgdb_game_id == 0 {
        return Err("sgdb_not_found".into());
    }
    metadata
        .remember_match(&game_id, "steamgriddb", &sgdb_game_id.to_string())
        .await
}

/// A game's card art in the chooser (its first cover and logo on SteamGridDB).
#[tauri::command]
pub async fn sgdb_game_art(
    sgdb_game_id: u64,
    browser: State<'_, SgdbBrowser>,
) -> Result<crate::application::sgdb_browser::SgdbGameArt, String> {
    browser.game_art(sgdb_game_id).await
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

/// The address of the picture in use for one kind, so the picker can mark it "In use".
#[tauri::command]
pub async fn artwork_in_use(
    game_id: String,
    kind: String,
    editor: State<'_, MediaEditor>,
) -> Result<Option<String>, String> {
    editor.in_use(&game_id, &kind).await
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

/// The games whose icon is big enough to be a small square picture on any screen, with the icon: one list for
/// the whole library, so a long list asks for one picture per row. Only the pictures' headers are read.
#[tauri::command]
pub async fn artwork_large_icons(
    min: u32,
    editor: State<'_, MediaEditor>,
) -> Result<Vec<(String, String)>, String> {
    editor.large_icons(min).await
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
    database: State<'_, crate::persistence::Database>,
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
    crate::application::provider_keys::record(
        database.pool(),
        "steamgriddb",
        checked,
        crate::extensions::service::now(),
    )
    .await?;
    Ok(SgdbKeySaved { checked })
}

/// Removes the saved SteamGridDB key.
#[tauri::command]
pub async fn sgdb_remove_key(
    settings: State<'_, crate::providers::settings::ProviderSettings>,
    metadata: State<'_, crate::application::metadata_service::MetadataService>,
    database: State<'_, crate::persistence::Database>,
) -> Result<(), String> {
    metadata.cancel().await?;
    settings
        .remove("steamgriddb")
        .map_err(|_| "sgdb_keychain".to_owned())?;
    crate::application::provider_keys::forget(database.pool(), "steamgriddb").await
}
