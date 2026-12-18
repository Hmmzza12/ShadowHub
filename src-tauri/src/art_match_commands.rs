use crate::application::{
    store_service::valid_id,
    title_art::{ArtMatch, Candidate, StoreMatch, TitleArtService},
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

/// How the game stands with Steam's store: matched (on its own or by the person), not on Steam, or a question to
/// ask. A game not looked up yet is looked up now, unless a game is running.
#[tauri::command]
pub async fn store_match_status(
    game_id: String,
    art: State<'_, TitleArtService>,
    launches: State<'_, crate::application::launch_service::LaunchService>,
) -> Result<StoreMatch, String> {
    let playing = launches
        .statuses()
        .await
        .iter()
        .any(|status| status.state == "running");
    if playing {
        art.status(&game_id).await
    } else {
        art.check_now(&game_id).await
    }
}

/// "Not on Steam": the match goes with what it brought and nothing asks again; or back to matching it on its own.
#[tauri::command]
pub async fn art_match_set_skipped(
    game_id: String,
    skip: bool,
    art: State<'_, TitleArtService>,
) -> Result<(), String> {
    art.set_skipped(&game_id, skip).await?;
    if !skip {
        art.wake();
    }
    crate::events::notify("store-match");
    crate::events::notify("artwork");
    Ok(())
}

/// Opens the game's page on Steam's store in the default browser. Only a Steam game's number is taken.
#[tauri::command]
pub fn art_match_open_store_page(app_id: String) -> Result<(), String> {
    if !valid_id(&app_id) {
        return Err("That is not a Steam game.".into());
    }
    crate::infrastructure::external_lookup::open_steam_store_page(&app_id)
}

/// Opens a search for a game's title on Epic's store in the default browser. Nothing is fetched.
#[tauri::command]
pub fn open_epic_store_search(title: String) -> Result<(), String> {
    crate::infrastructure::external_lookup::open_epic_store_search(&title)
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
    crate::events::notify("store-match");
    crate::events::notify("artwork");
    Ok(filled)
}
