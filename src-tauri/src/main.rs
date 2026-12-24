#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args_os().any(|arg| arg == "--shadow-extension-worker-v1") {
        std::process::exit(shadow_hub_lib::extensions::runtime::worker_main());
    }
    if let Err(error) = shadow_hub_lib::run() {
        if error.already_open() {
            shadow_hub_lib::infrastructure::already_open::show();
            return;
        }
        shadow_hub_lib::infrastructure::startup_error::show(&error);
        eprintln!("SHADOW HUB could not start: {error}");
        std::process::exit(1);
    }
}
