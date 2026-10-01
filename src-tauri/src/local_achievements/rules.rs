use crate::extensions::manifest::{safe_id, text, CompatibleGame};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_PACK_BYTES: usize = 512 * 1024;
pub const MAX_RULES: usize = 1000;
pub const MAX_FILE_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Json,
    Text,
    Log,
    Ini,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    pub id: String,
    pub label: String,
    pub reason: String,
    pub format: Format,
    /// JSON pointer for JSON; section.key for INI; exact profile marker for text/log.
    pub profile_selector: String,
    pub max_age_seconds: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Field {
    pub observation: String,
    pub selector: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Comparison {
    Equal,
    NotEqual,
    Greater,
    Less,
    AtLeast,
    AtMost,
    Contains,
    Exists,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Condition {
    Compare {
        field: Field,
        operator: Comparison,
        value: Value,
    },
    All {
        conditions: Vec<Condition>,
    },
    Any {
        conditions: Vec<Condition>,
    },
    Manual,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Progress {
    pub field: Field,
    pub target: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub description: String,
    pub hidden: bool,
    pub icon: String,
    pub version: u32,
    pub condition: Condition,
    pub progress: Option<Progress>,
}

/// API v2 is declarative: the extension never receives raw files or host paths.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pack {
    pub api_version: u32,
    pub id: String,
    pub name: String,
    pub version: u32,
    pub author: String,
    pub compatible_games: Vec<CompatibleGame>,
    pub observations: Vec<Observation>,
    pub rules: Vec<Rule>,
}
impl Pack {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_PACK_BYTES {
            return Err("pack_size_limit".into());
        }
        let pack: Self = serde_json::from_slice(bytes).map_err(|_| "invalid_pack")?;
        pack.validate()?;
        Ok(pack)
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.api_version != 2
            || !safe_id(&self.id)
            || !self.id.starts_with("local-pack-")
            || !text(&self.name, 100)
            || !text(&self.author, 120)
            || self.version == 0
            || self.compatible_games.is_empty()
            || self.compatible_games.len() > 32
            || self
                .compatible_games
                .iter()
                .any(|g| !text(&g.source_instance_id, 128) || !text(&g.external_id, 256))
            || self.observations.len() > 4
            || self.rules.is_empty()
            || self.rules.len() > MAX_RULES
        {
            return Err("invalid_pack".into());
        }
        let mut ids = BTreeSet::new();
        for o in &self.observations {
            if !safe_id(&o.id)
                || !ids.insert(&o.id)
                || !text(&o.label, 100)
                || !text(&o.reason, 512)
                || !text(&o.profile_selector, 128)
                || !(1..=604800).contains(&o.max_age_seconds)
            {
                return Err("invalid_observation".into());
            }
        }
        let mut rules = BTreeSet::new();
        for rule in &self.rules {
            if !safe_id(&rule.id)
                || !rules.insert(&rule.id)
                || !text(&rule.name, 128)
                || !text(&rule.description, 1024)
                || rule.version == 0
                || !matches!(rule.icon.as_str(), "trophy" | "star" | "flag" | "check")
            {
                return Err("invalid_rule".into());
            }
            validate_condition(&rule.condition, &ids, 0, &mut 0)?;
            if let Some(p) = &rule.progress {
                validate_field(&p.field, &ids)?;
                if !p.target.is_finite() || p.target <= 0.0 || p.target > 1e12 {
                    return Err("invalid_progress".into());
                }
            }
        }
        Ok(())
    }
}
fn validate_field(field: &Field, ids: &BTreeSet<&String>) -> Result<(), String> {
    if !ids.contains(&field.observation)
        || field.selector.len() > 256
        || field.selector.chars().any(char::is_control)
    {
        return Err("invalid_field".into());
    }
    Ok(())
}
fn validate_condition(
    c: &Condition,
    ids: &BTreeSet<&String>,
    depth: usize,
    nodes: &mut usize,
) -> Result<(), String> {
    *nodes += 1;
    if depth > 8 || *nodes > 64 {
        return Err("expression_limit".into());
    }
    match c {
        Condition::Compare {
            field,
            value,
            operator,
        } => {
            validate_field(field, ids)?;
            if value.is_object() || value.is_array() || value.to_string().len() > 512 {
                return Err("invalid_scalar".into());
            }
            if matches!(operator, Comparison::Contains) && value.as_str().is_none_or(str::is_empty)
            {
                return Err("invalid_contains".into());
            }
        }
        Condition::All { conditions } | Condition::Any { conditions } => {
            if conditions.is_empty() || conditions.len() > 8 {
                return Err("expression_limit".into());
            }
            for c in conditions {
                validate_condition(c, ids, depth + 1, nodes)?;
            }
        }
        Condition::Manual => {}
    }
    Ok(())
}

pub type Values = BTreeMap<String, Value>;
pub fn field<'a>(f: &Field, values: &'a Values) -> Option<&'a Value> {
    let root = values.get(&f.observation)?;
    if f.selector.is_empty() {
        Some(root)
    } else if f.selector.starts_with('/') {
        root.pointer(&f.selector)
    } else {
        root.get(&f.selector)
    }
}
/// Unknown input never turns into success, including inside OR/NotEqual.
pub fn evaluate(c: &Condition, values: &Values) -> Option<bool> {
    evaluate_bounded(c, values, 0, &mut 0)
}
fn evaluate_bounded(
    c: &Condition,
    values: &Values,
    depth: usize,
    nodes: &mut usize,
) -> Option<bool> {
    *nodes += 1;
    if depth > 8 || *nodes > 64 {
        return None;
    }
    match c {
        Condition::Manual => Some(false),
        Condition::All { conditions } | Condition::Any { conditions } => {
            if conditions.is_empty() || conditions.len() > 8 {
                return None;
            }
            let mut results = Vec::new();
            for c in conditions {
                results.push(evaluate_bounded(c, values, depth + 1, nodes)?);
            }
            Some(if matches!(c, Condition::All { .. }) {
                results.iter().all(|v| *v)
            } else {
                results.iter().any(|v| *v)
            })
        }
        Condition::Compare {
            field: f,
            operator,
            value,
        } => {
            let actual = field(f, values)?;
            match operator {
                Comparison::Exists => Some(!actual.is_null()),
                Comparison::Equal | Comparison::NotEqual => {
                    if actual.is_object()
                        || actual.is_array()
                        || actual.is_null()
                        || value.is_null()
                        || actual.is_string() != value.is_string()
                        || actual.is_boolean() != value.is_boolean()
                        || actual.is_number() != value.is_number()
                    {
                        return None;
                    }
                    Some(if matches!(operator, Comparison::Equal) {
                        actual == value
                    } else {
                        actual != value
                    })
                }
                Comparison::Contains => Some(actual.as_str()?.contains(value.as_str()?)),
                _ => {
                    let (a, b) = (actual.as_f64()?, value.as_f64()?);
                    // Avoid lossy integer-to-float comparisons awarding a near threshold.
                    if !a.is_finite()
                        || !b.is_finite()
                        || a.abs() > 9_007_199_254_740_991.0
                        || b.abs() > 9_007_199_254_740_991.0
                    {
                        return None;
                    }
                    Some(match operator {
                        Comparison::Greater => a > b,
                        Comparison::Less => a < b,
                        Comparison::AtLeast => a >= b,
                        Comparison::AtMost => a <= b,
                        _ => return None,
                    })
                }
            }
        }
    }
}
pub fn progress(rule: &Progress, values: &Values) -> Option<(f64, f64)> {
    let current = field(&rule.field, values)?.as_f64()?;
    (current.is_finite() && current >= 0.0 && rule.target.is_finite() && rule.target > 0.0)
        .then_some((current.min(rule.target), rule.target))
}
