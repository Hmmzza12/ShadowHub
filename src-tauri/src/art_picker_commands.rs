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

/// What a kind is called for the person: cover, background, logo or icon.
fn check_kind(kind: &str) -> Result<(), String> {
    matches!(kind, "cover" | "hero" | "logo" | "icon")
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
        "SELECT source_url FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1 LIMIT 1",
    )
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
