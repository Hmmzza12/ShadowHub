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
fn the_beta_installer_is_a_per_user_nsis_that_carries_the_webview2_setup() {
    let config = config();
    assert_eq!(config["bundle"]["active"], true);
    assert_eq!(config["bundle"]["targets"], serde_json::json!(["nsis"]));
    assert_eq!(
        config["bundle"]["windows"]["nsis"]["installMode"],
        "currentUser"
    );
    // Uninstalling leaves no registry key behind (the library folder stays on purpose).
    assert_eq!(
        config["bundle"]["windows"]["nsis"]["installerHooks"],
        "installer-hooks.nsh"
    );
    let hooks = include_str!("../installer-hooks.nsh");
    assert!(hooks.contains("NSIS_HOOK_POSTUNINSTALL"));
    assert!(hooks.contains(r#"DeleteRegKey HKCU "Software\SHADOW HUB""#));
    // Microsoft's small setup for WebView2 is inside, and runs only when WebView2 is missing. The mode that downloads
    // it would do so over plain http and run the file unchecked.
    assert_eq!(
        config["bundle"]["windows"]["webviewInstallMode"]["type"],
        "embedBootstrapper"
    );
    // The install folder and data paths follow these two: they stay the same across versions so a
    // newer beta installs over an older one.
    assert_eq!(config["productName"], "SHADOW HUB");
    assert_eq!(config["identifier"], "app.shadowhub.desktop");
    assert_eq!(config["version"], env!("CARGO_PKG_VERSION"));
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
