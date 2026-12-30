//! CI configuration scanning: GitHub Actions workflows and GitLab CI.

use crate::sources::{Origin, RawDecl, SourceError};
use crate::yaml::{self, YKind, YNode};
use regex::Regex;
use std::collections::BTreeSet;
use std::sync::OnceLock;

#[derive(Debug, Clone, Default)]
pub struct CiScan {
    pub decls: Vec<RawDecl>,
    pub usages: BTreeSet<String>,
    pub errors: Vec<SourceError>,
    /// True when the workflow appears to run the application, integration or E2E tests.
    pub runtime: bool,
    /// True when a workflow step runs a test runner (which manages e.g. NODE_ENV).
    pub test_runner: bool,
    /// Variables set inline in workflow shell commands (KEY=value cmd, export, GITHUB_ENV).
    pub run_env: BTreeSet<String>,
}

fn collect_scalars<'a>(node: &'a YNode, out: &mut Vec<&'a YNode>) {
    match &node.kind {
        YKind::Scalar(_) => out.push(node),
        YKind::Seq(items) => {
            for item in items {
                collect_scalars(item, out);
            }
        }
        YKind::Map(entries) => {
            for (_, value) in entries {
                collect_scalars(value, out);
            }
        }
    }
}

fn github_env_map(node: &YNode, file: &str, scope: Option<&str>, out: &mut Vec<RawDecl>) {
    let Some(map) = node.as_map() else { return };
    for (key, value) in map {
        let (val, reference) = match value.scalar() {
            Some(s) => (Some(s.to_string()), false),
            None => (None, true),
        };
        out.push(RawDecl {
            var: key.name.clone(),
            file: file.to_string(),
            line: key.line,
            column: key.col,
            origin: Origin::Github,
            value: val,
            reference,
            service: scope.map(|s| s.to_string()),
        });
    }
}

fn gh_expr_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\$\{\{([^}]*)\}\}").unwrap())
}

fn gh_ref_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(secrets|vars|env)\.([A-Za-z_][A-Za-z0-9_]*)").unwrap())
}

fn scalar_with_offset(node: &YNode, text: &str, offset: usize) -> (u32, u32) {
    let before = &text[..offset];
    let lines_before = before.matches('\n').count() as u32;
    if lines_before == 0 {
        (node.line, node.col + before.chars().count() as u32)
    } else {
        let tail = before.rsplit('\n').next().unwrap_or("");
        (node.line + lines_before, tail.chars().count() as u32 + 1)
    }
}

fn inline_env_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?:^|[\s;&|])(?:export\s+|env\s+)?([A-Z][A-Z0-9_]*)=(?:"[^"]*"|'[^']*'|[^\s;&|]+)"#,
        )
        .unwrap()
    })
}

