//! Adds entries to the `ignore` list of the project configuration while keeping
//! comments and formatting of `envpilot.toml` intact (via `toml_edit`).

use crate::config::{CONFIG_FILE_JSON, CONFIG_FILE_TOML};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use toml_edit::{Array, DocumentMut, Item, Value as TomlValue};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreOutcome {
    /// Config file that was written (relative to the project root).
    pub file: String,
    /// The ignore entry (`rule` or `rule:VARIABLE`).
    pub entry: String,
    /// False when the entry already existed.
    pub added: bool,
}

fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let tmp = parent.join(format!(
        ".{}.envpilot-{}.tmp",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("config"),
        std::process::id()
    ));
    std::fs::write(&tmp, content).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    if let Ok(meta) = std::fs::metadata(path) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("cannot replace {}: {e}", path.display())
    })
}

/// Adds `rule` / `rule:VARIABLE` to the project's ignore list.
///
/// `envpilot.toml` is preferred and edited in place with formatting preserved;
/// if only the legacy `envpilot.json` exists it is updated instead. Creates
/// `envpilot.toml` when neither file exists.
pub fn add_ignore(
    root: &Path,
    rule: &str,
    variable: Option<&str>,
) -> Result<IgnoreOutcome, String> {
    let rule = rule.trim();
    if rule.is_empty() {
        return Err("rule id must not be empty".into());
    }
    let entry = match variable.map(str::trim) {
        Some(v) if !v.is_empty() => format!("{rule}:{v}"),
        _ => rule.to_string(),
    };

    let toml_path = root.join(CONFIG_FILE_TOML);
    let json_path = root.join(CONFIG_FILE_JSON);

    if toml_path.is_file() || !json_path.is_file() {
        let mut doc: DocumentMut = if toml_path.is_file() {
            std::fs::read_to_string(&toml_path)
                .map_err(|e| format!("cannot read {CONFIG_FILE_TOML}: {e}"))?
                .parse()
                .map_err(|e| format!("invalid {CONFIG_FILE_TOML}: {e}"))?
        } else {
            DocumentMut::new()
        };

        let already = doc
            .get("ignore")
            .and_then(|item| item.as_array())
            .map(|array| array.iter().any(|v| v.as_str() == Some(entry.as_str())))
            .unwrap_or(false);
        if already {
            return Ok(IgnoreOutcome {
                file: CONFIG_FILE_TOML.to_string(),
                entry,
                added: false,
            });
        }

        let mut array = doc
            .get("ignore")
            .and_then(|item| item.as_array())
            .cloned()
            .unwrap_or_else(Array::new);
        array.push(entry.as_str());
        doc["ignore"] = Item::Value(TomlValue::Array(array));
        let rendered = doc.to_string();
        // Make sure the edited document is still valid before replacing the file.
        rendered
            .parse::<DocumentMut>()
            .map_err(|e| format!("refusing to write invalid {CONFIG_FILE_TOML}: {e}"))?;
        atomic_write(&toml_path, &rendered)?;
        return Ok(IgnoreOutcome {
            file: CONFIG_FILE_TOML.to_string(),
            entry,
            added: true,
        });
    }

    // Legacy JSON configuration.
    let text = std::fs::read_to_string(&json_path)
        .map_err(|e| format!("cannot read {CONFIG_FILE_JSON}: {e}"))?;
    let mut value: Value =
        serde_json::from_str(&text).map_err(|e| format!("invalid {CONFIG_FILE_JSON}: {e}"))?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| format!("{CONFIG_FILE_JSON} must contain a JSON object"))?;
    let ignore = object
        .entry("ignore")
        .or_insert_with(|| Value::Array(Vec::new()));
    let array = ignore
        .as_array_mut()
        .ok_or_else(|| "`ignore` in envpilot.json must be an array".to_string())?;
    if array.iter().any(|v| v.as_str() == Some(entry.as_str())) {
        return Ok(IgnoreOutcome {
            file: CONFIG_FILE_JSON.to_string(),
            entry,
            added: false,
        });
    }
    array.push(Value::String(entry.clone()));
    let rendered = format!(
        "{}\n",
        serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?
    );
    atomic_write(&json_path, &rendered)?;
    Ok(IgnoreOutcome {
        file: CONFIG_FILE_JSON.to_string(),
        entry,
        added: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_ignore_and_preserves_comments_and_tables() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(CONFIG_FILE_TOML),
            "# keep me\nrequired = [\"API_URL\"]\n\n[types]\nPORT = \"port\"\n",
        )
        .unwrap();
        let out = add_ignore(dir.path(), "unused-example", Some("OLD_KEY")).unwrap();
        assert!(out.added);
        assert_eq!(out.entry, "unused-example:OLD_KEY");
        assert_eq!(out.file, CONFIG_FILE_TOML);
        let text = std::fs::read_to_string(dir.path().join(CONFIG_FILE_TOML)).unwrap();
        assert!(text.contains("# keep me"));
        assert!(text.contains("[types]"));
        assert!(text.contains("unused-example:OLD_KEY"));
        // Parseable and the new value survives.
        let parsed: crate::config::Config = toml::from_str(&text).unwrap();
        assert!(parsed.is_ignored("unused-example", Some("OLD_KEY")));
        assert!(!parsed.is_ignored("unused-example", None));
        assert!(!parsed.is_ignored("unused-example", Some("OTHER")));

        // Second call is idempotent.
        let again = add_ignore(dir.path(), "unused-example", Some("OLD_KEY")).unwrap();
        assert!(!again.added);
    }

    #[test]
    fn creates_toml_when_no_config_exists() {
        let dir = tempfile::tempdir().unwrap();
        let out = add_ignore(dir.path(), "missing-ci", None).unwrap();
        assert!(out.added);
        assert!(dir.path().join(CONFIG_FILE_TOML).is_file());
        let parsed: crate::config::Config =
            toml::from_str(&std::fs::read_to_string(dir.path().join(CONFIG_FILE_TOML)).unwrap())
                .unwrap();
        assert!(parsed.is_ignored("missing-ci", Some("ANY")));
    }

    #[test]
    fn updates_legacy_json_when_only_json_exists() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(CONFIG_FILE_JSON),
            "{\n  \"required\": [\"FOO\"],\n  \"ignore\": [\"missing-ci:X\"]\n}\n",
        )
        .unwrap();
        let out = add_ignore(dir.path(), "unused-example", Some("BAR")).unwrap();
        assert!(out.added);
        assert_eq!(out.file, CONFIG_FILE_JSON);
        let parsed: crate::config::Config = serde_json::from_str(
            &std::fs::read_to_string(dir.path().join(CONFIG_FILE_JSON)).unwrap(),
        )
        .unwrap();
        assert!(parsed.is_ignored("unused-example", Some("BAR")));
        assert!(parsed.is_ignored("missing-ci", Some("X")));
        assert_eq!(parsed.required, vec!["FOO"]);
        assert!(!dir.path().join(CONFIG_FILE_TOML).exists());
    }

    #[test]
    fn rejects_empty_rule() {
        let dir = tempfile::tempdir().unwrap();
        assert!(add_ignore(dir.path(), "  ", None).is_err());
    }
}
