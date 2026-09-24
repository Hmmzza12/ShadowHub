use std::path::PathBuf;

use infrastructure::{diagnostics::Diagnostics, storage::StorageRuntime};
use persistence::Database;
use tauri::{WebviewUrl, WebviewWindowBuilder};
use thiserror::Error;

pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod persistence;
pub mod plugins;

#[derive(Debug, Error)]
pub enum StartupError {
    #[error(transparent)]
    Storage(#[from] infrastructure::storage::StorageError),
    #[error(transparent)]
    Diagnostics(#[from] infrastructure::diagnostics::DiagnosticsError),
    #[error(transparent)]
    Database(#[from] persistence::DatabaseError),
    #[error("the desktop shell failed to start: {0}")]
    Tauri(#[from] tauri::Error),
}

pub fn run() -> Result<(), StartupError> {
    let storage = StorageRuntime::initialize_current()?;
    let diagnostics = Diagnostics::install(&storage.paths().logs)?;
    let database = tauri::async_runtime::block_on(Database::initialize(storage.paths()))?;
    let library = application::LibraryService::new(&database);
    let webview_data = storage.paths().webview.clone();

    tracing::info!(
        event = "application_starting",
        storage_mode = %storage.mode(),
        data_root = %storage.paths().root.display(),
        "SHADOW HUB is starting"
    );

    let app = tauri::Builder::default()
        .manage(database)
        .manage(library)
        .setup(move |app| {
            create_main_window(app, webview_data)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .map_err(|error| {
            tracing::error!(
            event = "application_failed",
            error = %error,
                "SHADOW HUB failed before the event loop started"
            );
            diagnostics.flush();
            StartupError::from(error)
        })?;

    app.run(move |_app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            tracing::info!(event = "application_stopped", "SHADOW HUB stopped cleanly");
            diagnostics.flush();
        }
    });
    Ok(())
}

fn create_main_window(app: &mut tauri::App, webview_data: PathBuf) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("SHADOW HUB")
        .inner_size(1000.0, 700.0)
        .min_inner_size(480.0, 360.0)
        .data_directory(webview_data)
        .build()?;
    Ok(())
}
