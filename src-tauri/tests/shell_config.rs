use serde_json::{json, Value};

fn config() -> Value {
    serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
}

#[test]
fn shell_defers_window_creation_until_after_storage_initialization() {
    let config = config();
    let app = &config["app"];
    assert!(app["windows"].as_array().unwrap().is_empty());
    assert_ne!(app["withGlobalTauri"], true);
    assert!(app["security"]["csp"]
        .as_str()
        .unwrap()
        .contains("object-src 'none'"));

    let bootstrap = include_str!("../src/lib.rs");
    assert!(bootstrap.contains("StorageRuntime::initialize_current()?"));
    assert!(bootstrap.contains(".data_directory(webview_data)"));
}

#[test]
fn shell_uses_installed_webview_without_bundling_or_installing_it() {
    let config = config();
    assert_eq!(config["bundle"]["active"], false);
    assert_eq!(
        config["bundle"]["windows"]["webviewInstallMode"]["type"],
        "skip"
    );
}

#[test]
fn closing_the_main_window_exits_the_desktop_process() {
    let bootstrap = include_str!("../src/lib.rs");
    assert!(bootstrap.contains("event: tauri::WindowEvent::Destroyed"));
    assert!(bootstrap.contains("if label == \"main\" => app.exit(0)"));
}

#[test]
fn shell_grants_no_remote_or_native_command_permissions() {
    let capability: Value =
        serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
    assert_eq!(capability["windows"], json!(["main"]));
    // Only listening to the backend's change events (screens refresh on them instead of
    // polling); no command, file, shell or network permission.
    assert_eq!(
        capability["permissions"],
        json!(["core:event:allow-listen", "core:event:allow-unlisten"])
    );
    assert_eq!(capability["local"], true);
    assert!(capability.get("remote").is_none());
}
