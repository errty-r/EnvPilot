use crate::model::{Severity, ValueType};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

pub const CONFIG_FILE_TOML: &str = "envpilot.toml";
pub const CONFIG_FILE_JSON: &str = "envpilot.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum TypeSpec {
    Simple(String),
    Enum {
        #[serde(rename = "enum")]
        values: Vec<String>,
    },
    Regex {
        regex: String,
    },
    Range {
        min: Option<i64>,
        max: Option<i64>,
    },
    StringLength {
        #[serde(rename = "minLength")]
        min_length: Option<usize>,
        #[serde(rename = "maxLength")]
        max_length: Option<usize>,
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
                "duration" => Ok(ValueType::Duration),
                "uuid" => Ok(ValueType::Uuid),
                "csv" => Ok(ValueType::Csv),
                "json" => Ok(ValueType::Json),
                other => Err(format!(
                    "unknown type `{other}` (expected string, int, port, url, bool, email, duration, uuid, csv, json, {{\"enum\": [...]}}, {{\"regex\": \"...\"}}, {{\"min\": ..., \"max\": ...}} or {{\"minLength\": ..., \"maxLength\": ...}})"
                )),
            },
            TypeSpec::Enum { values } => Ok(ValueType::Enum(values.clone())),
            TypeSpec::Regex { regex } => {
                regex::Regex::new(regex).map_err(|e| format!("invalid regex `{regex}`: {e}"))?;
                Ok(ValueType::Regex(regex.clone()))
            }
            TypeSpec::StringLength {
                min_length,
                max_length,
            } => {
                if min_length.is_none() && max_length.is_none() {
                    return Err("stringLength requires `minLength` and/or `maxLength`".into());
                }
                if let (Some(min), Some(max)) = (min_length, max_length) {
                    if min > max {
                        return Err(format!(
                            "stringLength `minLength` ({min}) is greater than `maxLength` ({max})"
                        ));
                    }
                }
                Ok(ValueType::StringLength {
                    min: *min_length,
                    max: *max_length,
                })
            }
            TypeSpec::Range { min, max } => {
                if min.is_none() && max.is_none() {
                    return Err("range requires `min` and/or `max`".into());
                }
                if let (Some(min), Some(max)) = (min, max) {
                    if min > max {
                        return Err(format!("range `min` ({min}) is greater than `max` ({max})"));
                    }
                }
                Ok(ValueType::Range {
                    min: *min,
                    max: *max,
                })
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// Type overrides per variable, e.g. `[types] API_URL = "url"`.
    pub types: BTreeMap<String, TypeSpec>,
    /// Variables that must be present and non-empty in local env files.
    pub required: Vec<String>,
    /// Suppressions: `"rule"` or `"rule:VARIABLE"`.
    pub ignore: Vec<String>,
    /// Severity overrides per rule id.
    pub severity: BTreeMap<String, Severity>,
    /// Path prefixes (relative to the project root) excluded from code scanning.
    pub exclude: Vec<String>,
    /// Explicit workspace project directories (relative to the root). When empty,
    /// config discovery walks the whole workspace recursively.
    pub projects: Vec<String>,
    /// Additional Compose files (relative to the root, may point outside it).
    pub compose: Vec<String>,
    /// Optional Compose files: missing paths are ignored silently.
    pub optional_compose: Vec<String>,
    /// Variables that must be provided by CI when CI checks are enabled.
    pub ci_required: Vec<String>,
    /// Variables that do not need to be set in local env files.
    pub local_optional: Vec<String>,
    /// Extra library variables treated as optional reads (for example license keys).
    pub extra_variables: Vec<String>,
    /// Section name aliases: referenced section -> env prefix (`"Settings" = "Booking"`).
    pub section_aliases: BTreeMap<String, String>,
    /// Code variable name aliases -> env variable name.
    pub variable_aliases: BTreeMap<String, String>,
}

/// Result of loading project configuration, including which file it came from.
#[derive(Debug, Clone)]
pub struct LoadedConfig {
    pub config: Config,
    /// File name relative to the project root (`envpilot.toml` or `envpilot.json`).
    pub source: Option<&'static str>,
}

#[derive(Debug, Clone)]
pub struct ConfigError {
    pub file: &'static str,
    pub message: String,
}

