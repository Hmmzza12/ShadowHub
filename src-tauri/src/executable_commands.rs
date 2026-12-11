use crate::application::{
    executables::{ExecutableChoice, ExecutableService, SkippedProgram},
    ScanCoordinator,
};
use tauri::State;

/// The programs a folder game could start, best first, for the picker (D80).
#[tauri::command]
pub async fn game_executables(
    game_id: String,
    executables: State<'_, ExecutableService>,
) -> Result<Vec<ExecutableChoice>, String> {
    executables.list(&game_id).await
}

/// The programs of a folder game that are left out (crash handlers, uninstallers, anti-cheat, …) and why.
#[tauri::command]
pub async fn game_skipped_programs(
    game_id: String,
    executables: State<'_, ExecutableService>,
) -> Result<Vec<SkippedProgram>, String> {
    executables.skipped(&game_id).await
}

/// Remembers which program starts a folder game; `None` goes back to the best guess.
#[tauri::command]
pub async fn choose_game_executable(
    association_id: String,
    path: Option<String>,
    executables: State<'_, ExecutableService>,
    scans: State<'_, ScanCoordinator>,
) -> Result<(), String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    executables.choose(&association_id, path.as_deref()).await
}
