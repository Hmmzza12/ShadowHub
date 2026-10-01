use serde_json::json;
use shadow_hub_lib::local_achievements::{
    reader::{approve, decode, read},
    rules::*,
};
use std::collections::BTreeMap;

fn condition() -> Condition {
    Condition::Compare {
        field: Field {
            observation: "stats".into(),
            selector: "/wins".into(),
        },
        operator: Comparison::AtLeast,
        value: json!(3),
    }
}
fn observation() -> Observation {
    Observation {
        id: "stats".into(),
        label: "Fixture stats".into(),
        reason: "Count synthetic wins".into(),
        format: Format::Json,
        profile_selector: "/profile".into(),
        max_age_seconds: 60,
    }
}
#[test]
fn deterministic_conditions_fail_closed_and_progress_is_bounded() {
    let values = BTreeMap::from([("stats".into(), json!({"wins":3}))]);
    assert_eq!(evaluate(&condition(), &values), Some(true));
    assert_eq!(evaluate(&condition(), &BTreeMap::new()), None);
    let missing = Condition::Compare {
        field: Field {
            observation: "absent".into(),
            selector: "".into(),
        },
        operator: Comparison::NotEqual,
        value: json!(0),
    };
    assert_eq!(
        evaluate(
            &Condition::Any {
                conditions: vec![condition(), missing]
            },
            &values
        ),
        None
    );
    assert_eq!(
        progress(
            &Progress {
                field: Field {
                    observation: "stats".into(),
                    selector: "/wins".into()
                },
                target: 2.0
            },
            &values
        ),
        Some((2.0, 2.0))
    );
    let mut c = condition();
    for _ in 0..10 {
        c = Condition::All {
            conditions: vec![c],
        };
    }
    assert_eq!(evaluate(&c, &values), None);
}
#[test]
fn decoder_rejects_garbage_depth_duplicate_keys_and_oversize() {
    assert!(decode(b"\xff", &Format::Text).is_err());
    assert!(decode(b"\0bad", &Format::Log).is_err());
    assert!(decode(&vec![b'x'; MAX_FILE_BYTES + 1], &Format::Text).is_err());
    assert!(decode(b"{\"x\":", &Format::Json).is_err());
    assert!(decode(br#"{"profile":"alpha","wins":0,"wins":100}"#, &Format::Json).is_err());
    assert!(decode(br#"{"nested":{"wins":0,"wins":100}}"#, &Format::Json).is_err());
    assert!(decode(
        format!("{}0{}", "[".repeat(20), "]".repeat(20)).as_bytes(),
        &Format::Json
    )
    .is_err());
    assert!(decode(b"a=1\na=2", &Format::Ini).is_err());
    assert_eq!(
        decode(b"[save]\nslot=alpha", &Format::Ini).unwrap()["save.slot"],
        "alpha"
    );
    assert!(decode(b"bad line", &Format::Ini).is_err());
}
#[test]
#[cfg(windows)]
fn exact_file_read_checks_profile_staleness_replacement_and_traversal() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("stats Ω.json");
    std::fs::write(&path, br#"{"profile":"alpha","wins":3}"#).unwrap();
    let grant = approve(&path).unwrap();
    let now = shadow_hub_lib::extensions::service::now();
    assert_eq!(
        read(&grant, &observation(), "alpha", now).unwrap().value["wins"],
        3
    );
    assert!(read(&grant, &observation(), "beta", now).is_err());
    assert!(read(&grant, &observation(), "alpha", now + 61000).is_err());
    assert!(read(&grant, &observation(), "alpha", 0).is_err());
    assert!(approve(&temp.path().join("sub/../stats Ω.json")).is_err());
    std::fs::rename(&path, temp.path().join("old.json")).unwrap();
    std::fs::write(&path, br#"{"profile":"alpha","wins":999}"#).unwrap();
    assert!(read(&grant, &observation(), "alpha", now + 1).is_err());
    let linked = temp.path().join("linked.json");
    std::fs::hard_link(&path, &linked).unwrap();
    assert!(approve(&linked).is_err());
}
#[test]
fn log_profile_is_exact_and_duplicate_lines_are_not_numeric_events() {
    let value = decode(b"profile=alpha\nWIN\nWIN\n", &Format::Log).unwrap();
    let values = BTreeMap::from([("log".into(), value)]);
    let c = Condition::Compare {
        field: Field {
            observation: "log".into(),
            selector: "".into(),
        },
        operator: Comparison::Contains,
        value: json!("\nWIN\n"),
    };
    assert_eq!(evaluate(&c, &values), Some(true));
    assert_eq!(
        progress(
            &Progress {
                field: Field {
                    observation: "log".into(),
                    selector: "".into()
                },
                target: 10.0
            },
            &values
        ),
        None
    );
}

#[test]
fn pack_cannot_request_arbitrary_paths_scripts_or_excessive_rules() {
    let bytes = include_bytes!("fixtures/local-achievements/example.shadowpack");
    let mut json: serde_json::Value = serde_json::from_slice(bytes).unwrap();
    json["observations"][0]["path"] = json!("C:\\Users\\secrets");
    assert!(Pack::parse(&serde_json::to_vec(&json).unwrap()).is_err());
    let mut p = Pack::parse(bytes).unwrap();
    p.api_version = 1;
    assert!(p.validate().is_err());
    p.api_version = 2;
    p.rules = vec![p.rules[0].clone(); 1001];
    assert!(p.validate().is_err());
    let mut p = Pack::parse(bytes).unwrap();
    p.rules[0].condition = Condition::All {
        conditions: vec![condition(); 9],
    };
    assert!(p.validate().is_err());
    let mut json: serde_json::Value = serde_json::from_slice(bytes).unwrap();
    json["rules"][0]["condition"] = json!({"kind":"javascript","code":"eval()"});
    assert!(Pack::parse(&serde_json::to_vec(&json).unwrap()).is_err());
    json["observations"][0]["format"] = json!("binary_guess");
    assert!(Pack::parse(&serde_json::to_vec(&json).unwrap()).is_err());
}

#[test]
fn large_numbers_and_wrong_scalar_types_do_not_unlock() {
    let c = condition();
    for value in [
        json!("3"),
        json!(true),
        json!(null),
        json!(9007199254740993_u64),
    ] {
        let values = BTreeMap::from([("stats".into(), json!({"wins":value}))]);
        assert_eq!(evaluate(&c, &values), None);
    }
}

#[test]
#[cfg(windows)]
#[ignore = "requires an explicitly created junction pointing only to synthetic package fixtures"]
fn junction_exact_file_is_rejected_without_reading() {
    let path = std::path::PathBuf::from(
        std::env::var_os("SHADOW_LOCAL_REPARSE_TEST").expect("explicit synthetic junction path"),
    );
    assert!(path.exists());
    assert!(approve(&path).is_err());
}
