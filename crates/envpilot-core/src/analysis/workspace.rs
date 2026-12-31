//! Workspace config composition: load the root config and nested project configs,
//! assign discovered sources to scopes and build per-scope analysis inputs.

use crate::code::{CodeRead, CodeScan};
use crate::config::{Config, join_relative_path};
use crate::model::{Finding, Severity};
use crate::scanner::{self, CiAll, ComposeAll, ConfigSources, YamlSource};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone)]
pub(super) struct Scope {
    /// Workspace-relative project directory (`""` for the workspace root scope).
    pub prefix: String,
    /// Effective config: root base overlaid with this service's config.
    pub config: Config,
    /// Workspace-relative config file that supplied this scope's rules.
    pub config_source: Option<String>,
    /// Compose paths declared in this scope's own config, resolved relative to it.
    pub compose_paths: Vec<String>,
}

pub(super) struct Workspace {
    pub root_config: Config,
    pub scopes: Vec<Scope>,
    pub config_findings: Vec<Finding>,
}

pub(super) struct ScopeInputs {
    pub sources: ConfigSources,
    pub compose: ComposeAll,
    pub ci: CiAll,
    pub code: CodeScan,
    pub appsettings: BTreeMap<String, serde_json::Value>,
}

fn config_source(root: &Path, prefix: &str) -> Option<String> {
    let candidate = if root.join(crate::config::CONFIG_FILE_TOML).is_file() {
        crate::config::CONFIG_FILE_TOML
    } else if root.join(crate::config::CONFIG_FILE_JSON).is_file() {
        crate::config::CONFIG_FILE_JSON
    } else {
        return None;
    };
    Some(if prefix.is_empty() {
        candidate.to_string()
    } else {
        format!("{prefix}/{candidate}")
    })
}

fn config_error(project: Option<&str>, file: &str, message: String) -> Finding {
    Finding {
        rule: "config-error".into(),
        severity: Severity::Error,
        message,
        hint: Some(format!("Fix {file} or remove it to use defaults")),
        variable: None,
        file: Some(file.to_string()),
        line: None,
        column: None,
        source: Some("config".into()),
        fix_id: None,
        project: project.map(str::to_string),
        config_source: Some(file.to_string()),
        confidence: Some("confirmed".to_string()),
    }
}

