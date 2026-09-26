//! Harmless, opt-in process-watcher acceptance helper. Never invokes another program.
#![cfg_attr(windows, windows_subsystem = "windows")]
fn main() {
    std::thread::sleep(std::time::Duration::from_secs(8));
}
