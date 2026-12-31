use super::{ConfigSources, DotenvSource, SKIP_DIRS, YamlSource};
use crate::config::Config;
use crate::dotenv;
use ignore::WalkBuilder;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn dotenv_role(name: &str) -> Option<&'static str> {
    if !(name == ".env" || name.starts_with(".env.")) {
        return None;
    }
    let lower = name.to_ascii_lowercase();
    if lower == ".env.example"
        || lower.ends_with(".example")
        || lower.ends_with(".sample")
        || lower.ends_with(".template")
        || lower.ends_with(".dist")
    {
        Some("example")
    } else {
        Some("local")
    }
}

pub fn is_compose_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let yaml = lower.ends_with(".yml") || lower.ends_with(".yaml");
    if !yaml {
        return false;
    }
    matches!(
        lower.as_str(),
        "compose.yaml" | "compose.yml" | "docker-compose.yaml" | "docker-compose.yml"
    ) || lower.starts_with("compose.") && lower.contains("override")
        || lower.starts_with("docker-compose.") && lower.contains("override")
}

fn is_dockerfile(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == "dockerfile" || lower.starts_with("dockerfile.") || lower.ends_with(".dockerfile")
}

pub(super) fn read_text(path: &Path) -> Option<String> {
    std::fs::read_to_string(path).ok()
}

pub(super) fn is_excluded_path(rel: &str, exclude: &[String]) -> bool {
    exclude.iter().any(|prefix| {
        let p = prefix.trim_end_matches('/');
        rel == p || rel.starts_with(&format!("{p}/"))
    })
}

fn is_github_workflow(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    if !(lower.ends_with(".yml") || lower.ends_with(".yaml")) {
        return false;
    }
    let parts: Vec<&str> = lower.split('/').collect();
    let workflow = parts.len() >= 3
        && parts[parts.len() - 3] == ".github"
        && parts[parts.len() - 2] == "workflows";
    let action = parts.len() >= 4
        && parts[0] == ".github"
        && parts[1] == "actions"
        && matches!(parts.last(), Some(&"action.yml") | Some(&"action.yaml"));
    workflow || action
}

fn walk_config_files(
    root: &Path,
    start: &Path,
    exclude: &[String],
    max_depth: Option<usize>,
) -> Vec<(String, PathBuf)> {
    let mut builder = WalkBuilder::new(start);
    builder
        .hidden(false)
        .parents(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .follow_links(false);
    if let Some(depth) = max_depth {
        builder.max_depth(Some(depth));
    }
    let skip: Vec<String> = SKIP_DIRS
        .iter()
        .map(|s| s.to_string())
        .chain([".git", ".hg", ".svn"].into_iter().map(str::to_string))
        .collect();
    let exclude_filter = exclude.to_vec();
    let walk_root = root.to_path_buf();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
        }
        let Ok(rel) = entry.path().strip_prefix(&walk_root) else {
            return true;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if is_excluded_path(&rel, &exclude_filter) {
            return false;
        }
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            let name = entry.file_name().to_string_lossy();
            if skip.iter().any(|s| s == name.as_ref()) {
                return false;
            }
        }
        true
    });

    let mut files = Vec::new();
    for entry in builder.build().flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if is_excluded_path(&rel, exclude) {
            continue;
        }
        files.push((rel, entry.path().to_path_buf()));
    }
    files
}

fn safe_project_dir(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel = rel.trim();
    if rel.is_empty() {
        return Some(root.to_path_buf());
    }
    let path = Path::new(rel);
    if path.is_absolute() {
        return None;
    }
    if path.components().any(|c| {
        !matches!(
            c,
            std::path::Component::Normal(_) | std::path::Component::CurDir
        )
    }) {
        return None;
    }
    let cleaned: PathBuf = path
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(part) => Some(part),
            _ => None,
        })
        .collect();
    Some(root.join(cleaned))
}

