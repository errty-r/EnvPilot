pub mod ci;
pub mod code;
pub mod compose;
pub mod config;
pub mod dockerfile;
pub mod doctor;
pub mod dotenv;
pub mod envfiles;
pub mod fix;
pub mod generate;
pub mod k8s;
pub mod languages;
pub mod model;
pub mod rules;
pub mod scanner;
pub mod sources;
pub mod suppress;
pub mod values;
pub mod yaml;

use crate::config::Config;
use crate::model::{
    AnalysisResult, Finding, Occurrence, Presence, ReadRef, Severity, SourceFile, Summary,
    ValueType, VariableReport,
};
use crate::scanner::{CiAll, ComposeAll, ConfigSources, GitInfo};
use crate::sources::{Interp, Origin};
use crate::values::{
    infer_type, is_placeholder, is_secret_name, is_secret_reference, is_weak_value,
    looks_like_secret, mask_secret, validate, value_is_sensitive,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

struct Acc {
    report: VariableReport,
    items: Vec<(Occurrence, Option<String>)>,
}

impl Acc {
    fn new(name: &str) -> Self {
        Acc {
            report: VariableReport {
                name: name.to_string(),
                value_type: None,
                type_source: None,
                occurrences: Vec::new(),
                reads: Vec::new(),
                presence: Presence::default(),
            },
            items: Vec::new(),
        }
    }
}

fn new_acc<'a>(vars: &'a mut BTreeMap<String, Acc>, name: &str) -> &'a mut Acc {
    vars.entry(name.to_string())
        .or_insert_with(|| Acc::new(name))
}

fn source_rank(source: &str) -> u8 {
    match source {
        "example" => 0,
        "env" => 1,
        "compose" => 2,
        "dockerfile" => 2,
        "github" => 3,
        "gitlab" => 4,
        _ => 5,
    }
}

fn classify_value(value: &str) -> &'static str {
    if value.trim().is_empty() {
        "empty"
    } else if is_secret_reference(value) {
        "reference"
    } else if is_placeholder(value) {
        "placeholder"
    } else {
        "value"
    }
}

fn is_builtin_read(source: &str, name: &str) -> bool {
    const GENERIC: &[&str] = &[
        "CI",
        "TZ",
        "LANG",
        "LC_ALL",
        "PATH",
        "HOME",
        "PWD",
        "USER",
        "SHELL",
        "TERM",
        "TMPDIR",
        "HOSTNAME",
        "NODE_OPTIONS",
    ];
    if GENERIC.contains(&name) {
        return true;
    }
    if ["GITHUB_", "GITLAB_", "CI_", "ACTIONS_", "RUNNER_", "npm_"]
        .iter()
        .any(|p| name.starts_with(p))
    {
        return true;
    }
    if source == "import.meta.env" && matches!(name, "MODE" | "DEV" | "PROD" | "SSR" | "BASE_URL") {
        return true;
    }
    false
}

fn is_test_file(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let parts: Vec<&str> = lower.split(['/', '\\']).collect();
    if parts.iter().any(|part| {
        matches!(
            *part,
            "test"
                | "tests"
                | "__tests__"
                | "spec"
                | "specs"
                | "e2e"
                | "cypress"
                | "playwright"
                | "fixtures"
                | "mocks"
                | "__mocks__"
        )
    }) {
        return true;
    }
    let file = parts.last().copied().unwrap_or("");
    file.contains(".test.")
        || file.contains(".spec.")
        || file.contains("_test.")
        || file.contains(".tests.")
        || file.starts_with("test_")
        || file == "conftest.py"
        || file.contains("jest.config")
        || file.contains("vitest.config")
        || file.contains("setuptests")
        || file.contains("test-utils")
}

fn is_runner_managed_variable(name: &str) -> bool {
    const PREFIXES: &[&str] = &["GITHUB_", "RUNNER_", "ACTIONS_", "GITLAB_", "CI_", "npm_"];
    name == "CI" || PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

fn is_test_runner_variable(name: &str) -> bool {
    matches!(
        name,
        "NODE_ENV"
            | "BABEL_ENV"
            | "JEST_WORKER_ID"
            | "VITEST"
            | "VITEST_POOL_ID"
            | "PYTEST_CURRENT_TEST"
            | "PYTEST_VERSION"
            | "RUST_BACKTRACE"
    )
}

fn is_framework_variable(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("aspnetcore_")
        || lower.starts_with("dotnet_")
        || lower.starts_with("logging__")
        || lower == "allowedhosts"
}

fn alias_value(map: &BTreeMap<String, String>, name: &str) -> Option<String> {
    map.get(name).cloned().or_else(|| {
        map.iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.clone())
    })
}

fn appsettings_value<'a>(
    settings: &'a BTreeMap<String, serde_json::Value>,
    name: &str,
) -> Option<&'a serde_json::Value> {
    settings.get(name).or_else(|| {
        settings
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value)
    })
}

fn is_truthy(value: &str) -> bool {
    let v = value.trim().to_ascii_lowercase();
    matches!(v.as_str(), "1" | "true" | "yes" | "on")
}

