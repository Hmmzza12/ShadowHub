use crate::application::progress::{ProfileShelves, Progress, ProgressInput, ProgressService};
use tauri::State;

/// What the person thinks of a game and how far they got; nothing when they have not said.
#[tauri::command]
pub async fn progress_get(
    game_id: String,
    progress: State<'_, ProgressService>,
) -> Result<Progress, String> {
    progress.get(&game_id).await
}

/// Saves the Rate & progress sheet.
#[tauri::command]
pub async fn progress_save(
    game_id: String,
    input: ProgressInput,
    progress: State<'_, ProgressService>,
) -> Result<Progress, String> {
    let now = crate::persistence::playtime::now_ms().unwrap_or(0);
    let saved = progress.save(&game_id, &input, now).await?;
    crate::events::notify("metadata");
    Ok(saved)
}

/// Forgets what the person said about a game.
#[tauri::command]
pub async fn progress_clear(
    game_id: String,
    progress: State<'_, ProgressService>,
) -> Result<(), String> {
    progress.clear(&game_id).await?;
    crate::events::notify("metadata");
    Ok(())
}

/// The profile's numbers and shelves (Beaten, 100%, average score, Top rated, Recently beaten, Want to play).
#[tauri::command]
pub async fn progress_shelves(
    progress: State<'_, ProgressService>,
) -> Result<ProfileShelves, String> {
    progress.shelves(12).await
}

/// Whether the first launch of a game moves it to Playing.
#[tauri::command]
pub async fn progress_first_play(progress: State<'_, ProgressService>) -> Result<bool, String> {
    progress.first_play_sets_playing().await
}

#[tauri::command]
pub async fn progress_set_first_play(
    on: bool,
    progress: State<'_, ProgressService>,
) -> Result<(), String> {
    progress.set_first_play_sets_playing(on).await
}
