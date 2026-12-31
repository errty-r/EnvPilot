//! Project discovery: dotenv/Compose/CI files, source files and the git view, plus an
//! on-disk cache for per-file environment reads keyed by mtime and size.

use crate::ci;
use crate::code::{CodeRead, CodeScan, CodeSection, may_read_env, scan_any};
use crate::compose;
use crate::config::Config;
use crate::dotenv::{self, DotenvFile};
use crate::model::ReadRef;
use crate::sources::SourceError;
use ignore::WalkBuilder;
use oxc_span::SourceType;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const CACHE_VERSION: u32 = 7;

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "dist",
    "build",
    "out",
    "coverage",
    "target",
    "vendor",
    ".next",
    ".nuxt",
    ".turbo",
    ".venv",
    "venv",
    "__pycache__",
];

const CODE_EXTENSIONS: &[&str] = &[
    "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "cs", "php", "rb",
    "java", "kt",
];

#[derive(Debug, Clone, Default)]
pub struct GitInfo {
    pub is_repo: bool,
    /// Files tracked by git or untracked-but-not-ignored (i.e. would be committed).
    pub committable: HashSet<String>,
    pub tracked: HashSet<String>,
    /// Nested repository prefixes relative to the analyzed root (non-empty only when
    /// the root itself is not a git repository but contains nested repositories).
    repos: Vec<String>,
}

fn git_ls(repo: &Path, args: &[&str]) -> Option<Vec<String>> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(
        out.stdout
            .split(|b| *b == 0)
            .filter(|part| !part.is_empty())
            .map(|part| String::from_utf8_lossy(part).to_string())
            .collect(),
    )
}

fn collect_nested_repos(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    dirs.sort();
    for path in dirs {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || SKIP_DIRS.contains(&name) {
            continue;
        }
        if path.join(".git").exists() {
            out.push(path);
            continue;
        }
        collect_nested_repos(&path, depth + 1, out);
    }
}

impl GitInfo {
    pub fn discover(root: &Path) -> GitInfo {
        let mut info = GitInfo::default();
        if let Some(files) = git_ls(root, &["ls-files", "-z"]) {
            info.is_repo = true;
            for file in files {
                info.tracked.insert(file.clone());
                info.committable.insert(file);
            }
            if let Some(untracked) =
                git_ls(root, &["ls-files", "-z", "--others", "--exclude-standard"])
            {
                info.committable.extend(untracked);
            }
            return info;
        }

        let mut repos = Vec::new();
        collect_nested_repos(root, 0, &mut repos);
        if repos.is_empty() {
            return info;
        }
        info.is_repo = true;
        for repo in repos {
            let rel = repo.strip_prefix(root).unwrap_or(&repo);
            let prefix = if rel.as_os_str().is_empty() {
                String::new()
            } else {
                format!("{}/", rel.to_string_lossy().replace('\\', "/"))
            };
            info.repos.push(prefix.clone());
            if let Some(files) = git_ls(&repo, &["ls-files", "-z"]) {
                for file in files {
                    let path = format!("{prefix}{file}");
                    info.tracked.insert(path.clone());
                    info.committable.insert(path);
                }
            }
            if let Some(untracked) =
                git_ls(&repo, &["ls-files", "-z", "--others", "--exclude-standard"])
            {
                for file in untracked {
                    info.committable.insert(format!("{prefix}{file}"));
                }
            }
        }
        info
    }

    fn ignored_fallback(root: &Path, rel: &str) -> bool {
        let mut builder = ignore::gitignore::GitignoreBuilder::new(root);
        let _ = builder.add(root.join(".gitignore"));
        match builder.build() {
            Ok(gi) => gi.matched_path_or_any_parents(rel, false).is_ignore(),
            Err(_) => false,
        }
    }

    /// Whether a relative path would be committed. Falls back to `.gitignore` matching
    /// when the project is not a git repository, and for workspace files outside
    /// nested repositories.
    pub fn is_committable(&self, root: &Path, rel: &str) -> bool {
        if self.is_repo {
            if self.repos.is_empty()
                || self.repos.iter().any(|prefix| {
                    prefix.is_empty()
                        || rel == prefix.trim_end_matches('/')
                        || rel.starts_with(prefix)
                })
            {
                return self.committable.contains(rel);
            }
        }
        !Self::ignored_fallback(root, rel)
    }
}

#[derive(Debug, Clone)]
pub struct DotenvSource {
    pub rel: String,
    pub content: String,
    pub role: &'static str,
    pub parsed: DotenvFile,
    pub commented: Vec<dotenv::DotenvAlternative>,
}

