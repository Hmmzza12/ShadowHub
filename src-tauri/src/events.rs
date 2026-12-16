//! "Something changed" events for the page (idle CPU, ui-direction §9). Screens refresh when one
//! arrives instead of polling while nothing happens. Each event carries only a topic: "scan",
//! "launch", "saves", "metadata", "artwork", "cloud", "wishlist", "achievements" or "store-match"; never data, paths or identifiers.
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter};

/// The event name the page listens to.
pub const CHANGED: &str = "shadow:changed";
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Called once at start-up with the running app.
pub fn install(app: AppHandle) {
    let _ = APP.set(app);
}

/// Tells the page that `topic` changed. A no-op before start-up and in tests.
pub fn notify(topic: &'static str) {
    if let Some(app) = APP.get() {
        let _ = app.emit(CHANGED, topic);
    }
}
