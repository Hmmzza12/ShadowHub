use serde_json::{json, Value};

fn config() -> Value {
    serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
}

#[test]
fn shell_has_one_native_window_and_no_global_tauri_api() {
    let config = config();
    let app = &config["app"];
    assert_eq!(app["windows"].as_array().unwrap().len(), 1);
    assert_eq!(app["windows"][0]["label"], "main");
    assert_ne!(app["withGlobalTauri"], true);
    assert!(app["security"]["csp"]
        .as_str()
        .unwrap()
        .contains("object-src 'none'"));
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
fn shell_grants_no_remote_or_native_command_permissions() {
    let capability: Value =
        serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
    assert_eq!(capability["windows"], json!(["main"]));
    assert_eq!(capability["permissions"], json!([]));
    assert_eq!(capability["local"], true);
    assert!(capability.get("remote").is_none());
}
