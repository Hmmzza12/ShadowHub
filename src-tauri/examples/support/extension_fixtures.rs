//! Synthetic, auditable examples. WAT compilation is developer/test-only.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

pub fn packages() -> Vec<(&'static str, Vec<u8>)> {
    let source = package(
        "ext-example-source",
        "Example library",
        &["library_source"],
        &["source_observations"],
        &[(
            "source_page",
            json!({"result":{"kind":"source_page","items":[{"id":"demo","title":"Synthetic extension game"}],"nextCursor":null}}),
        )],
    );
    let metadata = package(
        "ext-example-metadata",
        "Example metadata",
        &["metadata_provider"],
        &["metadata_patches", "selected_game"],
        &[
            (
                "metadata_search",
                json!({"result":{"kind":"metadata_matches","items":[{"id":"demo","title":"Synthetic extension game"}]}}),
            ),
            (
                "metadata_fetch",
                json!({"result":{"kind":"metadata_patch","fields":{"summary":"Synthetic fixture metadata from a sandboxed extension.","genres":["Synthetic"]}}}),
            ),
        ],
    );
    let achievements = package(
        "ext-example-achievements",
        "Example local evidence",
        &["achievement_provider", "events", "context_actions"],
        &[
            "achievement_evidence",
            "selected_game",
            "events",
            "storage",
            "context_actions",
        ],
        &[
            (
                "context_action",
                json!({"result":{"kind":"action_result","message":"Synthetic extension action succeeded. No game files were read."}}),
            ),
            (
                "achievements",
                json!({"result":{"kind":"achievements","complete":true,"items":[{"id":"synthetic-evidence","name":"Synthetic evidence received","description":"A fixture, not a real game unlock.","unlocked":true}]}}),
            ),
            (
                "event",
                json!({"result":{"kind":"event_ack"},"settings":{"last-event":"Synthetic event received"}}),
            ),
        ],
    );
    vec![
        ("source.shadowext", source),
        ("metadata.shadowext", metadata),
        ("achievements.shadowext", achievements),
    ]
}
fn package(
    id: &str,
    name: &str,
    capabilities: &[&str],
    permissions: &[&str],
    routes: &[(&str, Value)],
) -> Vec<u8> {
    let wasm = module(routes);
    serde_json::to_vec_pretty(&json!({"formatVersion":1,"manifest":{
        "id":id,"name":name,"version":"1.0.0","author":"SHADOW HUB examples","description":"Synthetic fixture data only. No credentials or real game files.",
        "apiVersion":1,"runtime":"wasm32-v1","entrypoint":"extension.wasm","capabilities":capabilities,"permissions":permissions,"platforms":["windows"],
        "compatibleGames":[{"sourceInstanceId":"ext-example-source-source","externalId":"demo"}],"configuration":if permissions.contains(&"storage") { json!({"last-event":"Last synthetic event"}) } else {json!({})},"icon":"puzzle",
        "actions":if capabilities.contains(&"context_actions") {json!({"inspect-fixture":"Inspect synthetic evidence"})} else {json!({})}
    },"wasmBase64":STANDARD.encode(wasm)})).unwrap()
}
fn encoded(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("\\{b:02x}")).collect()
}
pub fn module(routes: &[(&str, Value)]) -> Vec<u8> {
    let mut data = String::new();
    let mut dispatch = String::new();
    for (index, (operation, response)) in routes.iter().enumerate() {
        let token_offset = 40000 + index * 100;
        let output_offset = 65536 + index * 8000;
        let token = format!("\"{operation}\"");
        let output = serde_json::to_vec(response).unwrap();
        data.push_str(&format!(
            "(data (i32.const {token_offset}) \"{}\") (data (i32.const {output_offset}) \"{}\")",
            encoded(token.as_bytes()),
            encoded(&output)
        ));
        dispatch.push_str(&format!("local.get 0 i32.const {token_offset} i32.const {} call $contains if i64.const {} return end ",token.len(),((output_offset as u64)<<32)|output.len() as u64));
    }
    let pages = (65536 + routes.len() * 8000).div_ceil(65536).max(2);
    wat::parse_str(format!(r#"(module
        (memory (export "memory") {pages} 128) {data}
        (func $contains (param $length i32) (param $token i32) (param $size i32) (result i32) (local $i i32) (local $j i32)
          (block $done (loop $outer
            local.get $i local.get $size i32.add local.get $length i32.gt_u br_if $done
            i32.const 0 local.set $j
            (block $different (loop $inner
              local.get $j local.get $size i32.eq if i32.const 1 return end
              local.get $i local.get $j i32.add i32.load8_u
              local.get $token local.get $j i32.add i32.load8_u i32.ne br_if $different
              local.get $j i32.const 1 i32.add local.set $j br $inner))
            local.get $i i32.const 1 i32.add local.set $i br $outer)) i32.const 0)
        (func (export "shadow_handle") (param i32) (result i64) {dispatch} unreachable))"#)).unwrap()
}
