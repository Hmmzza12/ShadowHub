use base64::{engine::general_purpose::STANDARD, Engine as _};
use shadow_hub_lib::extensions::{
    manifest::Package,
    runtime::{evaluate, supervised, WorkerRequest},
};
use std::{
    sync::{atomic::AtomicBool, Arc},
    time::Instant,
};

fn request(wat_source: &str) -> WorkerRequest {
    WorkerRequest {
        wasm: STANDARD.encode(wat::parse_str(wat_source).unwrap()),
        input: "{}".into(),
        validate_only: false,
    }
}
fn constant() -> &'static str {
    r#"(module (memory (export "memory") 2 128) (data (i32.const 65536) "{\22ok\22:true}") (func (export "shadow_handle") (param i32) (result i64) i64.const 281474976710667))"#
}

#[test]
fn bounded_guest_returns_json() {
    assert_eq!(evaluate(request(constant())).unwrap(), "{\"ok\":true}");
}
#[test]
fn forbidden_host_imports_cannot_instantiate() {
    for (module, name) in [
        ("wasi_snapshot_preview1", "path_open"),
        ("host", "fetch"),
        ("host", "credential"),
        ("host", "sql"),
        ("host", "spawn"),
    ] {
        let code = format!(
            r#"(module (import "{module}" "{name}" (func)) (memory (export "memory") 2) (func (export "shadow_handle") (param i32) (result i64) i64.const 0))"#
        );
        assert_eq!(evaluate(request(&code)).unwrap_err(), "imports_denied");
    }
}
#[test]
fn fuel_memory_pointer_and_start_limits() {
    let loop_guest = r#"(module (memory (export "memory") 2) (func (export "shadow_handle") (param i32) (result i64) (loop br 0) i64.const 0))"#;
    let start = Instant::now();
    assert!(evaluate(request(loop_guest)).unwrap_err().contains("fuel"));
    assert!(start.elapsed().as_secs() < 3);
    let huge = r#"(module (memory (export "memory") 129) (func (export "shadow_handle") (param i32) (result i64) i64.const 0))"#;
    assert_eq!(evaluate(request(huge)).unwrap_err(), "module_limits");
    let grow = r#"(module (memory (export "memory") 2) (func (export "shadow_handle") (param i32) (result i64) i32.const 129 memory.grow drop i64.const 0))"#;
    assert!(evaluate(request(grow)).is_err());
    let pointer = r#"(module (memory (export "memory") 2) (func (export "shadow_handle") (param i32) (result i64) i64.const -4294967295))"#;
    assert_eq!(evaluate(request(pointer)).unwrap_err(), "output_memory");
    let start_function = r#"(module (func $start) (start $start))"#;
    assert_eq!(
        evaluate(request(start_function)).unwrap_err(),
        "invalid_module"
    );
}
#[test]
fn local_package_manifest_and_encoding_are_strict() {
    let mut package = serde_json::json!({"formatVersion":1,"manifest":{
        "id":"ext-fixture","name":"Fixture","version":"1.0.0","author":"SHADOW HUB","description":"Synthetic only",
        "apiVersion":1,"runtime":"wasm32-v1","entrypoint":"extension.wasm",
        "capabilities":["library_source"],"permissions":["source_observations"]
    },"wasmBase64":request(constant()).wasm});
    assert!(Package::parse(&serde_json::to_vec(&package).unwrap()).is_ok());
    for entry in [
        "../escape.wasm",
        "C:\\escape.exe",
        "extension.dll",
        "a/extension.wasm",
    ] {
        package["manifest"]["entrypoint"] = entry.into();
        assert!(Package::parse(&serde_json::to_vec(&package).unwrap()).is_err());
    }
    package["manifest"]["entrypoint"] = "extension.wasm".into();
    package["manifest"]["permissions"] = serde_json::json!(["network"]);
    assert!(Package::parse(&serde_json::to_vec(&package).unwrap()).is_err());
    assert!(Package::parse(b"PK\x03\x04not an accepted archive").is_err());
    assert!(Package::parse(&vec![b' '; 512 * 1024 + 1]).is_err());
}
#[test]
#[cfg(windows)]
fn real_worker_process_is_bounded_and_does_not_initialize_application_data() {
    let executable = std::path::Path::new(env!("CARGO_BIN_EXE_shadow-hub"));
    let cancel = Arc::new(AtomicBool::new(false));
    assert_eq!(
        supervised(executable, request(constant()), cancel).unwrap(),
        "{\"ok\":true}"
    );
    let cancel = Arc::new(AtomicBool::new(true));
    assert_eq!(
        supervised(executable, request(constant()), cancel).unwrap_err(),
        "cancelled"
    );
    let crash = r#"(module (memory (export "memory") 2) (func (export "shadow_handle") (param i32) (result i64) unreachable))"#;
    assert!(supervised(executable, request(crash), Arc::new(AtomicBool::new(false))).is_err());
    assert!(supervised(
        executable,
        request(constant()),
        Arc::new(AtomicBool::new(false))
    )
    .is_ok());
}