struct Ctx {
    root: std::path::PathBuf,
    config: Config,
    sources: ConfigSources,
    compose: ComposeAll,
    ci: CiAll,
    code: crate::code::CodeScan,
    git: GitInfo,
    vars: BTreeMap<String, Acc>,
    interp: Vec<Interp>,
    findings: Vec<Finding>,
    /// Variables referenced through Compose `${VAR}` / `$VAR` interpolation.
    interp_vars: BTreeSet<String>,
    /// Interpolations without a default, which therefore must be declared.
    interp_required: BTreeSet<String>,
    /// Compose pass-through environment entries (no literal value) require a local value.
    compose_required_vars: BTreeSet<String>,
    /// Variables with at least one non-optional code read.
    required_read_vars: BTreeSet<String>,
    /// Variables with at least one non-optional read outside test files.
    required_ci_vars: BTreeSet<String>,
    /// Build step: was the configuration readable at all?
    local_paths: Vec<String>,
}

impl Ctx {
    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        rule: &str,
        default_severity: Severity,
        variable: Option<&str>,
        file: Option<&str>,
        line: Option<u32>,
        column: Option<u32>,
        source: Option<&str>,
        message: String,
        hint: Option<&str>,
    ) {
        if self.config.is_ignored(rule, variable) {
            return;
        }
        let severity = self.config.severity_for(rule, default_severity);
        self.findings.push(Finding {
            rule: rule.to_string(),
            severity,
            message,
            hint: hint.map(|h| h.to_string()),
            variable: variable.map(|v| v.to_string()),
            file: file.map(|f| f.to_string()),
            line,
            column,
            source: source.map(|s| s.to_string()),
            fix_id: None,
        });
    }

    fn first_example_occ(&self, name: &str) -> Option<(String, u32, u32)> {
        self.vars.get(name).and_then(|acc| {
            acc.items
                .iter()
                .find(|(occ, _)| occ.source == "example")
                .map(|(occ, _)| (occ.file.clone(), occ.line, occ.column))
        })
    }

    fn first_read(&self, name: &str) -> Option<(String, u32, u32)> {
        self.vars.get(name).and_then(|acc| {
            acc.report
                .reads
                .first()
                .map(|r| (r.file.clone(), r.line, r.column))
        })
    }

    fn run_rules(&mut self) {
        // --- Syntax errors from every parsed source -------------------------------
        let dotenv_files: Vec<(String, Vec<dotenv::DotenvError>)> = self
            .sources
            .dotenv
            .iter()
            .map(|s| (s.rel.clone(), s.parsed.errors.clone()))
            .collect();
        for (file, errors) in dotenv_files {
            for err in errors {
                self.push(
                    "invalid-syntax",
                    Severity::Error,
                    None,
                    Some(&file),
                    Some(err.line),
                    Some(err.column),
                    Some("dotenv"),
                    err.message,
                    Some("Fix the line so the env file can be parsed"),
                );
            }
        }
        let compose_errors = self.compose.errors.clone();
        for err in compose_errors {
            self.push(
                "invalid-syntax",
                Severity::Error,
                None,
                Some(&err.file),
                Some(err.line),
                Some(err.column),
                Some("compose"),
                err.message,
                Some("Fix the YAML syntax in the Compose file"),
            );
        }
        let ci_errors = self.ci.errors.clone();
        for err in ci_errors {
            let source = if err.file.contains(".gitlab-ci") {
                "gitlab"
            } else {
                "github"
            };
            self.push(
                "invalid-syntax",
                Severity::Error,
                None,
                Some(&err.file),
                Some(err.line),
                Some(err.column),
                Some(source),
                err.message,
                Some("Fix the YAML syntax in the CI configuration"),
            );
        }

        // --- Duplicate keys inside one dotenv file --------------------------------
        let dup_infos: Vec<(String, String, u32, u32, u32)> = self
            .sources
            .dotenv
            .iter()
            .flat_map(|src| {
                let mut first: HashMap<&str, u32> = HashMap::new();
                let mut dups = Vec::new();
                for entry in &src.parsed.entries {
                    match first.get(entry.key.as_str()) {
                        Some(first_line) => dups.push((
                            src.rel.clone(),
                            entry.key.clone(),
                            entry.line,
                            entry.column,
                            *first_line,
                        )),
                        None => {
                            first.insert(entry.key.as_str(), entry.line);
                        }
                    }
                }
                dups
            })
            .collect();
        for (file, key, line, column, first_line) in dup_infos {
            self.push(
                "duplicate-key",
                Severity::Warning,
                Some(&key),
                Some(&file),
                Some(line),
                Some(column),
                Some("dotenv"),
                format!("`{key}` is defined more than once in {file} (first at line {first_line})"),
                Some("Remove the duplicate so the effective value is unambiguous"),
            );
        }

        // --- Dynamic access note --------------------------------------------------
        let dynamic_refs = self.code.dynamic.clone();
        for d in &dynamic_refs {
            self.push(
                "dynamic-access",
                Severity::Info,
                None,
                Some(&d.file),
                Some(d.line),
                Some(d.column),
                Some("dynamic"),
                "Dynamic environment access cannot be analysed statically".to_string(),
                Some("Unused-key checks are relaxed for this project while dynamic access exists"),
            );
        }

        // --- Secrets exposed through public/client prefixes ----------------------
        const PUBLIC_PREFIXES: &[&str] = &[
            "VITE_",
            "NEXT_PUBLIC_",
            "REACT_APP_",
            "EXPO_PUBLIC_",
            "NUXT_PUBLIC_",
            "VUE_APP_",
            "PUBLIC_",
        ];
        let mut public_secrets: Vec<(String, String, String, u32, u32, String)> = Vec::new();
        for (name, acc) in &self.vars {
            let Some(prefix) = PUBLIC_PREFIXES.iter().find(|p| name.starts_with(**p)) else {
                continue;
            };
            let secret_name = is_secret_name(name);
            let secret_occ = acc
                .items
                .iter()
                .find(|(_, raw)| raw.as_deref().is_some_and(looks_like_secret));
            if !secret_name && secret_occ.is_none() {
                continue;
            }
            let location = secret_occ
                .map(|(occ, _)| (occ.file.clone(), occ.line, occ.column, occ.source.clone()))
                .or_else(|| {
                    acc.items.first().map(|(occ, _)| {
                        (occ.file.clone(), occ.line, occ.column, occ.source.clone())
                    })
                })
                .or_else(|| {
                    acc.report
                        .reads
                        .first()
                        .map(|r| (r.file.clone(), r.line, r.column, "code".to_string()))
                })
                .unwrap_or_else(|| ("envpilot.toml".to_string(), 1, 1, "config".to_string()));
            public_secrets.push((
                name.clone(),
                prefix.to_string(),
                location.0,
                location.1,
                location.2,
                location.3,
            ));
        }
        for (name, prefix, file, line, column, source) in public_secrets {
            self.push(
                "public-secret",
                Severity::Error,
                Some(&name),
                Some(&file),
                Some(line),
                Some(column),
                Some(&source),
                format!(
                    "`{name}` is exposed to clients because of the `{prefix}` prefix and looks like a secret"
                ),
                Some(
                    "Remove the secret from the public variable, move it to a server-only name, and rotate it",
                ),
            );
        }

        // --- Compose interpolation without default and without a local value -----
        let interps = self.interp.clone();
        for i in &interps {
            let has_local = self
                .vars
                .get(&i.var)
                .map(|a| a.report.presence.local)
                .unwrap_or(false);
            if !i.has_default && !has_local {
                self.push(
                    "compose-unset",
                    Severity::Warning,
                    Some(&i.var),
                    Some(&i.file),
                    Some(i.line),
                    Some(i.column),
                    Some("compose"),
                    format!(
                        "Compose references `${{{}}}` without a default and it is not set in local env files",
                        i.var
                    ),
                    Some("Add the variable to a local env file or give the Compose reference a default"),
                );
            }
            if is_secret_name(&i.var)
                && i.default
                    .as_deref()
                    .is_some_and(|d| !d.is_empty() && is_weak_value(d))
            {
                self.push(
                    "weak-default",
                    Severity::Warning,
                    Some(&i.var),
                    Some(&i.file),
                    Some(i.line),
                    Some(i.column),
                    Some("compose"),
                    format!("Weak default value for `${{{}}}` in Compose", i.var),
                    Some("Do not ship a guessable default for a secret"),
                );
            }
        }

        // --- Missing from .env.example (read in code or referenced by Compose) ----
        let mut used_outside_example: BTreeSet<String> = BTreeSet::new();
        for (name, acc) in &self.vars {
            // Optional reads (with a fallback value) do not require a declaration.
            if acc.report.presence.code && self.required_read_vars.contains(name) {
                used_outside_example.insert(name.clone());
            }
        }
        for name in &self.interp_required {
            used_outside_example.insert(name.clone());
        }
        for name in &used_outside_example {
            let has_example = self
                .vars
                .get(name)
                .map(|a| a.report.presence.example)
                .unwrap_or(false);
            if has_example {
                continue;
            }
            let location = self.first_read(name).or_else(|| {
                self.interp
                    .iter()
                    .find(|i| &i.var == name)
                    .map(|i| (i.file.clone(), i.line, i.column))
            });
            let (file, line, col, source) = match location {
                Some((f, l, c)) => (Some(f), Some(l), Some(c), Some("code")),
                None => (None, None, None, Some("compose")),
            };
            self.push(
                "missing-example",
                Severity::Warning,
                Some(name),
                file.as_deref(),
                line,
                col,
                source,
                format!("`{name}` is used but not declared in .env.example"),
                Some("Add the variable to .env.example so new environments know it is needed"),
            );
        }

        // --- Missing from CI (only when GitHub workflows exist) ------------------
        if self.ci.has_github {
            let mut provided: BTreeSet<String> = self.ci.usages.clone();
            provided.extend(self.ci.run_env.iter().cloned());
            for d in &self.ci.decls {
                provided.insert(d.var.clone());
            }
            let ci_required = self.config.ci_required.clone();
            let read_names: Vec<String> = if !ci_required.is_empty() {
                ci_required
            } else if self.ci.has_runtime_github {
                self.vars
                    .iter()
                    .filter(|(name, a)| {
                        a.report.presence.code && self.required_ci_vars.contains(*name)
                    })
                    .map(|(n, _)| n.clone())
                    .collect()
            } else {
                Vec::new()
            };
            for name in read_names {
                if provided.contains(&name)
                    || is_runner_managed_variable(&name)
                    || (self.ci.has_test_runner_github && is_test_runner_variable(&name))
                {
                    continue;
                }
                let (file, line, col) = self
                    .first_example_occ(&name)
                    .or_else(|| self.first_read(&name))
                    .map(|(f, l, c)| (Some(f), Some(l), Some(c)))
                    .unwrap_or((None, None, None));
                self.push(
                    "missing-ci",
                    Severity::Warning,
                    Some(&name),
                    file.as_deref(),
                    line,
                    col,
                    Some("github"),
                    format!("`{name}` is read in code but not provided by CI"),
                    Some("Define it in workflow `env`, reference `${{ secrets.NAME }}` / `${{ vars.NAME }}`, or list it in ci_required when CI runs integration tests"),
                );
            }
        }

        // --- Missing from local env files ----------------------------------------
        if !self.local_paths.is_empty() {
            let example_vars: Vec<String> = self
                .vars
                .iter()
                .filter(|(name, a)| {
                    let used = self.required_read_vars.contains(*name)
                        || self.compose_required_vars.contains(*name)
                        || self.interp_required.contains(*name)
                        || self.ci.usages.contains(*name)
                        || self.config.required.contains(*name)
                        || self.config.types.contains_key(*name);
                    a.report.presence.example
                        && !a.report.presence.local
                        && used
                        && !is_framework_variable(name)
                        && !self
                            .config
                            .local_optional
                            .iter()
                            .any(|optional| optional.as_str() == name.as_str())
                })
                .map(|(n, _)| n.clone())
                .collect();
            for name in example_vars {
                if let Some((file, line, col)) = self.first_example_occ(&name) {
                    self.push(
                        "missing-local",
                        Severity::Warning,
                        Some(&name),
                        Some(&file),
                        Some(line),
                        Some(col),
                        Some("example"),
                        format!(
                            "`{name}` is declared in .env.example but not set in local env files"
                        ),
                        Some("Copy it into .env.local and fill in a value"),
                    );
                }
            }
        }

        // --- Variables required by config but absent/empty locally ---------------
        let required = self.config.required.clone();
        for name in &required {
            let has_local = self
                .vars
                .get(name)
                .map(|a| a.report.presence.local)
                .unwrap_or(false);
            if !has_local {
                self.push(
                    "missing-required",
                    Severity::Error,
                    Some(name),
                    None,
                    None,
                    None,
                    Some("config"),
                    format!(
                        "`{name}` is required by envpilot.json but not set in any local env file"
                    ),
                    Some("Add it to .env.local"),
                );
            }
        }

        // --- Unused keys in .env.example -----------------------------------------
        let has_dynamic = !self.code.dynamic.is_empty() || !self.code.unknown_sections.is_empty();
        let example_vars: Vec<String> = self
            .vars
            .iter()
            .filter(|(_, a)| a.report.presence.example)
            .map(|(n, _)| n.clone())
            .collect();
        for name in example_vars {
            if has_dynamic {
                break;
            }
            let acc = &self.vars[&name];
            let used = acc.report.presence.code
                || acc.report.presence.compose
                || acc.report.presence.dockerfile
                || acc.report.presence.kubernetes
                || self.interp_vars.contains(&name)
                || self.ci.usages.contains(&name)
                || self.ci.run_env.contains(&name)
                || self.config.required.contains(&name)
                || self.config.types.contains_key(&name)
                || is_framework_variable(&name);
            if used {
                continue;
            }
            if let Some((file, line, col)) = self.first_example_occ(&name) {
                self.push(
                    "unused-example",
                    Severity::Warning,
                    Some(&name),
                    Some(&file),
                    Some(line),
                    Some(col),
                    Some("example"),
                    format!("`{name}` is declared in .env.example but never read in code or referenced by CI/Compose"),
                    Some("Remove it from .env.example or ignore this rule for the variable"),
                );
            }
        }

        // --- Per-occurrence rules -------------------------------------------------
        let names: Vec<String> = self.vars.keys().cloned().collect();
        for name in names {
            let (value_type, items_snapshot) = {
                let acc = &self.vars[&name];
                (acc.report.value_type.clone(), acc.items.clone())
            };
            let required = self.config.required.contains(&name);
            for (occ, raw) in &items_snapshot {
                let Some(raw_value) = raw else { continue };
                let trimmed = raw_value.trim();
                let is_placeholder_value = is_placeholder(raw_value);
                let is_reference = is_secret_reference(raw_value);

                // invalid-format
                if !trimmed.is_empty()
                    && !is_placeholder_value
                    && !is_reference
                    && !raw_value.contains('$')
                    && !raw_value.contains("{{")
                {
                    if let Some(vt) = &value_type {
                        if !matches!(vt, ValueType::String) {
                            if let Err(reason) = validate(vt, raw_value) {
                                self.push(
                                    "invalid-format",
                                    Severity::Error,
                                    Some(&name),
                                    Some(&occ.file),
                                    Some(occ.line),
                                    Some(occ.column),
                                    Some(&occ.source),
                                    format!(
                                        "`{name}` is not a valid {}: {reason}",
                                        vt.label()
                                    ),
                                    Some("Fix the value or override the inferred type in envpilot.json"),
                                );
                            }
                        }
                    }
                }

                // required-empty
                if occ.source == "env" && trimmed.is_empty() {
                    let typed_non_string = value_type
                        .as_ref()
                        .is_some_and(|vt| !matches!(vt, ValueType::String));
                    if required || typed_non_string {
                        self.push(
                            "required-empty",
                            Severity::Warning,
                            Some(&name),
                            Some(&occ.file),
                            Some(occ.line),
                            Some(occ.column),
                            Some("env"),
                            format!("`{name}` is empty in {}", occ.file),
                            Some("Set a value; the variable is required or has a typed format"),
                        );
                    }
                }

                // weak-default
                if is_secret_name(&name) && is_weak_value(raw_value) {
                    self.push(
                        "weak-default",
                        Severity::Warning,
                        Some(&name),
                        Some(&occ.file),
                        Some(occ.line),
                        Some(occ.column),
                        Some(&occ.source),
                        format!("Weak default value for `{name}` in {}", occ.file),
                        Some("Use a strong unique value; do not ship guessable credentials"),
                    );
                }

                // secret-committed
                let literal_concrete = !trimmed.is_empty()
                    && !is_placeholder_value
                    && !is_reference
                    && !raw_value.contains('$')
                    && !raw_value.contains("{{");
                let hardcoded_secret = if occ.source == "example" {
                    // Placeholders are expected in examples; only real-looking tokens are bad.
                    !is_placeholder_value && !is_reference && looks_like_secret(raw_value)
                } else if occ.source == "env" {
                    false // handled below with the git view
                } else {
                    literal_concrete && (is_secret_name(&name) || looks_like_secret(raw_value))
                };
                if hardcoded_secret {
                    self.push(
                        "secret-committed",
                        Severity::Error,
                        Some(&name),
                        Some(&occ.file),
                        Some(occ.line),
                        Some(occ.column),
                        Some(&occ.source),
                        format!("`{name}` contains a hardcoded secret in {}", occ.file),
                        Some("Move the value to a secret store or an untracked env file and rotate it"),
                    );
                }
                if occ.source == "env"
                    && literal_concrete
                    && is_secret_name(&name)
                    && !is_weak_value(raw_value)
                {
                    let committed = self.git.is_committable(&self.root, &occ.file);
                    if committed {
                        self.push(
                            "secret-committed",
                            Severity::Error,
                            Some(&name),
                            Some(&occ.file),
                            Some(occ.line),
                            Some(occ.column),
                            Some("env"),
                            format!("`{name}` holds a secret in {}, which would be committed to git", occ.file),
                            Some("Add the env file to .gitignore so secrets stay local, and rotate this value"),
                        );
                    }
                }
            }
        }

        // --- Debug settings in CI -------------------------------------------------
        let decls = self.ci.decls.clone();
        for d in &decls {
            if !d.origin.is_ci() {
                continue;
            }
            let Some(value) = d.value.as_deref() else {
                continue;
            };
            let v = value.trim();
            let debug_var = d.var == "DEBUG"
                || d.var.ends_with("_DEBUG")
                || matches!(d.var.as_str(), "APP_DEBUG" | "FLASK_DEBUG" | "VERBOSE");
            if (d.var == "NODE_ENV" && v == "development") || (debug_var && is_truthy(v)) {
                self.push(
                    "prod-debug-in-ci",
                    Severity::Warning,
                    Some(&d.var),
                    Some(&d.file),
                    Some(d.line),
                    Some(d.column),
                    Some(d.origin.as_str()),
                    format!("CI sets `{}={}`", d.var, v),
                    Some("Use production-safe settings in CI; enable debug locally only"),
                );
            }
        }
    }
}

