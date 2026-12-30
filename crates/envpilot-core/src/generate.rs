//! Generates missing `.env.example` declarations without exposing local values.

use crate::config::Config;
use crate::envfiles::{atomic_write, backup_existing};
use crate::scanner;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvGenerateTarget {
    pub target: String,
    pub keys: Vec<String>,
    pub written: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvGenerateResult {
    pub target: String,
    pub keys: Vec<String>,
    pub written: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<EnvGenerateTarget>,
}

fn valid_key(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn dirname_of(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("")
}

fn nearest_example(sources: &scanner::ConfigSources, from_file: Option<&str>) -> Option<String> {
    let candidates: Vec<&str> = sources
        .dotenv
        .iter()
        .filter(|src| src.role == "example")
        .map(|src| src.rel.as_str())
        .collect();
    if candidates.len() == 1 {
        return candidates.first().map(|s| (*s).to_string());
    }
    let file = from_file?;
    let mut best: Option<(usize, &str)> = None;
    for candidate in candidates {
        let dir = dirname_of(candidate);
        let score = if dir.is_empty() {
            Some(0)
        } else if file == candidate || file.starts_with(&format!("{dir}/")) {
            Some(dir.len())
        } else {
            None
        };
        if let Some(score) = score {
            if best.is_none_or(|(best_score, _)| score > best_score) {
                best = Some((score, candidate));
            }
        }
    }
    best.map(|(_, candidate)| candidate.to_string())
}

fn existing_keys(sources: &scanner::ConfigSources, target: &str) -> BTreeSet<String> {
    if let Some(src) = sources
        .dotenv
        .iter()
        .find(|src| src.role == "example" && src.rel == target)
    {
        return src
            .parsed
            .entries
            .iter()
            .map(|e| e.key.clone())
            .chain(src.commented.iter().map(|a| a.key.clone()))
            .collect();
    }
    BTreeSet::new()
}

/// Finds variables used by code/Compose, required or typed in project config, but
/// missing from the example env file. Each missing key is routed to the example file
/// of its own nested project. Optionally appends them as `KEY=` (values are never
/// copied), preserving existing files and creating a backup before writing each one.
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
    let primary = sources
        .example_path
        .clone()
        .unwrap_or_else(|| ".env.example".to_string());

    let mut groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for finding in &analysis.findings {
        if finding.rule != "missing-example" {
            continue;
        }
        let Some(variable) = finding.variable.as_deref() else {
            continue;
        };
        if !valid_key(variable) {
            continue;
        }
        let target =
            nearest_example(&sources, finding.file.as_deref()).unwrap_or_else(|| primary.clone());
        groups
            .entry(target)
            .or_default()
            .insert(variable.to_string());
    }
    for name in config
        .required
        .iter()
        .chain(config.types.keys())
        .filter(|name| valid_key(name))
    {
        groups
            .entry(primary.clone())
            .or_default()
            .insert(name.clone());
    }

    let mut targets: Vec<EnvGenerateTarget> = Vec::new();
    for (target, wanted) in groups {
        let existing = existing_keys(&sources, &target);
        let keys: Vec<String> = wanted
            .into_iter()
            .filter(|key| !existing.contains(key))
            .collect();
        if keys.is_empty() {
            continue;
        }
        let mut written = false;
        let mut backup_dir = None;
        if write {
            let target_path = root.join(&target);
            let source_content = sources
                .dotenv
                .iter()
                .find(|src| src.role == "example" && src.rel == target)
                .map(|src| src.content.clone());
            let mut next = match source_content {
                Some(content) => content,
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
        targets.push(EnvGenerateTarget {
            target,
            keys,
            written,
            backup_dir,
        });
    }

    if targets.is_empty() {
        return Ok(EnvGenerateResult {
            target: primary,
            keys: Vec::new(),
            written: false,
            backup_dir: None,
            targets: Vec::new(),
        });
    }
    if targets.len() == 1 {
        let only = &targets[0];
        return Ok(EnvGenerateResult {
            target: only.target.clone(),
            keys: only.keys.clone(),
            written: only.written,
            backup_dir: only.backup_dir.clone(),
            targets,
        });
    }
    let all_keys: Vec<String> = targets
        .iter()
        .flat_map(|target| target.keys.iter().cloned())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let backup_dir = targets.iter().find_map(|target| target.backup_dir.clone());
    Ok(EnvGenerateResult {
        target: targets[0].target.clone(),
        keys: all_keys,
        written: targets.iter().any(|target| target.written),
        backup_dir,
        targets,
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
    fn workspace_generate_targets_each_nested_example() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "service_a/.env.example", "A=1\n");
        write(
            root,
            "service_a/src/a.ts",
            "console.log(process.env.MISSING_A);\n",
        );
        write(root, "service_b/.env.example", "B=1\n");
        write(
            root,
            "service_b/src/b.ts",
            "console.log(process.env.MISSING_B);\n",
        );

        let preview = generate_env_example(root, false).unwrap();
        let targets: Vec<(&str, Vec<&str>)> = preview
            .targets
            .iter()
            .map(|target| {
                (
                    target.target.as_str(),
                    target.keys.iter().map(String::as_str).collect(),
                )
            })
            .collect();
        assert_eq!(
            targets,
            vec![
                ("service_a/.env.example", vec!["MISSING_A"]),
                ("service_b/.env.example", vec!["MISSING_B"]),
            ]
        );
        assert!(!preview.written);

        let applied = generate_env_example(root, true).unwrap();
        assert!(applied.written);
        assert_eq!(applied.targets.len(), 2);
        assert!(applied.targets.iter().all(|target| target.written));
        assert!(
            applied
                .targets
                .iter()
                .all(|target| target.backup_dir.is_some())
        );
        assert_eq!(
            fs::read_to_string(root.join("service_a/.env.example")).unwrap(),
            "A=1\nMISSING_A=\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("service_b/.env.example")).unwrap(),
            "B=1\nMISSING_B=\n"
        );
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