/// Matching for `ignore` entries: `*` matches any sequence, `?` matches one character.
fn glob_match(pattern: &str, value: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let value: Vec<char> = value.chars().collect();
    let (mut p, mut v) = (0usize, 0usize);
    let (mut star, mut backtrack) = (None, 0usize);
    while v < value.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == value[v]) {
            p += 1;
            v += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            p += 1;
            backtrack = v;
        } else if let Some(star_index) = star {
            p = star_index + 1;
            backtrack += 1;
            v = backtrack;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

/// Resolves `path` relative to a workspace-relative directory `prefix`, with
/// lexical `..` processing (`service-a` + `../infra/compose.yml` -> `infra/compose.yml`).
pub(crate) fn join_relative_path(prefix: &str, path: &str) -> String {
    let normalized = path.replace('\\', "/");
    if normalized.starts_with('/') {
        return normalized;
    }
    let mut parts: Vec<String> = prefix
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .map(str::to_string)
        .collect();
    for segment in normalized.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if let Some(last) = parts.last() {
                    if last != ".." {
                        parts.pop();
                    } else {
                        parts.push("..".into());
                    }
                } else {
                    parts.push("..".into());
                }
            }
            other => parts.push(other.to_string()),
        }
    }
    parts.join("/")
}

impl Config {
    /// Loads project configuration. `envpilot.toml` takes precedence over the
    /// legacy `envpilot.json`; when neither exists, defaults are returned.
    pub fn load(root: &Path) -> Result<LoadedConfig, ConfigError> {
        let toml_path = root.join(CONFIG_FILE_TOML);
        if toml_path.is_file() {
            let text = std::fs::read_to_string(&toml_path).map_err(|e| ConfigError {
                file: CONFIG_FILE_TOML,
                message: format!("cannot read {CONFIG_FILE_TOML}: {e}"),
            })?;
            let cfg: Config = toml::from_str(&text).map_err(|e| ConfigError {
                file: CONFIG_FILE_TOML,
                message: format!("invalid {CONFIG_FILE_TOML}: {e}"),
            })?;
            cfg.validate(CONFIG_FILE_TOML)?;
            return Ok(LoadedConfig {
                config: cfg,
                source: Some(CONFIG_FILE_TOML),
            });
        }

        let json_path = root.join(CONFIG_FILE_JSON);
        if json_path.is_file() {
            let text = std::fs::read_to_string(&json_path).map_err(|e| ConfigError {
                file: CONFIG_FILE_JSON,
                message: format!("cannot read {CONFIG_FILE_JSON}: {e}"),
            })?;
            let cfg: Config = serde_json::from_str(&text).map_err(|e| ConfigError {
                file: CONFIG_FILE_JSON,
                message: format!("invalid {CONFIG_FILE_JSON}: {e}"),
            })?;
            cfg.validate(CONFIG_FILE_JSON)?;
            return Ok(LoadedConfig {
                config: cfg,
                source: Some(CONFIG_FILE_JSON),
            });
        }

        Ok(LoadedConfig {
            config: Config::default(),
            source: None,
        })
    }

    /// Loads an explicit config file (TOML unless the extension is `.json`).
    pub fn load_file(path: &Path) -> Result<Config, String> {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        let is_json = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"));
        let cfg: Config = if is_json {
            serde_json::from_str(&text).map_err(|e| format!("invalid JSON config: {e}"))?
        } else {
            toml::from_str(&text).map_err(|e| format!("invalid TOML config: {e}"))?
        };
        cfg.validate(if is_json {
            CONFIG_FILE_JSON
        } else {
            CONFIG_FILE_TOML
        })
        .map_err(|e| e.message)?;
        Ok(cfg)
    }

    fn validate(&self, file: &'static str) -> Result<(), ConfigError> {
        for (name, spec) in &self.types {
            spec.to_value_type().map_err(|e| ConfigError {
                file,
                message: format!("invalid type for `{name}`: {e}"),
            })?;
        }
        Ok(())
    }

    /// Merges a service config over the workspace root config. Service rule
    /// lists are scoped to that service by the caller; maps override root keys
    /// and `exclude` paths are resolved relative to the service directory.
    pub fn merge_service(base: &Config, service: &Config, prefix: &str) -> Config {
        let mut out = base.clone();
        out.required.extend(service.required.iter().cloned());
        out.ignore.extend(service.ignore.iter().cloned());
        out.ci_required.extend(service.ci_required.iter().cloned());
        out.local_optional
            .extend(service.local_optional.iter().cloned());
        out.extra_variables
            .extend(service.extra_variables.iter().cloned());
        out.types.extend(service.types.clone());
        out.severity.extend(service.severity.clone());
        out.section_aliases.extend(service.section_aliases.clone());
        out.variable_aliases
            .extend(service.variable_aliases.clone());
        for excluded in &service.exclude {
            out.exclude
                .push(join_relative_path(prefix, excluded.trim()));
        }
        // Workspace discovery fields are handled by the workspace loader.
        out.projects = Vec::new();
        out.compose = Vec::new();
        out.optional_compose = Vec::new();
        out
    }