#[derive(Debug, Clone)]
pub struct YamlSource {
    pub rel: String,
    pub content: String,
}

#[derive(Debug, Clone, Default)]
pub struct ConfigSources {
    pub dotenv: Vec<DotenvSource>,
    /// Primary (first sorted) example env file, if any.
    pub example_path: Option<String>,
    /// All example env files discovered in the workspace.
    pub example_paths: Vec<String>,
    pub local_paths: Vec<String>,
    pub compose: Vec<YamlSource>,
    pub dockerfiles: Vec<YamlSource>,
    pub github: Vec<YamlSource>,
    pub gitlab: Vec<YamlSource>,
    pub kubernetes: Vec<YamlSource>,
}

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

fn read_text(path: &Path) -> Option<String> {
    std::fs::read_to_string(path).ok()
}

fn is_excluded_path(rel: &str, exclude: &[String]) -> bool {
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
    parts.len() >= 3 && parts[parts.len() - 3] == ".github" && parts[parts.len() - 2] == "workflows"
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

#[derive(Debug, Clone, Default)]
pub struct ComposeAll {
    pub decls: Vec<crate::sources::RawDecl>,
    pub interpolations: Vec<crate::sources::Interp>,
    pub errors: Vec<SourceError>,
}

pub fn scan_compose_sources(sources: &[YamlSource]) -> ComposeAll {
    let mut all = ComposeAll::default();
    for src in sources {
        let scan = compose::scan(&src.rel, &src.content);
        all.decls.extend(scan.decls);
        all.interpolations.extend(scan.interpolations);
        all.errors.extend(scan.errors);
    }
    all
}

#[derive(Debug, Clone, Default)]
pub struct CiAll {
    pub decls: Vec<crate::sources::RawDecl>,
    pub usages: BTreeSet<String>,
    pub errors: Vec<SourceError>,
    pub has_github: bool,
    pub has_gitlab: bool,
    /// At least one GitHub workflow runs the app/integration/E2E work.
    pub has_runtime_github: bool,
    /// At least one GitHub workflow step runs a test runner.
    pub has_test_runner_github: bool,
    /// Variables set inline in GitHub workflow shell commands.
    pub run_env: BTreeSet<String>,
    /// GitLab CI files pulled in through `include: local`.
    pub included_files: Vec<String>,
}

fn gitlab_local_includes(src: &YamlSource) -> Vec<String> {
    fn collect(node: &crate::yaml::YNode, out: &mut Vec<String>) {
        if let Some(path) = node.scalar() {
            out.push(path.to_string());
            return;
        }
        if let Some(items) = node.as_seq() {
            for item in items {
                collect(item, out);
            }
            return;
        }
        if let Some(local) = node.get("local").and_then(|value| value.scalar()) {
            out.push(local.to_string());
        }
    }
    let Ok(Some(root)) = crate::yaml::parse(&src.content) else {
        return Vec::new();
    };
    let Some(include) = root.get("include") else {
        return Vec::new();
    };
    let mut paths = Vec::new();
    collect(include, &mut paths);
    paths
        .into_iter()
        .filter(|path| {
            !path.starts_with("http://")
                && !path.starts_with("https://")
                && !path.starts_with("git@")
                && !path.contains("://")
                && !path.starts_with("template:")
                && !path.starts_with("project:")
                && !path.starts_with("component:")
        })
        .collect()
}

/// Scans CI sources. GitLab `include: local` files are followed recursively.
pub fn scan_ci_sources(root: &Path, sources: &ConfigSources) -> CiAll {
    let mut all = CiAll {
        has_github: !sources.github.is_empty(),
        has_gitlab: !sources.gitlab.is_empty(),
        ..Default::default()
    };
    for src in &sources.github {
        let scan = ci::scan_github(&src.rel, &src.content);
        all.has_runtime_github |= scan.runtime;
        all.has_test_runner_github |= scan.test_runner;
        all.run_env.extend(scan.run_env);
        all.decls.extend(scan.decls);
        all.usages.extend(scan.usages);
        all.errors.extend(scan.errors);
    }

    let mut queue: Vec<YamlSource> = sources.gitlab.clone();
    let mut visited: BTreeSet<String> = queue.iter().map(|src| src.rel.clone()).collect();
    let mut index = 0usize;
    while index < queue.len() {
        let src = queue[index].clone();
        index += 1;
        let scan = ci::scan_gitlab(&src.rel, &src.content);
        all.decls.extend(scan.decls);
        all.usages.extend(scan.usages);
        all.errors.extend(scan.errors);

        for include in gitlab_local_includes(&src) {
            let rel = include
                .trim()
                .trim_start_matches("./")
                .trim_start_matches('/');
            if rel.is_empty() || !visited.insert(rel.to_string()) {
                continue;
            }
            // Only plain relative paths inside the project root are followed.
            let rel_path = Path::new(rel);
            if rel_path
                .components()
                .any(|component| !matches!(component, std::path::Component::Normal(_)))
            {
                continue;
            }
            if let Some(content) = read_text(&root.join(rel_path)) {
                all.has_gitlab = true;
                all.included_files.push(rel.to_string());
                queue.push(YamlSource {
                    rel: rel.to_string(),
                    content,
                });
            }
        }
    }
    all
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheEntry {
    mtime_ns: u128,
    size: u64,
    reads: Vec<CodeRead>,
    dynamic: Vec<ReadRef>,
    #[serde(default)]
    hints: BTreeMap<String, String>,
    #[serde(default)]
    sections: Vec<CodeSection>,
    #[serde(default)]
    unknown_sections: Vec<ReadRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheFile {
    version: u32,
    #[serde(default)]
    constants_hash: String,
    entries: BTreeMap<String, CacheEntry>,
}

fn cache_path(root: &Path) -> PathBuf {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir);
    let key = blake3::hash(root.to_string_lossy().as_bytes())
        .to_hex()
        .to_string();
    base.join("envpilot")
        .join(&key[..16])
        .join("code-cache.json")
}

fn load_cache(root: &Path, constants_hash: &str) -> BTreeMap<String, CacheEntry> {
    let path = cache_path(root);
    let Ok(text) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    match serde_json::from_str::<CacheFile>(&text) {
        Ok(file) if file.version == CACHE_VERSION && file.constants_hash == constants_hash => {
            file.entries
        }
        _ => BTreeMap::new(),
    }
}

fn save_cache(root: &Path, entries: &BTreeMap<String, CacheEntry>, constants_hash: &str) {
    let path = cache_path(root);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let file = CacheFile {
        version: CACHE_VERSION,
        constants_hash: constants_hash.to_string(),
        entries: entries.clone(),
    };
    if let Ok(text) = serde_json::to_string(&file) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

fn is_code_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| CODE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn collect_code_files(root: &Path, exclude: &[String]) -> Vec<(String, PathBuf)> {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(true)
        .parents(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false);
    let skip: Vec<String> = SKIP_DIRS.iter().map(|s| s.to_string()).collect();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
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
        let path = entry.path();
        if !is_code_file(path) {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if exclude.iter().any(|prefix| {
            let p = prefix.trim_end_matches('/');
            rel == p || rel.starts_with(&format!("{p}/"))
        }) {
            continue;
        }
        files.push((rel, path.to_path_buf()));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

fn walk_metadata_files(root: &Path, exclude: &[String]) -> Vec<(String, PathBuf)> {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .parents(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .follow_links(false);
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
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

fn flatten_json(
    prefix: &str,
    value: &serde_json::Value,
    out: &mut BTreeMap<String, serde_json::Value>,
) {
    if let Some(map) = value.as_object() {
        for (key, child) in map {
            let next = if prefix.is_empty() {
                key.clone()
            } else {
                format!("{prefix}__{key}")
            };
            flatten_json(&next, child, out);
        }
    } else if !prefix.is_empty() {
        out.insert(prefix.to_string(), value.clone());
    }
}

/// Reads appsettings*.json files and flattens JSON paths (`Section:Property`)
/// into double-underscore environment variable names (`Section__Property`).
pub fn discover_appsettings(
    root: &Path,
    exclude: &[String],
) -> BTreeMap<String, serde_json::Value> {
    let mut out = BTreeMap::new();
    for (rel, path) in walk_metadata_files(root, exclude) {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = name.to_ascii_lowercase();
        if !(lower == "appsettings.json"
            || (lower.starts_with("appsettings.") && lower.ends_with(".json")))
        {
            continue;
        }
        let Some(content) = read_text(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&content) else {
            continue;
        };
        let _ = &rel;
        flatten_json("", &value, &mut out);
    }
    out
}

fn package_re_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(r#"(?i)<PackageReference[^>]*\b(?:Include|Update)\s*=\s*"([^"]+)""#)
            .unwrap()
    })
}

fn package_library_vars(package: &str) -> &'static [&'static str] {
    match package.to_ascii_lowercase().as_str() {
        "mediatr" => &["MEDIATR_LICENSE_KEY"],
        _ => &[],
    }
}

/// Maps known .NET PackageReference entries to environment variables read by
/// those libraries (e.g. MediatR -> MEDIATR_LICENSE_KEY).
pub fn discover_library_vars(root: &Path, exclude: &[String]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (rel, path) in walk_metadata_files(root, exclude) {
        if !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("csproj"))
        {
            continue;
        }
        let Some(content) = read_text(&path) else {
            continue;
        };
        for caps in package_re_re().captures_iter(&content) {
            let package = caps[1].split('/').next().unwrap_or("").trim();
            for var in package_library_vars(package) {
                out.push(((*var).to_string(), rel.clone()));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

fn mtime_ns(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

/// Scans JS/TS sources for environment reads, reusing cached results when file
/// metadata is unchanged. Results are sorted and deterministic.
fn collect_csharp_constants_from_files(files: &[(String, PathBuf)]) -> BTreeMap<String, String> {
    let mut constants = BTreeMap::new();
    for (rel, path) in files {
        if !std::path::Path::new(rel)
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cs"))
        {
            continue;
        }
        if let Some(content) = read_text(path) {
            constants.extend(crate::languages::collect_csharp_constants(&content));
        }
    }
    constants
}

pub fn scan_code(root: &Path, exclude: &[String]) -> CodeScan {
    let files = collect_code_files(root, exclude);
    let csharp_constants = collect_csharp_constants_from_files(&files);
    let constants_hash = {
        let mut text = String::new();
        for (key, value) in &csharp_constants {
            text.push_str(key);
            text.push('=');
            text.push_str(value);
            text.push('\n');
        }
        blake3::hash(text.as_bytes()).to_hex().to_string()
    };
    let cache = load_cache(root, &constants_hash);
    let cache_ref = &cache;

    let processed: Vec<Option<(String, CacheEntry)>> = files
        .par_iter()
        .map(|(rel, path)| {
            let meta = std::fs::metadata(path).ok()?;
            let mtime = mtime_ns(&meta);
            let size = meta.len();
            if let Some(entry) = cache_ref.get(rel) {
                if entry.mtime_ns == mtime && entry.size == size {
                    return Some((rel.clone(), entry.clone()));
                }
            }
            let content = read_text(path)?;
            let (reads, dynamic, hints, sections, unknown_sections) = if may_read_env(&content) {
                let source_type = SourceType::from_path(path).unwrap_or_else(|_| SourceType::tsx());
                let scan = scan_any(rel, &content, source_type, &csharp_constants);
                (
                    scan.reads,
                    scan.dynamic,
                    scan.hints,
                    scan.sections,
                    scan.unknown_sections,
                )
            } else {
                (
                    Vec::new(),
                    Vec::new(),
                    BTreeMap::new(),
                    Vec::new(),
                    Vec::new(),
                )
            };
            Some((
                rel.clone(),
                CacheEntry {
                    mtime_ns: mtime,
                    size,
                    reads,
                    dynamic,
                    hints,
                    sections,
                    unknown_sections,
                },
            ))
        })
        .collect();

    let mut new_cache: BTreeMap<String, CacheEntry> = BTreeMap::new();
    let mut all = CodeScan::default();
    for item in processed.into_iter().flatten() {
        let (rel, entry) = item;
        all.reads.extend(entry.reads.iter().cloned());
        all.dynamic.extend(entry.dynamic.iter().cloned());
        all.sections.extend(entry.sections.iter().cloned());
        all.unknown_sections
            .extend(entry.unknown_sections.iter().cloned());
        for (name, hint) in &entry.hints {
            all.hints
                .entry(name.clone())
                .or_insert_with(|| hint.clone());
        }
        new_cache.insert(rel, entry);
    }
    let changed = new_cache.len() != cache_ref.len()
        || new_cache
            .iter()
            .any(|(rel, entry)| match cache_ref.get(rel) {
                Some(old) => old.mtime_ns != entry.mtime_ns || old.size != entry.size,
                None => true,
            });
    if changed {
        save_cache(root, &new_cache, &constants_hash);
    }

    all.reads.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.name.cmp(&b.name))
    });
    all.dynamic.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
    });
    all.sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.prefix.cmp(&b.prefix))
    });
    all.unknown_sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.source.cmp(&b.source))
    });
    all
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
    fn compose_file_names() {
        assert!(is_compose_file("compose.yaml"));
        assert!(is_compose_file("docker-compose.yml"));
        assert!(is_compose_file("docker-compose.override.yml"));
        assert!(!is_compose_file("compose.txt"));
        assert!(!is_compose_file("my-compose.yml"));
    }
}