/// Analyzes a project rooted at `root` and returns a deterministic report.
pub fn analyze_project(root: &Path) -> AnalysisResult {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let root_str = root.to_string_lossy().to_string();
    let mut result = AnalysisResult::empty(&root_str);
    let mut config_findings: Vec<Finding> = Vec::new();

    let config = match Config::load(&root) {
        Ok(loaded) => loaded.config,
        Err(err) => {
            config_findings.push(Finding {
                rule: "config-error".into(),
                severity: Severity::Error,
                message: err.message,
                hint: Some(format!("Fix {} or remove it to use defaults", err.file)),
                variable: None,
                file: Some(err.file.into()),
                line: None,
                column: None,
                source: Some("config".into()),
                fix_id: None,
            });
            Config::default()
        }
    };

    let sources = scanner::discover_config_sources(&root, &config);
    let compose = scanner::scan_compose_sources(&sources.compose);
    let ci = scanner::scan_ci_sources(&root, &sources);
    let mut code = scanner::scan_code(&root, &config.exclude);
    let appsettings = scanner::discover_appsettings(&root, &config.exclude);
    for (name, file) in scanner::discover_library_vars(&root, &config.exclude) {
        code.reads.push(crate::code::CodeRead {
            name,
            file,
            line: 1,
            column: 1,
            source: "library:PackageReference".to_string(),
            optional: true,
        });
    }
    for name in &config.extra_variables {
        if !name.is_empty() {
            code.reads.push(crate::code::CodeRead {
                name: name.clone(),
                file: "envpilot.toml".to_string(),
                line: 1,
                column: 1,
                source: "config:extra-variable".to_string(),
                optional: true,
            });
        }
    }
    let git = GitInfo::discover(&root);

    let mut vars: BTreeMap<String, Acc> = BTreeMap::new();

    // Code reads. C# configuration reads are deferred until env sources are loaded so
    // their case-insensitive variable names can be matched to existing declarations.
    let mut required_read_vars: BTreeSet<String> = BTreeSet::new();
    let mut required_ci_vars: BTreeSet<String> = BTreeSet::new();
    let mut config_reads: Vec<&crate::code::CodeRead> = Vec::new();
    for read in &code.reads {
        if is_builtin_read(&read.source, &read.name) {
            continue;
        }
        if read.source.starts_with("csharp:config") {
            config_reads.push(read);
            continue;
        }
        let target_name =
            alias_value(&config.variable_aliases, &read.name).unwrap_or_else(|| read.name.clone());
        let acc = new_acc(&mut vars, &target_name);
        acc.report.reads.push(ReadRef {
            file: read.file.clone(),
            line: read.line,
            column: read.column,
            source: read.source.clone(),
        });
        acc.report.presence.code = true;
        if !read.optional {
            required_read_vars.insert(target_name.clone());
            if !is_test_file(&read.file) {
                required_ci_vars.insert(target_name);
            }
        }
    }

    // Dotenv files.
    for src in &sources.dotenv {
        let origin = if src.role == "example" {
            Origin::Example
        } else {
            Origin::Local
        };
        for entry in &src.parsed.entries {
            let secret =
                value_is_sensitive(&entry.key, &entry.value) || looks_like_secret(&entry.value);
            let shown = if secret {
                mask_secret(&entry.value)
            } else {
                entry.value.clone()
            };
            let occ = Occurrence {
                file: src.rel.clone(),
                line: entry.line,
                column: entry.column,
                source: origin.as_str().to_string(),
                env_file: Some(src.role.to_string()),
                value: Some(shown),
                value_state: classify_value(&entry.value).to_string(),
                secret,
                service: None,
            };
            let acc = new_acc(&mut vars, &entry.key);
            if src.role == "example" {
                acc.report.presence.example = true;
            } else {
                acc.report.presence.local = true;
            }
            acc.items.push((occ, Some(entry.value.clone())));
        }
        if src.role == "example" {
            for alt in &src.commented {
                let acc = new_acc(&mut vars, &alt.key);
                acc.report.presence.example = true;
            }
        }
    }

    // Compose declarations.
    for d in &compose.decls {
        let (value_state, raw) = match &d.value {
            None => ("unset", None),
            Some(v) if v.trim().is_empty() => ("empty", Some(v.clone())),
            Some(v) => (classify_value(v), Some(v.clone())),
        };
        let secret = raw
            .as_deref()
            .is_some_and(|v| value_is_sensitive(&d.var, v) || looks_like_secret(v));
        let shown = raw
            .clone()
            .map(|v| if secret { mask_secret(&v) } else { v });
        let occ = Occurrence {
            file: d.file.clone(),
            line: d.line,
            column: d.column,
            source: Origin::Compose.as_str().to_string(),
            env_file: None,
            value: shown,
            value_state: value_state.to_string(),
            secret,
            service: d.service.clone(),
        };
        let acc = new_acc(&mut vars, &d.var);
        acc.report.presence.compose = true;
        acc.items.push((occ, raw));
    }
    let mut compose_required_vars: BTreeSet<String> = BTreeSet::new();
    for d in &compose.decls {
        if d.reference {
            compose_required_vars.insert(d.var.clone());
        }
    }

    // Dockerfile ARG / ENV declarations.
    for src in &sources.dockerfiles {
        let scan = dockerfile::scan(&src.rel, &src.content);
        for d in &scan.decls {
            let raw = d.value.clone();
            let value_state = match &raw {
                None => "unset",
                Some(v) if v.trim().is_empty() => "empty",
                Some(v) => classify_value(v),
            };
            let secret = raw
                .as_deref()
                .is_some_and(|v| value_is_sensitive(&d.var, v) || looks_like_secret(v));
            let shown = raw
                .clone()
                .map(|v| if secret { mask_secret(&v) } else { v });
            let occ = Occurrence {
                file: d.file.clone(),
                line: d.line,
                column: d.column,
                source: Origin::Dockerfile.as_str().to_string(),
                env_file: None,
                value: shown,
                value_state: value_state.to_string(),
                secret,
                service: None,
            };
            let acc = new_acc(&mut vars, &d.var);
            acc.report.presence.dockerfile = true;
            acc.items.push((occ, raw));
        }
    }

    // Kubernetes workload env declarations.
    for src in &sources.kubernetes {
        for d in k8s::scan(&src.rel, &src.content) {
            let raw = d.value.clone();
            let value_state = match &raw {
                None => "unset",
                Some(v) if v.trim().is_empty() => "empty",
                Some(v) => classify_value(v),
            };
            let secret = raw
                .as_deref()
                .is_some_and(|v| value_is_sensitive(&d.var, v) || looks_like_secret(v));
            let shown = raw
                .clone()
                .map(|v| if secret { mask_secret(&v) } else { v });
            let occ = Occurrence {
                file: d.file.clone(),
                line: d.line,
                column: d.column,
                source: Origin::Kubernetes.as_str().to_string(),
                env_file: None,
                value: shown,
                value_state: if d.reference {
                    "reference"
                } else {
                    value_state
                }
                .to_string(),
                secret,
                service: d.service.clone(),
            };
            let acc = new_acc(&mut vars, &d.var);
            acc.report.presence.kubernetes = true;
            acc.items.push((occ, raw));
        }
    }

    // Compose interpolation references (usage, not declaration).
    let mut interp_vars: BTreeSet<String> = BTreeSet::new();
    let mut interp_required: BTreeSet<String> = BTreeSet::new();
    for i in &compose.interpolations {
        interp_vars.insert(i.var.clone());
        if !i.has_default {
            interp_required.insert(i.var.clone());
        }
        new_acc(&mut vars, &i.var);
    }

    // CI declarations.
    for d in &ci.decls {
        let (value_state, raw) = if d.reference {
            ("reference", None)
        } else {
            match &d.value {
                None => ("unset", None),
                Some(v) if v.trim().is_empty() => ("empty", Some(v.clone())),
                Some(v) => (classify_value(v), Some(v.clone())),
            }
        };
        let secret = raw
            .as_deref()
            .is_some_and(|v| value_is_sensitive(&d.var, v) || looks_like_secret(v));
        let shown = raw
            .clone()
            .map(|v| if secret { mask_secret(&v) } else { v });
        let occ = Occurrence {
            file: d.file.clone(),
            line: d.line,
            column: d.column,
            source: d.origin.as_str().to_string(),
            env_file: None,
            value: shown,
            value_state: value_state.to_string(),
            secret,
            service: d.service.clone(),
        };
        let acc = new_acc(&mut vars, &d.var);
        acc.report.presence.ci = true;
        acc.items.push((occ, raw));
    }

    // Resolve C# configuration keys against declared variables without case sensitivity.
    for read in &config_reads {
        let desired =
            alias_value(&config.variable_aliases, &read.name).unwrap_or_else(|| read.name.clone());
        let resolved = vars
            .keys()
            .find(|name| name.eq_ignore_ascii_case(&desired))
            .cloned()
            .unwrap_or(desired);
        let acc = new_acc(&mut vars, &resolved);
        if !acc.report.reads.iter().any(|r| {
            r.file == read.file
                && r.line == read.line
                && r.column == read.column
                && r.source == read.source
        }) {
            acc.report.reads.push(ReadRef {
                file: read.file.clone(),
                line: read.line,
                column: read.column,
                source: read.source.clone(),
            });
        }
        acc.report.presence.code = true;
        let has_appsettings_default = appsettings_value(&appsettings, &acc.report.name).is_some();
        if !read.optional && !has_appsettings_default {
            required_read_vars.insert(acc.report.name.clone());
            if !is_test_file(&read.file) {
                required_ci_vars.insert(acc.report.name.clone());
            }
        }
    }

    // C# GetSection("Booking") binds every `Booking__*` key in the env files.
    for section in &code.sections {
        let aliased_prefix = alias_value(&config.section_aliases, &section.prefix)
            .unwrap_or_else(|| section.prefix.clone());
        let prefix = aliased_prefix.to_ascii_lowercase();
        let child_prefix = format!("{prefix}__");
        let matched: Vec<String> = vars
            .keys()
            .filter(|name| {
                let lower = name.to_ascii_lowercase();
                lower == prefix || lower.starts_with(&child_prefix)
            })
            .cloned()
            .collect();
        for name in matched {
            let acc = vars.get_mut(&name).expect("matched variable");
            acc.report.presence.code = true;
            if !acc.report.reads.iter().any(|r| {
                r.file == section.file
                    && r.line == section.line
                    && r.column == section.column
                    && r.source == section.source
            }) {
                acc.report.reads.push(ReadRef {
                    file: section.file.clone(),
                    line: section.line,
                    column: section.column,
                    source: section.source.clone(),
                });
            }
            if appsettings_value(&appsettings, &name).is_none() {
                required_read_vars.insert(name.clone());
                if !is_test_file(&section.file) {
                    required_ci_vars.insert(name);
                }
            }
        }
    }

    // Finalize variable reports: ordering and type inference.
    for acc in vars.values_mut() {
        acc.items.sort_by(|(a, _), (b, _)| {
            (
                source_rank(&a.source),
                &a.file,
                a.line,
                a.column,
                &a.value_state,
            )
                .cmp(&(
                    source_rank(&b.source),
                    &b.file,
                    b.line,
                    b.column,
                    &b.value_state,
                ))
        });
        let mut concrete: Vec<&str> = Vec::new();
        for (_, raw) in &acc.items {
            if let Some(v) = raw.as_deref() {
                let t = v.trim();
                if !t.is_empty()
                    && !is_placeholder(v)
                    && !is_weak_value(v)
                    && !v.contains('$')
                    && !v.contains("{{")
                {
                    concrete.push(t);
                }
            }
        }
        if let Some(spec) = config.types.get(&acc.report.name) {
            if let Ok(vt) = spec.to_value_type() {
                acc.report.value_type = Some(vt);
                acc.report.type_source = Some("config".into());
            }
        }
        if acc.report.value_type.is_none() {
            let hint = code.hints.get(&acc.report.name).or_else(|| {
                code.hints
                    .iter()
                    .find(|(name, _)| name.eq_ignore_ascii_case(&acc.report.name))
                    .map(|(_, hint)| hint)
            });
            if let Some(hint) = hint {
                let upper = acc.report.name.to_ascii_uppercase();
                let vt = match hint.as_str() {
                    "int" if upper == "PORT" || upper.ends_with("_PORT") => Some(ValueType::Port),
                    "int" => Some(ValueType::Int),
                    "bool" => Some(ValueType::Bool),
                    _ => None,
                };
                if let Some(vt) = vt {
                    acc.report.value_type = Some(vt);
                    acc.report.type_source = Some("code".into());
                }
            }
        }
        if acc.report.value_type.is_none() {
            let inferred_from_appsettings = match appsettings_value(&appsettings, &acc.report.name)
            {
                Some(serde_json::Value::Bool(_)) => Some(ValueType::Bool),
                Some(serde_json::Value::Number(_)) => {
                    let upper = acc.report.name.to_ascii_uppercase();
                    Some(if upper == "PORT" || upper.ends_with("_PORT") {
                        ValueType::Port
                    } else {
                        ValueType::Int
                    })
                }
                Some(serde_json::Value::String(text)) if !text.trim().is_empty() => {
                    infer_type(&acc.report.name, &[text.as_str()])
                }
                _ => None,
            };
            if let Some(vt) =
                inferred_from_appsettings.or_else(|| infer_type(&acc.report.name, &concrete))
            {
                acc.report.value_type = Some(vt);
                acc.report.type_source = Some("inferred".into());
            }
        }
        acc.report.occurrences = acc.items.iter().map(|(occ, _)| occ.clone()).collect();
        acc.report.reads.sort_by(|a, b| {
            a.file
                .cmp(&b.file)
                .then(a.line.cmp(&b.line))
                .then(a.column.cmp(&b.column))
                .then(a.source.cmp(&b.source))
        });
        acc.report.reads.dedup_by(|a, b| {
            a.file == b.file && a.line == b.line && a.column == b.column && a.source == b.source
        });
    }

    let local_paths = sources.local_paths.clone();

    let mut ctx = Ctx {
        root: root.clone(),
        config,
        sources,
        compose,
        ci,
        code,
        git,
        vars,
        interp: {
            // Re-read interpolations from ctx.compose reference is borrow-friendly: clone.
            Vec::new()
        },
        findings: Vec::new(),
        interp_vars,
        interp_required,
        compose_required_vars,
        required_read_vars,
        required_ci_vars,
        local_paths,
    };
    ctx.interp = ctx.compose.interpolations.clone();
    ctx.run_rules();
    ctx.findings.extend(config_findings);

    // Sort findings deterministically.
    let mut findings = ctx.findings;
    findings.sort_by(|a, b| {
        a.severity
            .rank()
            .cmp(&b.severity.rank())
            .then_with(|| a.file.cmp(&b.file))
            .then_with(|| a.line.cmp(&b.line))
            .then_with(|| a.column.cmp(&b.column))
            .then_with(|| a.rule.cmp(&b.rule))
            .then_with(|| a.variable.cmp(&b.variable))
            .then_with(|| a.message.cmp(&b.message))
    });

    // Fixes.
    let (fixes, fixed_findings) = fix::build_fixes(&root, &ctx.config, &ctx.sources, findings);
    result.findings = fixed_findings;
    result.fixes = fixes;

    // Source files list.
    let mut files: Vec<SourceFile> = Vec::new();
    let mk_file = |path: &str, kind: &str, git: &GitInfo| SourceFile {
        path: path.to_string(),
        kind: kind.to_string(),
        git_ignored: !git.is_committable(&root, path),
        git_tracked: if git.is_repo {
            Some(git.tracked.contains(path))
        } else {
            None
        },
    };
    for src in &ctx.sources.dotenv {
        let kind = if src.role == "example" {
            "dotenv-example"
        } else {
            "dotenv-local"
        };
        files.push(mk_file(&src.rel, kind, &ctx.git));
    }
    for src in &ctx.sources.compose {
        files.push(mk_file(&src.rel, "compose", &ctx.git));
    }
    for src in &ctx.sources.dockerfiles {
        files.push(mk_file(&src.rel, "dockerfile", &ctx.git));
    }
    for src in &ctx.sources.kubernetes {
        files.push(mk_file(&src.rel, "kubernetes", &ctx.git));
    }
    for src in &ctx.sources.github {
        files.push(mk_file(&src.rel, "github-workflow", &ctx.git));
    }
    for src in &ctx.sources.gitlab {
        files.push(mk_file(&src.rel, "gitlab-ci", &ctx.git));
    }
    for rel in &ctx.ci.included_files {
        files.push(mk_file(rel, "gitlab-ci", &ctx.git));
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));

    let variables: Vec<VariableReport> = ctx.vars.into_values().map(|a| a.report).collect();
    let errors = result
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Error)
        .count();
    let warnings = result
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Warning)
        .count();
    let infos = result
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Info)
        .count();
    let reads = variables.iter().map(|v| v.reads.len()).sum();
    result.summary = Summary {
        errors,
        warnings,
        infos,
        variables: variables.len(),
        files: files.len(),
        reads,
        fixes: result.fixes.len(),
        dynamic_access: ctx.code.dynamic.len(),
    };
    result.variables = variables;
    result.files = files;
    result.dynamic_access = ctx.code.dynamic.clone();
    result
}
