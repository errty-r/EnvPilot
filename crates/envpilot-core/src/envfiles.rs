//! Comparing and syncing dotenv files without exposing secret values.

use crate::dotenv;
use crate::values::{mask_secret, value_is_sensitive};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvDiffEntry {
    pub key: String,
    /// `onlyLeft`, `onlyRight` or `changed`
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_line: Option<u32>,
    pub masked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvDiffResult {
    pub left: String,
    pub right: String,
    pub entries: Vec<EnvDiffEntry>,
    pub left_errors: Vec<String>,
    pub right_errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvSyncResult {
    pub source: String,
    pub target: String,
    pub keys: Vec<String>,
    pub written: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
}

fn read_dotenv(path: &Path) -> Result<(BTreeMap<String, (String, u32)>, Vec<String>), String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let parsed = dotenv::parse(&text);
    let mut map = BTreeMap::new();
    for entry in &parsed.entries {
        map.insert(entry.key.clone(), (entry.value.clone(), entry.line));
    }
    let errors = parsed
        .errors
        .iter()
        .map(|e| format!("line {}:{}: {}", e.line, e.column, e.message))
        .collect();
    Ok((map, errors))
}

fn shown_value(key: &str, value: &str) -> (String, bool) {
    if value_is_sensitive(key, value) {
        (mask_secret(value), true)
    } else {
        (value.to_string(), false)
    }
}

/// Compares two dotenv files key by key. Secret-looking values are masked;
/// parse errors are returned alongside the differences.
pub fn diff_env_files(left: &Path, right: &Path) -> Result<EnvDiffResult, String> {
    let (left_map, left_errors) = read_dotenv(left)?;
    let (right_map, right_errors) = read_dotenv(right)?;
    let keys: BTreeSet<&String> = left_map.keys().chain(right_map.keys()).collect();
    let mut entries = Vec::new();
    for key in keys {
        let left_entry = left_map.get(key);
        let right_entry = right_map.get(key);
        match (left_entry, right_entry) {
            (Some((lv, _)), Some((rv, _))) if lv == rv => {}
            (Some((lv, ll)), Some((rv, rl))) => {
                let (lv_shown, lm) = shown_value(key, lv);
                let (rv_shown, rm) = shown_value(key, rv);
                entries.push(EnvDiffEntry {
                    key: key.clone(),
                    status: "changed".into(),
                    left_value: Some(lv_shown),
                    right_value: Some(rv_shown),
                    left_line: Some(*ll),
                    right_line: Some(*rl),
                    masked: lm || rm,
                });
            }
            (Some((lv, ll)), None) => {
                let (lv_shown, masked) = shown_value(key, lv);
                entries.push(EnvDiffEntry {
                    key: key.clone(),
                    status: "onlyLeft".into(),
                    left_value: Some(lv_shown),
                    right_value: None,
                    left_line: Some(*ll),
                    right_line: None,
                    masked,
                });
            }
            (None, Some((rv, rl))) => {
                let (rv_shown, masked) = shown_value(key, rv);
                entries.push(EnvDiffEntry {
                    key: key.clone(),
                    status: "onlyRight".into(),
                    left_value: None,
                    right_value: Some(rv_shown),
                    left_line: None,
                    right_line: Some(*rl),
                    masked,
                });
            }
            (None, None) => {}
        }
    }
    Ok(EnvDiffResult {
        left: left.to_string_lossy().to_string(),
        right: right.to_string_lossy().to_string(),
        entries,
        left_errors,
        right_errors,
    })
}

fn format_value(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    if value
        .chars()
        .any(|c| c.is_whitespace() || matches!(c, '#' | '"' | '\'' | '\\'))
    {
        format!(
            "\"{}\"",
            value
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
                .replace('\n', "\\n")
                .replace('\r', "\\r")
        )
    } else {
        value.to_string()
    }
}

pub(crate) fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
        }
    }
    let tmp = path.with_file_name(format!(
        ".{}.envpilot-{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        std::process::id()
    ));
    std::fs::write(&tmp, content).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    if let Ok(meta) = std::fs::metadata(path) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("cannot replace {}: {e}", path.display())
    })
}

pub(crate) fn backup_existing(target: &Path, content: &str) -> Option<String> {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir);
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let key = blake3::hash(parent.to_string_lossy().as_bytes())
        .to_hex()
        .to_string();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| "now".into());
    let dir = base
        .join("envpilot")
        .join(&key[..16])
        .join("backups")
        .join(stamp);
    let name = target.file_name()?.to_str()?;
    std::fs::create_dir_all(&dir).ok()?;
    std::fs::write(dir.join(name), content).ok()?;
    Some(dir.to_string_lossy().to_string())
}

