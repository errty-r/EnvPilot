use crate::config::Config;
use crate::model::{Finding, Occurrence, Presence, Severity, VariableReport};
use crate::scanner::{CiAll, ComposeAll, ConfigSources, GitInfo};
use crate::sources::Interp;
use crate::values::{is_placeholder, is_secret_reference};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Acc {
    pub(super) report: VariableReport,
    pub(super) items: Vec<(Occurrence, Option<String>)>,
}

impl Acc {
    fn new(name: &str) -> Self {
        Acc {
            report: VariableReport {
                name: name.to_string(),
                project: None,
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

pub(super) fn new_acc<'a>(vars: &'a mut BTreeMap<String, Acc>, name: &str) -> &'a mut Acc {
    vars.entry(name.to_string())
        .or_insert_with(|| Acc::new(name))
}

pub(super) fn source_rank(source: &str) -> u8 {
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

pub(super) fn classify_value(value: &str) -> &'static str {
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

pub(super) fn is_builtin_read(source: &str, name: &str) -> bool {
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

pub(super) fn is_test_file(path: &str) -> bool {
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

pub(super) fn is_runner_managed_variable(name: &str) -> bool {
    const PREFIXES: &[&str] = &["GITHUB_", "RUNNER_", "ACTIONS_", "GITLAB_", "CI_", "npm_"];
    name == "CI" || PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

pub(super) fn is_test_runner_variable(name: &str) -> bool {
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
            | "ASPNETCORE_ENVIRONMENT"
            | "DOTNET_ENVIRONMENT"
    )
}

pub(super) fn is_framework_variable(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("aspnetcore_")
        || lower.starts_with("dotnet_")
        || lower.starts_with("logging__")
        || lower == "allowedhosts"
}

pub(super) fn alias_value(map: &BTreeMap<String, String>, name: &str) -> Option<String> {
    map.get(name).cloned().or_else(|| {
        map.iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.clone())
    })
}

pub(super) fn appsettings_value<'a>(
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

pub(super) fn is_truthy(value: &str) -> bool {
    let v = value.trim().to_ascii_lowercase();
    matches!(v.as_str(), "1" | "true" | "yes" | "on")
}

pub(super) struct Ctx {
    pub(super) root: std::path::PathBuf,
    pub(super) config: Config,
    pub(super) sources: ConfigSources,
    pub(super) compose: ComposeAll,
    pub(super) ci: CiAll,
    pub(super) code: crate::code::CodeScan,
    pub(super) git: GitInfo,
    pub(super) vars: BTreeMap<String, Acc>,
    pub(super) interp: Vec<Interp>,
    pub(super) findings: Vec<Finding>,
    /// Variables referenced through Compose `${VAR}` / `$VAR` interpolation.
    pub(super) interp_vars: BTreeSet<String>,
    /// Interpolations without a default, which therefore must be declared.
    pub(super) interp_required: BTreeSet<String>,
    /// Compose pass-through environment entries (no literal value) require a local value.
    pub(super) compose_required_vars: BTreeSet<String>,
    /// Variables with at least one non-optional code read.
    pub(super) required_read_vars: BTreeSet<String>,
    /// Variables with at least one non-optional read outside test files.
    pub(super) required_ci_vars: BTreeSet<String>,
    /// Build step: was the configuration readable at all?
    pub(super) local_paths: Vec<String>,
    /// Project directory relative to the analyzed root (workspace mode).
    pub(super) project: Option<String>,
    /// Config file that supplied the effective rule settings.
    pub(super) config_source: Option<String>,
}

impl Ctx {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn push(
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
        self.push_with_confidence(
            rule,
            default_severity,
            variable,
            file,
            line,
            column,
            source,
            message,
            hint,
            "confirmed",
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn push_with_confidence(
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
        confidence: &str,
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
            project: self.project.clone(),
            config_source: self.config_source.clone(),
            confidence: Some(confidence.to_string()),
        });
    }

    pub(super) fn first_example_occ(&self, name: &str) -> Option<(String, u32, u32)> {
        self.vars.get(name).and_then(|acc| {
            acc.items
                .iter()
                .find(|(occ, _)| occ.source == "example")
                .map(|(occ, _)| (occ.file.clone(), occ.line, occ.column))
        })
    }

    pub(super) fn first_read(&self, name: &str) -> Option<(String, u32, u32)> {
        self.vars.get(name).and_then(|acc| {
            acc.report
                .reads
                .first()
                .map(|r| (r.file.clone(), r.line, r.column))
        })
    }
}
