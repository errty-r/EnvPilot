//! Generates missing `.env.example` declarations without exposing local values.

use crate::config::Config;
use crate::envfiles::{atomic_write, backup_existing};
use crate::scanner;
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvGenerateResult {
    pub target: String,
    pub keys: Vec<String>,
    pub written: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
}

fn valid_key(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Finds variables used by code/Compose, required or typed in project config, but
/// missing from the example env file. Optionally appends them as `KEY=` (values are
/// never copied), preserving the existing file and creating a backup before writing.
pub fn generate_env_example(root: &Path, write: bool) -> Result<EnvGenerateResult, String> {
    let root = root
        .canonicalize()
        .map_err(|e| format!("cannot resolve project root {}: {e}", root.display()))?;
    if !root.is_dir() {
        return Err(format!(
            "project root is not a directory: {}",
            root.display()
        ));
    }
    let analysis = crate::analyze_project(&root);
    let config = Config::load(&root).map(|l| l.config).unwrap_or_default();
    let sources = scanner::discover_config_sources(&root, &config.exclude);
    let target = sources
        .example_path
        .clone()
        .unwrap_or_else(|| ".env.example".to_string());
    let example = sources
        .dotenv
        .iter()
        .find(|s| s.role == "example" && s.rel == target);
    let existing_keys: BTreeSet<String> = example
        .map(|s| s.parsed.entries.iter().map(|e| e.key.clone()).collect())
        .unwrap_or_default();

    let mut wanted: BTreeSet<String> = BTreeSet::new();
    for finding in &analysis.findings {
        if finding.rule == "missing-example" {
            if let Some(variable) = &finding.variable {
                wanted.insert(variable.clone());
            }
        }
    }
    for name in config
        .required
        .iter()
        .chain(config.types.keys())
        .filter(|name| valid_key(name))
    {
        wanted.insert(name.clone());
    }
    let keys: Vec<String> = wanted
        .into_iter()
        .filter(|key| !existing_keys.contains(key))
        .collect();

    let mut written = false;
    let mut backup_dir = None;
    if write && !keys.is_empty() {
        let target_path = root.join(&target);
        let mut next = match example {
            Some(src) => src.content.clone(),
            None => std::fs::read_to_string(&target_path).unwrap_or_default(),
        };
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        for key in &keys {
            next.push_str(key);
            next.push_str("=\n");
        }
        if target_path.is_file() {
            backup_dir = backup_existing(
                &target_path,
                &std::fs::read_to_string(&target_path).map_err(|e| e.to_string())?,
            );
        }
        atomic_write(&target_path, &next)?;
        written = true;
    }

    Ok(EnvGenerateResult {
        target,
        keys,
        written,
        backup_dir,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn preview_lists_missing_keys_and_write_appends_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, ".env.example", "EXISTING=1");
        write(root, ".env.local", "EXISTING=1\nSECRET=topsecret123456\n");
        write(
            root,
            "src/app.ts",
            "console.log(process.env.MISSING_A, process.env.MISSING_B);\n",
        );
        write(root, "envpilot.toml", "required = [\"REQUIRED_KEY\"]\n");

        let preview = generate_env_example(root, false).unwrap();
        assert_eq!(preview.target, ".env.example");
        assert_eq!(preview.keys, vec!["MISSING_A", "MISSING_B", "REQUIRED_KEY"]);
        assert!(!preview.written);
        assert_eq!(
            fs::read_to_string(root.join(".env.example")).unwrap(),
            "EXISTING=1"
        );

        let applied = generate_env_example(root, true).unwrap();
        assert!(applied.written);
        assert!(applied.backup_dir.is_some());
        let text = fs::read_to_string(root.join(".env.example")).unwrap();
        assert_eq!(text, "EXISTING=1\nMISSING_A=\nMISSING_B=\nREQUIRED_KEY=\n");
        assert!(!text.contains("topsecret"));
        let backup =
            fs::read_to_string(Path::new(&applied.backup_dir.unwrap()).join(".env.example"))
                .unwrap();
        assert_eq!(backup, "EXISTING=1");

        let again = generate_env_example(root, false).unwrap();
        assert!(again.keys.is_empty());
        let after = crate::analyze_project(root);
        assert!(!after.findings.iter().any(|f| f.rule == "missing-example"));
    }

    #[test]
    fn uses_existing_example_name_and_skips_invalid_config_keys() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, ".env.sample", "A=1\n");
        write(
            root,
            "envpilot.toml",
            "required = [\"BAD KEY\", \"GOOD_KEY\"]\n",
        );
        let result = generate_env_example(root, true).unwrap();
        assert_eq!(result.target, ".env.sample");
        assert_eq!(result.keys, vec!["GOOD_KEY"]);
        assert!(
            fs::read_to_string(root.join(".env.sample"))
                .unwrap()
                .ends_with("A=1\nGOOD_KEY=\n")
        );
    }
}