/// Finds keys present in `source` but missing from `target` and optionally
/// appends them to `target`. Secret values are never copied into an example
/// file; keys are only added when missing, existing lines are left untouched.
pub fn sync_env_files(source: &Path, target: &Path, write: bool) -> Result<EnvSyncResult, String> {
    let (source_map, _) = read_dotenv(source)?;
    let existing = std::fs::read_to_string(target).unwrap_or_default();
    let (target_map, _) = if target.is_file() {
        let text = std::fs::read_to_string(target)
            .map_err(|e| format!("cannot read {}: {e}", target.display()))?;
        let parsed = dotenv::parse(&text);
        let mut map = BTreeMap::new();
        for entry in parsed.entries {
            map.insert(entry.key, entry.value);
        }
        (map, Some(text))
    } else {
        (BTreeMap::new(), None)
    };
    let keys: Vec<String> = source_map
        .keys()
        .filter(|key| !target_map.contains_key(*key))
        .cloned()
        .collect();
    let target_is_example = target
        .file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.to_ascii_lowercase().contains("example"))
        .unwrap_or(false);

    let mut written = false;
    let mut backup_dir = None;
    if write && !keys.is_empty() {
        let mut addition = String::new();
        for key in &keys {
            let value = if target_is_example {
                ""
            } else {
                source_map.get(key).map(|(v, _)| v.as_str()).unwrap_or("")
            };
            addition.push_str(&format!("{key}={}\n", format_value(value)));
        }
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        next.push_str(&addition);
        if target.is_file() {
            backup_dir = backup_existing(
                target,
                &std::fs::read_to_string(target).map_err(|e| e.to_string())?,
            );
        }
        atomic_write(target, &next)?;
        written = true;
    }
    Ok(EnvSyncResult {
        source: source.to_string_lossy().to_string(),
        target: target.to_string_lossy().to_string(),
        keys,
        written,
        backup_dir,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_reports_changes_and_masks_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join(".env.example");
        let right = dir.path().join(".env.local");
        std::fs::write(&left, "A=1\nSECRET=supersecretvalue123\nONLY_LEFT=x\n").unwrap();
        std::fs::write(&right, "A=2\nSECRET=othersecretvalue456\nONLY_RIGHT=y\n").unwrap();
        let diff = diff_env_files(&left, &right).unwrap();
        assert_eq!(diff.entries.len(), 4);
        let secret = diff.entries.iter().find(|e| e.key == "SECRET").unwrap();
        assert!(secret.masked);
        assert!(
            !secret
                .left_value
                .as_deref()
                .unwrap()
                .contains("supersecret")
        );
        assert_eq!(
            diff.entries.iter().find(|e| e.key == "A").unwrap().status,
            "changed"
        );
        assert_eq!(
            diff.entries
                .iter()
                .find(|e| e.key == "ONLY_LEFT")
                .unwrap()
                .status,
            "onlyLeft"
        );
        assert_eq!(
            diff.entries
                .iter()
                .find(|e| e.key == "ONLY_RIGHT")
                .unwrap()
                .status,
            "onlyRight"
        );
    }

    #[test]
    fn sync_preview_is_noop_and_write_appends_missing_keys() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join(".env.example");
        let dst = dir.path().join(".env.local");
        std::fs::write(&src, "A=1\nB=two words\nSECRET=abc123456789\n").unwrap();
        std::fs::write(&dst, "A=existing").unwrap();

        let preview = sync_env_files(&src, &dst, false).unwrap();
        assert_eq!(preview.keys, vec!["B", "SECRET"]);
        assert!(!preview.written);
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "A=existing");

        let applied = sync_env_files(&src, &dst, true).unwrap();
        assert!(applied.written);
        assert!(applied.backup_dir.is_some());
        let text = std::fs::read_to_string(&dst).unwrap();
        assert!(text.starts_with("A=existing\nB=\"two words\"\n"));
        assert!(text.contains("SECRET=abc123456789"));
    }

    #[test]
    fn sync_into_example_never_copies_values() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join(".env.local");
        let dst = dir.path().join(".env.example");
        std::fs::write(&src, "API_TOKEN=topsecret123456\n").unwrap();
        std::fs::write(&dst, "").unwrap();
        let applied = sync_env_files(&src, &dst, true).unwrap();
        assert!(applied.written);
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "API_TOKEN=\n");
    }
}
