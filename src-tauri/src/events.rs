//! "Something changed" events for the page (idle CPU, ui-direction §9). Screens refresh when one
//! arrives instead of polling while nothing happens. Each event carries only a topic: "scan", "installs",
//! "launch", "saves", "metadata", "artwork", "cloud", "wishlist", "achievements" or "store-match"; never data, paths or identifiers.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::{AppHandle, Emitter};

/// The event name the page listens to.
pub const CHANGED: &str = "shadow:changed";
/// The window was minimized or put in the tray (true), or can be seen again (false).
pub const HIDDEN: &str = "shadow:hidden";
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Called once at start-up with the running app.
pub fn install(app: AppHandle) {
    let _ = APP.set(app);
}

/// A controller was connected while the app runs (not one that was there at the start).
pub const CONTROLLER: &str = "shadow:controller";

/// Tells the page that a controller was connected.
pub fn controller_connected() {
    if let Some(app) = APP.get() {
        let _ = app.emit(CONTROLLER, ());
    }
}

/// Tells the page whether the window can be seen, when that changed: a trailer waits meanwhile.
pub fn window_hidden(hidden: bool) {
    static LAST: AtomicBool = AtomicBool::new(false);
    if LAST.swap(hidden, Ordering::Relaxed) != hidden {
        if let Some(app) = APP.get() {
            let _ = app.emit(HIDDEN, hidden);
        }
    }
}

/// Tells the page that `topic` changed. A no-op before start-up and in tests.
pub fn notify(topic: &'static str) {
    if let Some(app) = APP.get() {
        let _ = app.emit(CHANGED, topic);
    }
}