fn script_runs_tests(script: &str) -> bool {
    let lower = script.to_ascii_lowercase();
    [
        "bun test",
        "npm test",
        "npm run test",
        "pnpm test",
        "pnpm run test",
        "yarn test",
        "jest",
        "vitest",
        "pytest",
        "go test",
        "cargo test",
        "dotnet test",
        "mvn test",
        "gradle test",
        "playwright test",
        "cypress run",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn script_runs_runtime(script: &str) -> bool {
    let lower = script.to_ascii_lowercase();
    [
        "docker compose",
        "docker-compose",
        "docker run",
        "dotnet run",
        "npm start",
        "npm run start",
        "pnpm start",
        "pnpm run start",
        "yarn start",
        "bun start",
        "bun run start",
        "go run",
        "cargo run",
        "uvicorn",
        "gunicorn",
        "flask run",
        "php artisan serve",
        "rails server",
        "next start",
        "vite preview",
        "integration",
        "e2e",
        "end-to-end",
        "testcontainers",
        "migrate",
        "migration",
        "alembic upgrade",
        "prisma db",
        "playwright test",
        "cypress run",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn scan_run_script(script: &str, scan: &mut CiScan) {
    for caps in inline_env_re().captures_iter(script) {
        scan.run_env.insert(caps[1].to_string());
    }
    if script_runs_tests(script) {
        scan.test_runner = true;
    }
    if script_runs_runtime(script) {
        scan.runtime = true;
    }
}

/// Scans a GitHub Actions workflow file. `file` is relative to the project root.
pub fn scan_github(file: &str, content: &str) -> CiScan {
    let mut scan = CiScan::default();
    let root = match yaml::parse(content) {
        Ok(Some(root)) => root,
        Ok(None) => return scan,
        Err(err) => {
            scan.errors.push(SourceError {
                file: file.to_string(),
                line: err.line,
                column: err.col,
                message: err.message,
            });
            return scan;
        }
    };

    if let Some(env) = root.get("env") {
        github_env_map(env, file, Some("workflow"), &mut scan.decls);
    }
    // Reusable workflow secrets (`on.workflow_call.secrets`) are provided by the caller.
    if let Some(workflow_call) = root.get("on").and_then(|on| on.get("workflow_call")) {
        if let Some(secrets) = workflow_call.get("secrets").and_then(|s| s.as_map()) {
            for (key, _) in secrets {
                scan.decls.push(RawDecl {
                    var: key.name.clone(),
                    file: file.to_string(),
                    line: key.line,
                    column: key.col,
                    origin: Origin::Github,
                    value: None,
                    reference: true,
                    service: Some("workflow_call".to_string()),
                });
            }
        }
    }
    if let Some(jobs) = root.get("jobs").and_then(|j| j.as_map()) {
        for (job_key, job_node) in jobs {
            if job_node.get("services").is_some() {
                scan.runtime = true;
            }
            if let Some(env) = job_node.get("env") {
                github_env_map(
                    env,
                    file,
                    Some(&format!("job:{}", job_key.name)),
                    &mut scan.decls,
                );
            }
            if let Some(steps) = job_node.get("steps").and_then(|s| s.as_seq()) {
                for (idx, step) in steps.iter().enumerate() {
                    if let Some(env) = step.get("env") {
                        github_env_map(
                            env,
                            file,
                            Some(&format!("job:{}:step:{}", job_key.name, idx + 1)),
                            &mut scan.decls,
                        );
                    }
                    if let Some(script) = step.get("run").and_then(|r| r.scalar()) {
                        scan_run_script(script, &mut scan);
                    }
                }
            }
        }
    }

    let mut seen_refs: BTreeSet<(String, u32, u32)> = BTreeSet::new();
    let mut scalars = Vec::new();
    collect_scalars(&root, &mut scalars);
    for node in scalars {
        let Some(text) = node.scalar() else { continue };
        if !text.contains("${{") {
            continue;
        }
        for expr in gh_expr_re().captures_iter(text) {
            let body = &expr[1];
            let body_start = expr.get(1).unwrap().start();
            for cap in gh_ref_re().captures_iter(body) {
                let kind = &cap[1];
                let name = &cap[2];
                let abs = body_start + cap.get(0).unwrap().start();
                let (line, col) = scalar_with_offset(node, text, abs);
                match kind {
                    "secrets" | "vars" => {
                        if seen_refs.insert((name.to_string(), line, col)) {
                            scan.decls.push(RawDecl {
                                var: name.to_string(),
                                file: file.to_string(),
                                line,
                                column: col,
                                origin: Origin::Github,
                                value: None,
                                reference: true,
                                service: Some(format!("{kind}.{name}")),
                            });
                        }
                    }
                    "env" => {
                        scan.usages.insert(name.to_string());
                    }
                    _ => {}
                }
            }
        }
    }
    scan
}

fn gitlab_vars_map(node: &YNode, file: &str, out: &mut Vec<RawDecl>) {
    let Some(map) = node.as_map() else { return };
    for (key, value) in map {
        let val = match &value.kind {
            YKind::Scalar(s) => Some(s.clone()),
            // GitLab allows `KEY: { value: "...", description: "..." }`.
            YKind::Map(_) => value
                .get("value")
                .and_then(|v| v.scalar())
                .map(|s| s.to_string()),
            _ => None,
        };
        out.push(RawDecl {
            var: key.name.clone(),
            file: file.to_string(),
            line: key.line,
            column: key.col,
            origin: Origin::Gitlab,
            value: val,
            reference: false,
            service: None,
        });
    }
}

fn gitlab_var_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)").unwrap())
}

const GITLAB_RESERVED: &[&str] = &[
    "variables",
    "stages",
    "include",
    "workflow",
    "default",
    "image",
    "services",
    "before_script",
    "after_script",
    "cache",
    "spec",
];

/// Scans a `.gitlab-ci.yml` file. `file` is relative to the project root.
pub fn scan_gitlab(file: &str, content: &str) -> CiScan {
    let mut scan = CiScan::default();
    let root = match yaml::parse(content) {
        Ok(Some(root)) => root,
        Ok(None) => return scan,
        Err(err) => {
            scan.errors.push(SourceError {
                file: file.to_string(),
                line: err.line,
                column: err.col,
                message: err.message,
            });
            return scan;
        }
    };

    let Some(root_map) = root.as_map() else {
        return scan;
    };
    for (key, value) in root_map {
        if key.name == "variables" {
            gitlab_vars_map(value, file, &mut scan.decls);
            continue;
        }
        if GITLAB_RESERVED.contains(&key.name.as_str()) {
            continue;
        }
        // Top-level maps that look like jobs contribute their `variables:` block.
        if value.as_map().is_some() {
            if let Some(vars) = value.get("variables") {
                gitlab_vars_map(vars, file, &mut scan.decls);
            }
        }
    }

    let mut scalars = Vec::new();
    collect_scalars(&root, &mut scalars);
    for node in scalars {
        let Some(text) = node.scalar() else { continue };
        if !text.contains('$') {
            continue;
        }
        let bytes = text.as_bytes();
        for cap in gitlab_var_re().captures_iter(text) {
            let m = cap.get(0).unwrap();
            let name = &cap[1];
            if matches!(name, "CI" | "GITLAB_CI") || name.starts_with("CI_") {
                continue;
            }
            // Ignore escaped `\$VAR` and `$$VAR`.
            if m.start() > 0 && matches!(bytes[m.start() - 1], b'\\' | b'$') {
                continue;
            }
            scan.usages.insert(name.to_string());
        }
    }
    scan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_github_workflow() {
        let src = r#"
name: CI
on: [push]
env:
  NODE_ENV: production
  GLOBAL_FLAG: "1"
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      DATABASE_URL: ${{ secrets.DATABASE_URL }}
    steps:
      - uses: actions/checkout@v4
      - run: bun test
        env:
          API_URL: ${{ vars.API_URL }}
          DEBUG: "true"
      - run: echo "${{ env.GLOBAL_FLAG }} ${{ env.ENV_FROM_ELSEWHERE }}"
"#;
        let scan = scan_github(".github/workflows/ci.yml", src);
        assert!(scan.errors.is_empty());
        let vars: Vec<&str> = scan.decls.iter().map(|d| d.var.as_str()).collect();
        assert!(vars.contains(&"NODE_ENV"));
        assert!(vars.contains(&"GLOBAL_FLAG"));
        assert!(vars.contains(&"DATABASE_URL"));
        assert!(vars.contains(&"API_URL"));
        assert!(vars.contains(&"DEBUG"));
        // `DATABASE_URL` appears both as env value and as a secret reference.
        assert!(
            scan.decls
                .iter()
                .any(|d| d.var == "DATABASE_URL" && d.reference)
        );
        assert!(scan.usages.contains("GLOBAL_FLAG"));
        assert!(scan.usages.contains("ENV_FROM_ELSEWHERE"));
        let step_decl = scan.decls.iter().find(|d| d.var == "DEBUG").unwrap();
        assert_eq!(step_decl.line, 17);
    }

    #[test]
    fn collects_workflow_call_secret_declarations() {
        let src = r#"
name: Reusable
on:
  workflow_call:
    inputs:
      environment:
        type: string
    secrets:
      DEPLOY_TOKEN:
        required: true
      NPM_TOKEN:
        required: false
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - run: echo "${{ secrets.DEPLOY_TOKEN }}"
"#;
        let scan = scan_github(".github/workflows/reusable.yml", src);
        assert!(
            scan.decls
                .iter()
                .any(|d| d.var == "DEPLOY_TOKEN" && d.reference)
        );
        assert!(
            scan.decls
                .iter()
                .any(|d| d.var == "NPM_TOKEN" && d.reference)
        );
        assert!(!scan.decls.iter().any(|d| d.var == "environment"));
    }

    #[test]
    fn scans_gitlab_ci() {
        let src = r#"
variables:
  GLOBAL_VAR: "1"
  COMPUTED:
    value: "x"
    description: "test"
stages: [test]
test_job:
  stage: test
  variables:
    JOB_VAR: "a"
  script:
    - echo "$GLOBAL_VAR ${JOB_VAR} $CI_COMMIT_SHA"
"#;
        let scan = scan_gitlab(".gitlab-ci.yml", src);
        assert!(scan.errors.is_empty());
        let vars: Vec<&str> = scan.decls.iter().map(|d| d.var.as_str()).collect();
        assert_eq!(vars, vec!["GLOBAL_VAR", "COMPUTED", "JOB_VAR"]);
        assert!(scan.usages.contains("GLOBAL_VAR"));
        assert!(scan.usages.contains("JOB_VAR"));
        assert!(!scan.usages.contains("CI_COMMIT_SHA"));
    }

    #[test]
    fn scans_workflow_commands_for_runtime_tests_and_inline_env() {
        let runtime = r#"
name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: bun test
      - run: |
          API_TOKEN=ci-token docker compose up -d
"#;
        let scan = scan_github(".github/workflows/ci.yml", runtime);
        assert!(scan.runtime);
        assert!(scan.test_runner);
        assert!(scan.run_env.contains("API_TOKEN"));
        assert_eq!(scan.errors.len(), 0);

        let unit = r#"
name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: |
          export NODE_ENV=test
          bun test
"#;
        let scan = scan_github(".github/workflows/unit.yml", unit);
        assert!(!scan.runtime);
        assert!(scan.test_runner);
        assert!(scan.run_env.contains("NODE_ENV"));
    }
}
