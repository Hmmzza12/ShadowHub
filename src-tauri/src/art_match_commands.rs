use crate::application::{
    store_service::valid_id,
    title_art::{ArtMatch, Candidate, TitleArtService},
};
use tauri::State;

/// Which Steam game a game added by hand or by a folder scan was matched to for its pictures, and the other
/// candidates that were close (D95).
#[tauri::command]
pub async fn art_match_candidates(
    game_id: String,
    art: State<'_, TitleArtService>,
) -> Result<ArtMatch, String> {
    art.candidates(&game_id).await
}

/// Whether the game is left out of automatic matching ("Don't match this game").
#[tauri::command]
pub async fn art_match_skipped(
    game_id: String,
    art: State<'_, TitleArtService>,
) -> Result<bool, String> {
    art.skipped(&game_id).await
}

/// "Don't match this game": nothing looks it up on its own, and what it has is kept; or back to matching it.
#[tauri::command]
pub async fn art_match_set_skipped(
    game_id: String,
    skip: bool,
    art: State<'_, TitleArtService>,
) -> Result<(), String> {
    art.set_skipped(&game_id, skip).await
}

/// Opens the game's page on Steam's store in the default browser. Only a Steam game's number is taken.
#[tauri::command]
pub fn art_match_open_store_page(app_id: String) -> Result<(), String> {
    if !valid_id(&app_id) {
        return Err("That is not a Steam game.".into());
    }
    crate::infrastructure::external_lookup::open_steam_store_page(&app_id)
}

/// Searches Steam's store by name, for choosing which game this is.
#[tauri::command]
pub async fn art_match_search(
    term: String,
    art: State<'_, TitleArtService>,
) -> Result<Vec<Candidate>, String> {
    if term.chars().count() > 200 {
        return Err("That name is too long to search for.".into());
    }
    art.search(&term).await
}

/// The person chose which Steam game this is: its pictures replace the ones an earlier match put there (never
/// the person's own). Returns how many kinds were filled.
#[tauri::command]
pub async fn art_match_link(
    game_id: String,
    app_id: String,
    title: String,
    image: Option<String>,
    art: State<'_, TitleArtService>,
) -> Result<usize, String> {
    if !valid_id(&app_id) {
        return Err("That is not a Steam game.".into());
    }
    let filled = art
        .link(&game_id, &app_id, &title, image.as_deref())
        .await?;
    crate::events::notify("artwork");
    Ok(filled)
}