    pub fn is_ignored(&self, rule: &str, variable: Option<&str>) -> bool {
        self.ignore.iter().any(|entry| {
            let entry = entry.trim();
            if entry.is_empty() {
                return false;
            }
            match entry.split_once(':') {
                Some((pattern, variable_pattern)) => {
                    let Some(name) = variable else { return false };
                    glob_match(pattern, rule) && glob_match(variable_pattern, name)
                }
                None => glob_match(entry, rule),
            }
        })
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
    fn deserializes_json_config() {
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

    #[test]
    fn validates_regex_and_range_types() {
        let cfg: Config = toml::from_str(
            r#"
              [types]
              SLUG = { regex = "^[a-z0-9-]+$" }
              WORKERS = { min = 1, max = 32 }
            "#,
        )
        .unwrap();
        assert!(matches!(
            cfg.types.get("SLUG").unwrap().to_value_type().unwrap(),
            ValueType::Regex(_)
        ));
        assert!(matches!(
            cfg.types.get("WORKERS").unwrap().to_value_type().unwrap(),
            ValueType::Range {
                min: Some(1),
                max: Some(32)
            }
        ));
        let extra: Config = toml::from_str(
            r#"
              [types]
              TIMEOUT = "duration"
              ID = "uuid"
              ALLOWED = "csv"
              PAYLOAD = "json"
              NAME = { minLength = 2, maxLength = 20 }
            "#,
        )
        .unwrap();
        for key in ["TIMEOUT", "ID", "ALLOWED", "PAYLOAD", "NAME"] {
            assert!(extra.types.get(key).unwrap().to_value_type().is_ok());
        }
        let bad: Config = toml::from_str(
            r#"
              [types]
              SLUG = { regex = "[" }
            "#,
        )
        .unwrap();
        assert!(bad.validate(CONFIG_FILE_TOML).is_err());
        let bad_range: Config = toml::from_str(
            r#"
              [types]
              WORKERS = { min = 5, max = 1 }
            "#,
        )
        .unwrap();
        assert!(bad_range.validate(CONFIG_FILE_TOML).is_err());
        let typo: Result<Config, _> = toml::from_str(
            r#"
              [types]
              WORKERS = { min = 1, maax = 5 }
            "#,
        );
        assert!(typo.is_err(), "unknown type options must be rejected");
        let typo_table: Result<Config, _> = toml::from_str(
            r#"
              [types]
              SLUG = { regexx = "^[a-z]+$" }
            "#,
        );
        assert!(
            typo_table.is_err(),
            "misspelled type tables must be rejected"
        );
    }

    #[test]
    fn merges_service_config_over_workspace_base() {
        let base: Config = toml::from_str(
            r#"
              required = ["SHARED"]
              ignore = ["unused-example:ROOT_*"]
              [types]
              PORT = "int"
              API_URL = "url"
            "#,
        )
        .unwrap();
        let service: Config = toml::from_str(
            r#"
              required = ["SERVICE_ONLY"]
              ignore = ["missing-ci:DB_*"]
              exclude = ["vendor"]
              [types]
              PORT = "port"
              [severity]
              missing-ci = "info"
            "#,
        )
        .unwrap();
        let merged = Config::merge_service(&base, &service, "services/api");
        assert!(merged.required.contains(&"SHARED".into()));
        assert!(merged.required.contains(&"SERVICE_ONLY".into()));
        assert!(merged.is_ignored("missing-ci", Some("DB_URL")));
        assert!(merged.is_ignored("unused-example", Some("ROOT_X")));
        assert!(matches!(
            merged.types.get("PORT").unwrap().to_value_type().unwrap(),
            ValueType::Port
        ));
        assert!(merged.types.contains_key("API_URL"));
        assert_eq!(
            merged.severity_for("missing-ci", Severity::Warning),
            Severity::Info
        );
        assert!(merged.exclude.contains(&"services/api/vendor".into()));
        assert_eq!(
            join_relative_path("services/api", "../infra/compose.yml"),
            "services/infra/compose.yml"
        );
        assert_eq!(
            join_relative_path("", "../infra/compose.yml"),
            "../infra/compose.yml"
        );
    }

    #[test]
    fn ignores_entries_with_glob_patterns() {
        let cfg: Config = toml::from_str(
            r#"
              ignore = [
                "unused-example:LEGACY_*",
                "missing-ci:STRIPE_KE?",
                "dynamic-access",
                "*:DEBUG_*",
              ]
            "#,
        )
        .unwrap();
        assert!(cfg.is_ignored("unused-example", Some("LEGACY_TOKEN")));
        assert!(!cfg.is_ignored("unused-example", Some("TOKEN")));
        assert!(cfg.is_ignored("missing-ci", Some("STRIPE_KEY")));
        assert!(!cfg.is_ignored("missing-ci", Some("STRIPE_KEY_ID")));
        assert!(cfg.is_ignored("dynamic-access", None));
        assert!(cfg.is_ignored("dynamic-access", Some("X")));
        assert!(cfg.is_ignored("any-rule", Some("DEBUG_MODE")));
        assert!(!cfg.is_ignored("any-rule", Some("MODE")));
    }

    #[test]
    fn deserializes_toml_config() {
        let cfg: Config = toml::from_str(
            r#"
              required = ["DATABASE_URL"]
              ignore = ["missing-ci:OPTIONAL", "dynamic-access"]
              exclude = ["vendor", "fixtures"]

              [types]
              API_URL = "url"
              PORT = "port"
              NODE_ENV = { enum = ["development", "test", "production"] }
              SLUG = { regex = "^[a-z0-9-]+$" }
              WORKERS = { min = 1, max = 32 }

              [severity]
              missing-ci = "info"
              unused-example = "error"
            "#,
        )
        .unwrap();
        assert_eq!(cfg.required, vec!["DATABASE_URL"]);
        assert!(cfg.is_ignored("missing-ci", Some("OPTIONAL")));
        assert!(cfg.is_ignored("dynamic-access", None));
        assert!(cfg.is_excluded("vendor/lib/x"));
        assert!(!cfg.is_excluded("src/vendor.ts"));
        let typo = toml::from_str::<Config>("requred = [\"API_URL\"]\n");
        assert!(typo.is_err(), "unknown config keys must be rejected");
        assert!(matches!(
            cfg.types.get("API_URL").unwrap().to_value_type().unwrap(),
            ValueType::Url
        ));
        assert_eq!(
            cfg.types.get("NODE_ENV").unwrap().to_value_type().unwrap(),
            ValueType::Enum(vec![
                "development".into(),
                "test".into(),
                "production".into()
            ])
        );
        assert_eq!(
            cfg.severity_for("missing-ci", Severity::Warning),
            Severity::Info
        );
        assert_eq!(
            cfg.severity_for("unused-example", Severity::Warning),
            Severity::Error
        );
    }

    #[test]
    fn toml_takes_precedence_over_json() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(CONFIG_FILE_TOML),
            "required = [\"FROM_TOML\"]\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join(CONFIG_FILE_JSON),
            "{\"required\": [\"FROM_JSON\"]}",
        )
        .unwrap();
        let loaded = Config::load(dir.path()).unwrap();
        assert_eq!(loaded.source, Some(CONFIG_FILE_TOML));
        assert_eq!(loaded.config.required, vec!["FROM_TOML"]);
    }

