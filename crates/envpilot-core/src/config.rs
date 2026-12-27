use crate::model::{Severity, ValueType};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

pub const CONFIG_FILE: &str = "envpilot.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TypeSpec {
    Simple(String),
    Enum {
        #[serde(rename = "enum")]
        values: Vec<String>,
    },
}

impl TypeSpec {
    pub fn to_value_type(&self) -> Result<ValueType, String> {
        match self {
            TypeSpec::Simple(s) => match s.as_str() {
                "string" => Ok(ValueType::String),
                "int" => Ok(ValueType::Int),
                "port" => Ok(ValueType::Port),
                "url" => Ok(ValueType::Url),
                "bool" => Ok(ValueType::Bool),
                "email" => Ok(ValueType::Email),
                other => Err(format!(
                    "unknown type `{other}` (expected string, int, port, url, bool, email or {{\"enum\": [...]}})"
                )),
            },
            TypeSpec::Enum { values } => Ok(ValueType::Enum(values.clone())),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// Type overrides per variable, e.g. `{ "API_URL": "url" }`.
    pub types: BTreeMap<String, TypeSpec>,
    /// Variables that must be present and non-empty in local env files.
    pub required: Vec<String>,
    /// Suppressions: `"rule"` or `"rule:VARIABLE"`.
    pub ignore: Vec<String>,
    /// Severity overrides per rule id.
    pub severity: BTreeMap<String, Severity>,
    /// Path prefixes (relative to the project root) excluded from code scanning.
    pub exclude: Vec<String>,
}

impl Config {
    pub fn load(root: &Path) -> Result<Config, String> {
        let path = root.join(CONFIG_FILE);
        if !path.is_file() {
            return Ok(Config::default());
        }
        let text = std::fs::read_to_string(&path)
            .map_err(|e| format!("cannot read {CONFIG_FILE}: {e}"))?;
        let cfg: Config =
            serde_json::from_str(&text).map_err(|e| format!("invalid {CONFIG_FILE}: {e}"))?;
        for (name, spec) in &cfg.types {
            spec.to_value_type()
                .map_err(|e| format!("invalid type for `{name}`: {e}"))?;
        }
        Ok(cfg)
    }

    pub fn is_ignored(&self, rule: &str, variable: Option<&str>) -> bool {
        let with_var = variable.map(|v| format!("{rule}:{v}"));
        self.ignore
            .iter()
            .any(|entry| entry == rule || with_var.as_deref() == Some(entry.as_str()))
    }

    pub fn severity_for(&self, rule: &str, default: Severity) -> Severity {
        self.severity.get(rule).copied().unwrap_or(default)
    }

    pub fn is_excluded(&self, rel_path: &str) -> bool {
        self.exclude.iter().any(|prefix| {
            let p = prefix.trim_end_matches('/');
            rel_path == p || rel_path.starts_with(&format!("{p}/"))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_config() {
        let cfg: Config = serde_json::from_str(
            r#"{
              "types": { "API_URL": "url", "NODE_ENV": { "enum": ["development", "production"] } },
              "required": ["API_URL"],
              "ignore": ["missing-ci:FOO", "unused-example:BAR"],
              "severity": { "missing-local": "error" },
              "exclude": ["fixtures"]
            }"#,
        )
        .unwrap();
        assert_eq!(cfg.types.len(), 2);
        assert_eq!(
            cfg.severity_for("missing-local", Severity::Warning),
            Severity::Error
        );
        assert!(cfg.is_ignored("missing-ci", Some("FOO")));
        assert!(cfg.is_ignored("unused-example", Some("BAR")));
        assert!(!cfg.is_ignored("unused-example", Some("FOO")));
        assert!(!cfg.is_ignored("unused-example", None));
    }
}
