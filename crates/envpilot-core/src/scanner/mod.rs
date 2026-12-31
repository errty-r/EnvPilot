//! Project discovery: dotenv/Compose/CI files, source files and the git view, plus an
//! on-disk cache for per-file environment reads keyed by mtime and size.

mod cache;
mod code_scan;
mod config_files;
mod git;
mod metadata;

pub use code_scan::scan_code;
pub use config_files::{discover_config_sources, discover_project_configs};
pub use git::GitInfo;
pub use metadata::{discover_appsettings, discover_appsettings_entries, discover_library_vars};

use crate::ci;
use crate::compose;
use crate::dotenv;
use crate::dotenv::DotenvFile;
use crate::sources::SourceError;
use config_files::read_text;
use std::collections::BTreeSet;
use std::path::Path;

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

#[derive(Debug, Clone, Default)]
pub struct ComposeAll {
    pub decls: Vec<crate::sources::RawDecl>,
    pub interpolations: Vec<crate::sources::Interp>,
    pub errors: Vec<SourceError>,
    pub env_files: Vec<crate::compose::ComposeEnvFile>,
}

pub fn scan_compose_sources(sources: &[YamlSource]) -> ComposeAll {
    let mut all = ComposeAll::default();
    for src in sources {
        let scan = compose::scan(&src.rel, &src.content);
        all.decls.extend(scan.decls);
        all.interpolations.extend(scan.interpolations);
        all.errors.extend(scan.errors);
        all.env_files.extend(scan.env_files);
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