    #[test]
    fn loads_json_when_no_toml_exists() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(CONFIG_FILE_JSON),
            "{\"required\": [\"FROM_JSON\"]}",
        )
        .unwrap();
        let loaded = Config::load(dir.path()).unwrap();
        assert_eq!(loaded.source, Some(CONFIG_FILE_JSON));
        assert_eq!(loaded.config.required, vec!["FROM_JSON"]);
    }

    #[test]
    fn invalid_toml_reports_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE_TOML), "required = [").unwrap();
        let err = Config::load(dir.path()).unwrap_err();
        assert_eq!(err.file, CONFIG_FILE_TOML);
        assert!(err.message.contains("invalid envpilot.toml"));
    }

    #[test]
    fn unknown_type_in_toml_reports_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(CONFIG_FILE_TOML),
            "[types]\nFOO = \"banana\"\n",
        )
        .unwrap();
        let err = Config::load(dir.path()).unwrap_err();
        assert_eq!(err.file, CONFIG_FILE_TOML);
        assert!(err.message.contains("unknown type `banana`"));
    }

    #[test]
    fn missing_config_uses_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = Config::load(dir.path()).unwrap();
        assert!(loaded.source.is_none());
        assert!(loaded.config.types.is_empty());
    }
}

#[test]
fn workspace_and_alias_config_fields() {
    let cfg: Config = toml::from_str(
        r#"
          projects = ["gateway/identity", "management"]
          compose = ["../infrastructure/docker-compose.yml"]
          ci_required = ["CONNECTION_STRING"]
          local_optional = ["OPTIONAL_LOCAL"]
          extra_variables = ["CUSTOM_LIB_KEY"]

          [section_aliases]
          Settings = "Booking"

          [variable_aliases]
          DB_URL = "DATABASE_URL"
        "#,
    )
    .unwrap();
    assert_eq!(cfg.projects.len(), 2);
    assert_eq!(cfg.compose, vec!["../infrastructure/docker-compose.yml"]);
    assert_eq!(cfg.ci_required, vec!["CONNECTION_STRING"]);
    assert_eq!(cfg.local_optional, vec!["OPTIONAL_LOCAL"]);
    assert_eq!(cfg.extra_variables, vec!["CUSTOM_LIB_KEY"]);
    assert_eq!(
        cfg.section_aliases.get("Settings").map(String::as_str),
        Some("Booking")
    );
    assert_eq!(
        cfg.variable_aliases.get("DB_URL").map(String::as_str),
        Some("DATABASE_URL")
    );
}