/// Discovers dotenv, Compose, Dockerfile and CI files at the root and inside nested
/// workspace projects. Paths are relative to `root`; `exclude` prefixes are skipped.
pub fn discover_config_sources(root: &Path, config: &Config) -> ConfigSources {
    let mut out = ConfigSources::default();
    let exclude = &config.exclude;
    let mut by_rel: BTreeMap<String, PathBuf> = BTreeMap::new();
    if config.projects.is_empty() {
        for (rel, path) in walk_config_files(root, root, exclude, None) {
            by_rel.insert(rel, path);
        }
    } else {
        for (rel, path) in walk_config_files(root, root, exclude, Some(1)) {
            by_rel.insert(rel, path);
        }
        for project in &config.projects {
            let Some(start) = safe_project_dir(root, project) else {
                continue;
            };
            if !start.is_dir() {
                continue;
            }
            for (rel, path) in walk_config_files(root, &start, exclude, None) {
                by_rel.insert(rel, path);
            }
        }
    }
    let files: Vec<(String, PathBuf)> = by_rel.into_iter().collect();

    for (rel, path) in files {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(role) = dotenv_role(name) {
            if let Some(content) = read_text(&path) {
                let parsed = dotenv::parse(&content);
                let commented = if role == "example" {
                    dotenv::parse_alternatives(&content)
                } else {
                    Vec::new()
                };
                if role == "example" {
                    out.example_paths.push(rel.clone());
                    if out.example_path.is_none() {
                        out.example_path = Some(rel.clone());
                    }
                }
                if role == "local" {
                    out.local_paths.push(rel.clone());
                }
                out.dotenv.push(DotenvSource {
                    rel,
                    content,
                    role,
                    parsed,
                    commented,
                });
            }
        } else if is_compose_file(name) {
            if let Some(content) = read_text(&path) {
                out.compose.push(YamlSource { rel, content });
            }
        } else if is_dockerfile(name) {
            if let Some(content) = read_text(&path) {
                out.dockerfiles.push(YamlSource { rel, content });
            }
        } else if is_github_workflow(&rel) {
            if let Some(content) = read_text(&path) {
                out.github.push(YamlSource { rel, content });
            }
        } else if name == ".gitlab-ci.yml" || name == ".gitlab-ci.yaml" {
            if let Some(content) = read_text(&path) {
                out.gitlab.push(YamlSource { rel, content });
            }
        } else if (name.ends_with(".yml") || name.ends_with(".yaml")) && !is_github_workflow(&rel) {
            if let Some(content) = read_text(&path) {
                if content.contains("apiVersion") && content.contains("kind:") {
                    out.kubernetes.push(YamlSource { rel, content });
                }
            }
        }
    }

    for compose in &config.compose {
        let normalized = compose.trim().replace('\\', "/");
        if normalized.is_empty() || out.compose.iter().any(|src| src.rel == normalized) {
            continue;
        }
        let path = root.join(&normalized);
        if let Some(content) = read_text(&path) {
            out.compose.push(YamlSource {
                rel: normalized,
                content,
            });
        }
    }
    out.compose.sort_by(|a, b| a.rel.cmp(&b.rel));
    out.github.sort_by(|a, b| a.rel.cmp(&b.rel));
    out.gitlab.sort_by(|a, b| a.rel.cmp(&b.rel));
    out.dockerfiles.sort_by(|a, b| a.rel.cmp(&b.rel));
    out.kubernetes.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

/// Finds nested project config files (`envpilot.toml`, falling back to
/// `envpilot.json`). Returns `(project_dir_relative_to_root, config_path)`.
/// When the root config lists `projects`, only those directories are checked;
/// otherwise the workspace is walked recursively.
pub fn discover_project_configs(root: &Path, config: &Config) -> Vec<(String, PathBuf)> {
    let config_in_dir = |dir: &Path| -> Option<(String, PathBuf)> {
        if dir == root {
            return None;
        }
        let toml = dir.join(crate::config::CONFIG_FILE_TOML);
        let json = dir.join(crate::config::CONFIG_FILE_JSON);
        let file = if toml.is_file() {
            toml
        } else if json.is_file() {
            json
        } else {
            return None;
        };
        let rel = dir.strip_prefix(root).ok()?;
        let rel = rel.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            return None;
        }
        Some((rel, file))
    };
    let mut found: BTreeMap<String, PathBuf> = BTreeMap::new();
    if !config.projects.is_empty() {
        for project in &config.projects {
            if let Some(dir) = safe_project_dir(root, project) {
                if let Some((rel, file)) = config_in_dir(&dir) {
                    found.insert(rel, file);
                }
            }
        }
    } else {
        for (rel, path) in walk_config_files(root, root, &config.exclude, None) {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name != crate::config::CONFIG_FILE_TOML && name != crate::config::CONFIG_FILE_JSON {
                continue;
            }
            let Some((dir_rel, _)) = rel.rsplit_once('/') else {
                continue;
            };
            if let Some((rel, file)) = config_in_dir(&root.join(dir_rel)) {
                let has_toml = found
                    .get(&rel)
                    .and_then(|existing| existing.file_name())
                    .is_some_and(|n| n == crate::config::CONFIG_FILE_TOML);
                if name == crate::config::CONFIG_FILE_TOML || !has_toml {
                    found.insert(rel, file);
                }
            }
        }
    }
    found.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotenv_roles() {
        assert_eq!(dotenv_role(".env"), Some("local"));
        assert_eq!(dotenv_role(".env.local"), Some("local"));
        assert_eq!(dotenv_role(".env.production"), Some("local"));
        assert_eq!(dotenv_role(".env.example"), Some("example"));
        assert_eq!(dotenv_role(".env.sample"), Some("example"));
        assert_eq!(dotenv_role(".environment"), None);
        assert_eq!(dotenv_role("environment"), None);
    }

    #[test]
    fn discovers_nested_project_configs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("services/a")).unwrap();
        std::fs::create_dir_all(root.join("services/b")).unwrap();
        std::fs::write(
            root.join("services/a/envpilot.toml"),
            "required = [\"A\"]\n",
        )
        .unwrap();
        std::fs::write(root.join("services/b/envpilot.json"), "{}").unwrap();
        let cfg = Config::default();
        let found = discover_project_configs(root, &cfg);
        let dirs: Vec<&str> = found.iter().map(|(d, _)| d.as_str()).collect();
        assert_eq!(dirs, vec!["services/a", "services/b"]);

        let scoped: Config = toml::from_str("projects = [\"services/a\"]\n").unwrap();
        let found = discover_project_configs(root, &scoped);
        let dirs: Vec<&str> = found.iter().map(|(d, _)| d.as_str()).collect();
        assert_eq!(dirs, vec!["services/a"]);
    }

    #[test]
    fn compose_file_names() {
        assert!(is_compose_file("compose.yaml"));
        assert!(is_compose_file("docker-compose.yml"));
        assert!(is_compose_file("docker-compose.override.yml"));
        assert!(!is_compose_file("compose.txt"));
        assert!(!is_compose_file("my-compose.yml"));
    }
}