/// Loads the root config and every nested project config. Service configs are
/// merged over the root config and scoped to their directory.
pub(super) fn load_workspace(root: &Path, config_path: Option<&Path>) -> Workspace {
    let mut config_findings = Vec::new();
    let mut explicit_source = None;
    let root_config = if let Some(path) = config_path {
        let relative = path
            .strip_prefix(root)
            .map(|rel| rel.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"));
        explicit_source = Some(relative.clone());
        match Config::load_file(path) {
            Ok(config) => config,
            Err(message) => {
                config_findings.push(config_error(None, &relative, message));
                Config::default()
            }
        }
    } else {
        match Config::load(root) {
            Ok(loaded) => loaded.config,
            Err(err) => {
                config_findings.push(config_error(None, err.file, err.message));
                Config::default()
            }
        }
    };
    let root_source = explicit_source.or_else(|| config_source(root, ""));
    let root_compose: Vec<String> = root_config
        .compose
        .iter()
        .chain(root_config.optional_compose.iter())
        .map(|value| join_relative_path("", value.trim()))
        .filter(|value| !value.is_empty())
        .collect();
    let mut scopes = vec![Scope {
        prefix: String::new(),
        config: root_config.clone(),
        config_source: root_source,
        compose_paths: root_compose,
    }];

    for (prefix, _config_path) in scanner::discover_project_configs(root, &root_config) {
        let dir = root.join(&prefix);
        match Config::load(&dir) {
            Ok(loaded) => {
                let service = loaded.config;
                let effective = Config::merge_service(&root_config, &service, &prefix);
                let compose_paths = service
                    .compose
                    .iter()
                    .chain(service.optional_compose.iter())
                    .map(|value| join_relative_path(&prefix, value.trim()))
                    .filter(|value| !value.is_empty())
                    .collect();
                let source = config_source(&dir, &prefix);
                scopes.push(Scope {
                    prefix: prefix.clone(),
                    config: effective,
                    config_source: source,
                    compose_paths,
                });
            }
            Err(err) => {
                let file = format!("{prefix}/{}", err.file);
                config_findings.push(config_error(Some(&prefix), &file, err.message));
                scopes.push(Scope {
                    config: Config::merge_service(&root_config, &Config::default(), &prefix),
                    config_source: Some(file),
                    compose_paths: Vec::new(),
                    prefix,
                });
            }
        }
    }

    Workspace {
        root_config,
        scopes,
        config_findings,
    }
}

/// Returns the index of the most specific scope owning `rel`.
pub(super) fn scope_index(scopes: &[Scope], rel: &str) -> usize {
    let rel = rel.replace('\\', "/");
    let mut best = 0usize;
    let mut best_len = 0usize;
    for (index, scope) in scopes.iter().enumerate().skip(1) {
        if rel == scope.prefix || rel.starts_with(&format!("{}/", scope.prefix)) {
            if scope.prefix.len() > best_len {
                best = index;
                best_len = scope.prefix.len();
            }
        }
    }
    best
}

fn compose_claims(scopes: &[Scope]) -> BTreeMap<String, usize> {
    let mut claims = BTreeMap::new();
    for (index, scope) in scopes.iter().enumerate() {
        for rel in &scope.compose_paths {
            claims.insert(rel.clone(), index);
        }
    }
    claims
}

fn filter_sources(
    discovered: &ConfigSources,
    scopes: &[Scope],
    index: usize,
    claims: &BTreeMap<String, usize>,
) -> ConfigSources {
    let scope = &scopes[index];
    let owns = |rel: &str| scope_index(scopes, rel) == index && !scope.config.is_excluded(rel);
    let owns_compose = |rel: &str| {
        let owner = claims.get(rel).copied().unwrap_or(index);
        owner == index && scope_index(scopes, rel) == index && !scope.config.is_excluded(rel)
    };
    let mut out = ConfigSources::default();
    for src in &discovered.dotenv {
        if !owns(&src.rel) {
            continue;
        }
        if src.role == "example" {
            out.example_paths.push(src.rel.clone());
            if out.example_path.is_none() {
                out.example_path = Some(src.rel.clone());
            }
        } else {
            out.local_paths.push(src.rel.clone());
        }
        out.dotenv.push(src.clone());
    }
    for src in &discovered.compose {
        if owns_compose(&src.rel) {
            out.compose.push(src.clone());
        }
    }
    for src in &discovered.dockerfiles {
        if owns(&src.rel) {
            out.dockerfiles.push(src.clone());
        }
    }
    for src in &discovered.github {
        if owns(&src.rel) {
            out.github.push(src.clone());
        }
    }
    for src in &discovered.gitlab {
        if owns(&src.rel) {
            out.gitlab.push(src.clone());
        }
    }
    for src in &discovered.kubernetes {
        if owns(&src.rel) {
            out.kubernetes.push(src.clone());
        }
    }
    out
}

/// Builds all analysis inputs for one scope from the workspace-wide scans.
pub(super) fn build_scope_inputs(
    root: &Path,
    ws: &Workspace,
    index: usize,
    discovered: &ConfigSources,
    code_all: &CodeScan,
    appsettings_entries: &[(String, BTreeMap<String, serde_json::Value>)],
    library_vars: &[(String, String)],
) -> ScopeInputs {
    let scopes = &ws.scopes;
    let scope = &scopes[index];
    let claims = compose_claims(scopes);
    let mut sources = filter_sources(discovered, scopes, index, &claims);
    let present: std::collections::BTreeSet<String> =
        sources.compose.iter().map(|src| src.rel.clone()).collect();
    for rel in &scope.compose_paths {
        if present.contains(rel) || scope.config.is_excluded(rel) {
            continue;
        }
        if let Ok(content) = std::fs::read_to_string(root.join(rel)) {
            sources.compose.push(YamlSource {
                rel: rel.clone(),
                content,
            });
        }
    }
    sources.compose.sort_by(|a, b| a.rel.cmp(&b.rel));
    let mut compose = scanner::scan_compose_sources(&sources.compose);
    for env_file in &compose.env_files {
        let rel = join_relative_path(&env_file.compose_dir, env_file.path.trim());
        let Some(content) = std::fs::read_to_string(root.join(&rel)).ok() else {
            continue;
        };
        for entry in crate::dotenv::parse(&content).entries {
            compose.decls.push(crate::sources::RawDecl {
                var: entry.key,
                file: rel.clone(),
                line: entry.line,
                column: entry.column,
                origin: crate::sources::Origin::Compose,
                value: Some(entry.value),
                reference: false,
                service: Some(env_file.service.clone()),
            });
        }
    }
    // Compose automatically reads `.env` next to the compose file for interpolation.
    for source in &sources.compose {
        let dir = source
            .rel
            .rsplit_once('/')
            .map(|(dir, _)| dir.to_string())
            .unwrap_or_default();
        let rel = if dir.is_empty() {
            ".env".to_string()
        } else {
            format!("{dir}/.env")
        };
        if sources.dotenv.iter().any(|dotenv| dotenv.rel == rel)
            || sources.dotenv.iter().any(|dotenv| dotenv.rel == source.rel)
        {
            continue;
        }
        let Some(content) = std::fs::read_to_string(root.join(&rel)).ok() else {
            continue;
        };
        let parsed = crate::dotenv::parse(&content);
        sources.local_paths.push(rel.clone());
        sources.dotenv.push(crate::scanner::DotenvSource {
            rel,
            content,
            role: "local",
            parsed,
            commented: Vec::new(),
        });
    }
    let ci = scanner::scan_ci_sources(root, &sources);

    let owns = |rel: &str| scope_index(scopes, rel) == index && !scope.config.is_excluded(rel);
    let mut code = CodeScan::default();
    code.hints = code_all.hints.clone();
    for read in &code_all.reads {
        if owns(&read.file) {
            code.reads.push(read.clone());
        }
    }
    for item in &code_all.dynamic {
        if owns(&item.file) {
            code.dynamic.push(item.clone());
        }
    }
    for section in &code_all.sections {
        if owns(&section.file) {
            code.sections.push(section.clone());
        }
    }
    for item in &code_all.unknown_sections {
        if owns(&item.file) {
            code.unknown_sections.push(item.clone());
        }
    }
    for (name, file) in library_vars {
        if owns(file) {
            code.reads.push(CodeRead {
                name: name.clone(),
                file: file.clone(),
                line: 1,
                column: 1,
                source: "library:PackageReference".to_string(),
                optional: true,
            });
        }
    }
    for name in &scope.config.extra_variables {
        if !name.is_empty() {
            code.reads.push(CodeRead {
                name: name.clone(),
                file: scope
                    .config_source
                    .clone()
                    .unwrap_or_else(|| "envpilot.toml".to_string()),
                line: 1,
                column: 1,
                source: "config:extra-variable".to_string(),
                optional: true,
            });
        }
    }

    let mut appsettings = BTreeMap::new();
    for (rel, flattened) in appsettings_entries {
        if owns(rel) {
            appsettings.extend(flattened.clone());
        }
    }

    ScopeInputs {
        sources,
        compose,
        ci,
        code,
        appsettings,
    }
}
