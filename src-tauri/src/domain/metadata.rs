//! Small typed payloads shared by metadata adapters, persistence and IPC.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompletionTimes {
    pub main_minutes: Option<u32>,
    pub extras_minutes: Option<u32>,
    pub completionist_minutes: Option<u32>,
    pub source: String,
    pub observed_at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Metric {
    pub kind: String,
    pub provider: String,
    pub value: f64,
    pub scale: Option<f64>,
    pub observed_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControllerSupport {
    pub level: SupportLevel,
    pub xinput: Option<bool>,
    pub dualshock4: Option<bool>,
    pub dualsense: Option<bool>,
    pub nintendo: Option<bool>,
    pub direct_input: Option<bool>,
    pub prompts: Option<bool>,
    pub adaptive_triggers: Option<bool>,
    pub haptics: Option<bool>,
    pub gyro: Option<bool>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SupportLevel {
    None,
    Partial,
    Full,
    #[default]
    Unknown,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Languages {
    pub interface: Vec<String>,
    pub subtitles: Vec<String>,
    pub audio: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Requirements {
    pub minimum: Option<RequirementSet>,
    pub recommended: Option<RequirementSet>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequirementSet {
    pub os: Option<String>,
    pub cpu: Option<String>,
    pub gpu: Option<String>,
    pub ram: Option<String>,
    pub storage: Option<String>,
    pub direct_x: Option<String>,
    pub notes: Option<String>,
    pub original_text: String,
}

pub const FIELDS: &[&str] = &[
    "summary",
    "release_date",
    "genres",
    "developers",
    "publishers",
    "franchises",
    "metrics",
    "completion_times",
    "controller",
    "languages",
    "requirements",
];

/// Used for both IPC writes and restored JSON. Unknown fields cannot enter the model.
pub fn validate_field(field: &str, value: Option<&str>) -> Result<(), &'static str> {
    if !FIELDS.contains(&field) {
        return Err("Unknown metadata field.");
    }
    let Some(raw) = value else {
        return Ok(());
    }; // explicit clear
    if raw.len() > 65_536 {
        return Err("Metadata value is too large.");
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| "Invalid metadata JSON.")?;
    let valid = match field {
        "summary" => value
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.len() <= 16_384),
        "release_date" => value
            .as_i64()
            .is_some_and(|n| (0..=32_503_680_000).contains(&n)),
        "genres" | "developers" | "publishers" | "franchises" => serde_json::from_value::<
            Vec<String>,
        >(value)
        .is_ok_and(|v| v.len() <= 128 && v.iter().all(|s| !s.trim().is_empty() && s.len() <= 512)),
        "metrics" => serde_json::from_value::<Vec<Metric>>(value).is_ok_and(|v| {
            v.len() <= 64
                && v.iter().all(|m| {
                    matches!(
                        m.kind.as_str(),
                        "rating"
                            | "review_count"
                            | "positive_percentage"
                            | "popularity"
                            | "concurrent_players"
                    ) && !m.provider.trim().is_empty()
                        && m.provider.len() <= 128
                        && m.value.is_finite()
                        && m.value >= 0.0
                        && m.value <= 1e12
                        && m.observed_at >= 0
                        && m.scale
                            .is_none_or(|s| s.is_finite() && s > 0.0 && m.value <= s)
                })
        }),
        "completion_times" => serde_json::from_value::<CompletionTimes>(value).is_ok_and(|v| {
            !v.source.trim().is_empty()
                && v.source.len() <= 512
                && v.observed_at >= 0
                && [v.main_minutes, v.extras_minutes, v.completionist_minutes]
                    .iter()
                    .all(|n| n.is_none_or(|n| n > 0 && n <= 6_000_000))
        }),
        "controller" => serde_json::from_value::<ControllerSupport>(value).is_ok(),
        "languages" => serde_json::from_value::<Languages>(value).is_ok_and(|v| {
            [&v.interface, &v.subtitles, &v.audio].iter().all(|v| {
                v.len() <= 128
                    && v.iter().all(|s| {
                        s.len() >= 2
                            && s.len() <= 35
                            && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                    })
            })
        }),
        "requirements" => serde_json::from_value::<Requirements>(value).is_ok_and(|v| {
            [v.minimum, v.recommended].iter().flatten().all(|v| {
                v.original_text.len() <= 16_384
                    && [
                        &v.os,
                        &v.cpu,
                        &v.gpu,
                        &v.ram,
                        &v.storage,
                        &v.direct_x,
                        &v.notes,
                    ]
                    .iter()
                    .all(|s| s.as_ref().is_none_or(|s| s.len() <= 4096))
            })
        }),
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err("Invalid metadata field value.")
    }
}
