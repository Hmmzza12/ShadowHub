#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Err(error) = shadow_hub_lib::run() {
        eprintln!("SHADOW HUB could not start: {error}");
        std::process::exit(1);
    }
}
