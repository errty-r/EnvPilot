use envpilot_core::analyze_project;
use envpilot_core::fix::apply_fixes;
use envpilot_core::model::Severity;
use std::fs;
use std::path::Path;

fn write(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn rules_for<'a>(
    result: &'a envpilot_core::model::AnalysisResult,
    rule: &str,
) -> Vec<&'a envpilot_core::model::Finding> {
    result.findings.iter().filter(|f| f.rule == rule).collect()
}

#[test]
fn end_to_end_local_project() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".gitignore", ".env.local\nnode_modules\n");
    write(
        root,
        ".env.example",
        "PORT=3000\nAPI_URL=https://api.example.com\nDB_PASSWORD=changeme\nUNUSED_KEY=123\nNODE_ENV=development\n",
    );
    write(
        root,
        ".env.local",
        "PORT=not-a-port\nAPI_URL=https://api.example.com\nDB_PASSWORD=postgres\n",
    );
    write(root, ".env", "JWT_SECRET=supersecretvalue123\n");
    write(
        root,
        "src/app.ts",
        r#"
const port = process.env.PORT;
const api = process.env.API_URL;
const db = process.env.DB_PASSWORD;
const env = process.env.NODE_ENV;
const missing = process.env.MISSING_VAR;
console.log(port, api, db, env, missing);
"#,
    );

    let result = analyze_project(root);

    // Variables discovered from every source.
    let names: Vec<&str> = result.variables.iter().map(|v| v.name.as_str()).collect();
    assert!(names.contains(&"PORT"));
    assert!(names.contains(&"MISSING_VAR"));
    let port = result.variables.iter().find(|v| v.name == "PORT").unwrap();
    assert_eq!(
        port.presence,
        envpilot_core::model::Presence {
            example: true,
            local: true,
            ci: false,
            compose: false,
            code: true,
            dockerfile: false,
            kubernetes: false,
        }
    );
    assert_eq!(port.value_type, Some(envpilot_core::model::ValueType::Port));
    assert_eq!(port.type_source.as_deref(), Some("inferred"));

    // Invalid port in .env.local.
    let invalid = rules_for(&result, "invalid-format");
    assert_eq!(invalid.len(), 1, "{:?}", result.findings);
    assert_eq!(invalid[0].file.as_deref(), Some(".env.local"));
    assert_eq!(invalid[0].line, Some(1));
    assert_eq!(invalid[0].severity, Severity::Error);

    // Weak defaults in example and local.
    let weak = rules_for(&result, "weak-default");
    assert_eq!(weak.len(), 2, "{:?}", weak);

    // MISSING_VAR is read but not declared.
    let missing_example = rules_for(&result, "missing-example");
    assert_eq!(missing_example.len(), 1, "{:?}", missing_example);
    assert_eq!(missing_example[0].variable.as_deref(), Some("MISSING_VAR"));
    assert!(missing_example[0].fix_id.is_some());

    // Only NODE_ENV is both used and missing locally: UNUSED_KEY is reported
    // as unused instead, so the two findings do not contradict each other.
    let missing_local: Vec<&str> = rules_for(&result, "missing-local")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(missing_local, vec!["NODE_ENV"]);

    // UNUSED_KEY is never read.
    let unused = rules_for(&result, "unused-example");
    assert_eq!(unused.len(), 1, "{:?}", unused);
    assert_eq!(unused[0].variable.as_deref(), Some("UNUSED_KEY"));

    // JWT_SECRET in .env would be committed (not ignored).
    let secrets = rules_for(&result, "secret-committed");
    assert_eq!(secrets.len(), 1, "{:?}", secrets);
    assert_eq!(secrets[0].variable.as_deref(), Some("JWT_SECRET"));

    // No CI configured -> no missing-ci rule.
    assert!(rules_for(&result, "missing-ci").is_empty());

    // Findings are sorted with errors first.
    let first_warning = result
        .findings
        .iter()
        .position(|f| f.severity != Severity::Error)
        .unwrap();
    assert!(
        result.findings[..first_warning]
            .iter()
            .all(|f| f.severity == Severity::Error)
    );

    // Fixes exist and apply cleanly.
    let fix_ids: Vec<String> = result
        .findings
        .iter()
        .filter_map(|f| f.fix_id.clone())
        .collect();
    assert!(result.fixes.len() >= 2, "{:?}", result.fixes);
    assert!(
        result.fixes.iter().all(|fix| fix.rule != "unused-example"),
        "{:?}",
        result.fixes
    );
    let outcome = apply_fixes(root, &result, &fix_ids, true);
    assert!(outcome.errors.is_empty(), "{:?}", outcome.errors);
    assert!(outcome.applied >= 2);
    assert!(outcome.backup_dir.is_some());

    let example = fs::read_to_string(root.join(".env.example")).unwrap();
    assert!(example.contains("MISSING_VAR=\n"), "{example}");
    assert!(example.contains("UNUSED_KEY=123"), "{example}");
    assert!(
        result
            .findings
            .iter()
            .filter(|f| f.rule == "unused-example")
            .all(|f| f.fix_id.is_none())
    );
    let local = fs::read_to_string(root.join(".env.local")).unwrap();
    assert!(local.contains("NODE_ENV=development\n"), "{local}");
    assert!(!local.contains("UNUSED_KEY"), "{local}");

    // Re-analysis after applying fixes: the fixed findings are gone.
    let after = analyze_project(root);
    assert_eq!(rules_for(&after, "unused-example").len(), 1);
    assert!(rules_for(&after, "unused-example")[0].fix_id.is_none());
    assert!(rules_for(&after, "missing-example").is_empty());
    // Now that MISSING_VAR is declared in the example, the next step is setting it locally.
    let next_local: Vec<&str> = rules_for(&after, "missing-local")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(next_local, vec!["MISSING_VAR"]);
    // Invalid port and weak password are not auto-fixed.
    assert_eq!(rules_for(&after, "invalid-format").len(), 1);
}

#[test]
fn ci_and_compose_checks() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".gitignore", ".env.local\n");
    write(
        root,
        ".env.example",
        "NODE_ENV=production\nDATABASE_URL=postgres://user:pass@localhost/app\nAPI_URL=https://api.example.com\nPORT=3000\n",
    );
    write(
        root,
        ".env.local",
        "DATABASE_URL=postgres://user:pass@localhost/app\n",
    );
    write(
        root,
        "src/index.ts",
        "export const cfg = { url: process.env.API_URL, nodeEnv: process.env.NODE_ENV, port: process.env.PORT, db: process.env.DATABASE_URL };\n",
    );
    write(
        root,
        "compose.yaml",
        r#"
services:
  db:
    image: postgres:${PG_VERSION:-16}
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      POSTGRES_DB: app
  api:
    environment:
      - API_URL=http://api:3000
      - NODE_ENV=production
"#,
    );
    write(
        root,
        ".github/workflows/ci.yml",
        r#"
name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
    env:
      NODE_ENV: development
      DEBUG: "true"
      DATABASE_URL: ${{ secrets.DATABASE_URL }}
    steps:
      - run: bun test
        env:
          API_URL: ${{ vars.API_URL }}
"#,
    );

    let result = analyze_project(root);

    // Compose interpolation.
    let unset = rules_for(&result, "compose-unset");
    let unset_vars: Vec<&str> = unset.iter().filter_map(|f| f.variable.as_deref()).collect();
    assert!(unset_vars.contains(&"DB_PASSWORD"), "{:?}", unset);
    assert!(!unset_vars.contains(&"PG_VERSION")); // has a default

    // Example keys used only through compose interpolation are not "unused".
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );

    // PORT is read in code but not provided anywhere in CI.
    let missing_ci = rules_for(&result, "missing-ci");
    let missing_ci_vars: Vec<&str> = missing_ci
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(missing_ci_vars.contains(&"PORT"), "{:?}", missing_ci);
    assert!(!missing_ci_vars.contains(&"DATABASE_URL"));
    assert!(!missing_ci_vars.contains(&"API_URL"));

    // Debug settings in CI.
    let debug = rules_for(&result, "prod-debug-in-ci");
    let mut debug_vars: Vec<&str> = debug.iter().filter_map(|f| f.variable.as_deref()).collect();
    debug_vars.sort();
    assert_eq!(debug_vars, vec!["DEBUG", "NODE_ENV"]);

    // Compose declarations and CI secret reference show up in the matrix.
    let node_env = result
        .variables
        .iter()
        .find(|v| v.name == "NODE_ENV")
        .unwrap();
    assert!(node_env.presence.ci);
    assert!(node_env.presence.compose);
    let db_url = result
        .variables
        .iter()
        .find(|v| v.name == "DATABASE_URL")
        .unwrap();
    assert!(
        db_url
            .occurrences
            .iter()
            .any(|o| o.file == ".github/workflows/ci.yml" && o.value.is_none())
    );

    // Source files are listed with their kinds.
    let kinds: Vec<(&str, &str)> = result
        .files
        .iter()
        .map(|f| (f.path.as_str(), f.kind.as_str()))
        .collect();
    assert!(kinds.contains(&(".github/workflows/ci.yml", "github-workflow")));
    assert!(kinds.contains(&("compose.yaml", "compose")));
}

#[test]
fn csharp_configuration_and_sections_are_reads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "Booking__ReservationWindow=30\nBooking__Enabled=true\nMenu__Currency=USD\nEmail__SmtpHost=smtp.example.com\nApplyMigrations=false\n",
    );
    write(
        root,
        "Program.cs",
        r#"var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection("Booking"));
var apply = builder.Configuration.GetValue<bool>("ApplyMigrations");
var email = builder.Configuration["Email:SmtpHost"];
var menu = builder.Configuration.GetSection("Menu");
var missing = builder.Configuration["Missing:Key"];
"#,
    );
    let result = analyze_project(root);
    for name in [
        "Booking__ReservationWindow",
        "Booking__Enabled",
        "Menu__Currency",
        "Email__SmtpHost",
        "ApplyMigrations",
    ] {
        let var = result.variables.iter().find(|v| v.name == name).unwrap();
        assert!(var.presence.code, "{name} should be read in code");
        assert!(
            var.reads
                .iter()
                .any(|r| r.source.starts_with("csharp:config")),
            "{name} should carry a C# config read"
        );
    }
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
    let missing: Vec<&str> = rules_for(&result, "missing-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(missing, vec!["Missing__Key"]);
    let apply = result
        .variables
        .iter()
        .find(|v| v.name == "ApplyMigrations")
        .unwrap();
    assert_eq!(
        apply.value_type,
        Some(envpilot_core::model::ValueType::Bool)
    );
    assert_eq!(apply.type_source.as_deref(), Some("code"));
}

#[test]
fn zod_env_schema_counts_as_code_usage() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "PORT=3000\nDATABASE_URL=https://example.com\nDEBUG=false\n",
    );
    write(
        root,
        "src/config/env.ts",
        r#"import { z } from "zod";
export const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  DEBUG: z.coerce.boolean().optional(),
  REQUIRED_FROM_ZOD: z.string(),
});
"#,
    );
    let result = analyze_project(root);
    let unused: Vec<&str> = rules_for(&result, "unused-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(unused.is_empty(), "{unused:?}");
    let missing: Vec<&str> = rules_for(&result, "missing-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(missing, vec!["REQUIRED_FROM_ZOD"]);
    let port = result.variables.iter().find(|v| v.name == "PORT").unwrap();
    assert!(port.presence.code);
    assert!(port.reads.iter().any(|r| r.source == "zod"));
}

#[test]
fn dynamic_access_suppresses_unused_and_reports_info() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "DYNAMICALLY_USED=1\n");
    write(root, "src/env.ts", "export const env = process.env;\n");
    let result = analyze_project(root);
    assert!(rules_for(&result, "unused-example").is_empty());
    let dynamic = rules_for(&result, "dynamic-access");
    assert_eq!(dynamic.len(), 1);
    assert_eq!(dynamic[0].severity, Severity::Info);
    assert_eq!(result.summary.dynamic_access, 1);
}

#[test]
fn config_types_ignore_and_severity() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "CALLBACK=https://example.com\nCUSTOM=1\n",
    );
    write(root, ".env.local", "CALLBACK=not-a-url\nCUSTOM=5\n");
    write(
        root,
        "src/a.ts",
        "console.log(process.env.CALLBACK, process.env.CUSTOM);\n",
    );
    write(
        root,
        "envpilot.json",
        r#"{
          "types": { "CALLBACK": "url", "CUSTOM": "int" },
          "required": ["CUSTOM"],
          "ignore": ["missing-example"],
          "severity": { "invalid-format": "warning" }
        }"#,
    );
    let result = analyze_project(root);
    let invalid = rules_for(&result, "invalid-format");
    assert_eq!(invalid.len(), 1, "{:?}", result.findings);
    assert_eq!(invalid[0].variable.as_deref(), Some("CALLBACK"));
    assert_eq!(invalid[0].severity, Severity::Warning);
    assert_eq!(invalid[0].file.as_deref(), Some(".env.local"));
    let cb = result
        .variables
        .iter()
        .find(|v| v.name == "CALLBACK")
        .unwrap();
    assert_eq!(cb.type_source.as_deref(), Some("config"));
}

#[test]
fn invalid_config_reports_error() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "envpilot.json", "{ not json");
    let result = analyze_project(root);
    let errs = rules_for(&result, "config-error");
    assert_eq!(errs.len(), 1);
    assert_eq!(errs[0].severity, Severity::Error);
}

#[test]
fn secrets_are_masked_in_report() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".gitignore", ".env.local\n");
    write(root, ".env.example", "DB_PASSWORD=\n");
    write(
        root,
        ".env.local",
        "DB_PASSWORD=super-secret-password-123\n",
    );
    write(root, "src/a.ts", "console.log(process.env.DB_PASSWORD);\n");
    let result = analyze_project(root);
    let var = result
        .variables
        .iter()
        .find(|v| v.name == "DB_PASSWORD")
        .unwrap();
    let local = var
        .occurrences
        .iter()
        .find(|o| o.file == ".env.local")
        .unwrap();
    assert!(local.secret);
    assert!(!local.value.as_deref().unwrap().contains("super-secret"));
}

#[test]
fn missing_required_from_config() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "PORT=3000\n");
    write(root, ".env.local", "PORT=\n");
    write(root, "src/a.ts", "console.log(process.env.PORT);\n");
    write(
        root,
        "envpilot.json",
        r#"{ "required": ["PORT", "MISSING"] }"#,
    );
    let result = analyze_project(root);
    assert_eq!(rules_for(&result, "missing-required").len(), 1);
    assert_eq!(
        rules_for(&result, "missing-required")[0]
            .variable
            .as_deref(),
        Some("MISSING")
    );
    assert_eq!(rules_for(&result, "required-empty").len(), 1);
}

#[test]
fn toml_project_config_is_applied() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        "envpilot.toml",
        r#"
required = ["REQUIRED_KEY"]
ignore = ["missing-example"]
exclude = ["ignored"]

[types]
CALLBACK = "url"

[severity]
invalid-format = "warning"
"#,
    );
    write(root, ".env.example", "CALLBACK=https://example.com\n");
    write(root, ".env.local", "CALLBACK=not-a-url\n");
    write(
        root,
        "src/a.ts",
        "console.log(process.env.CALLBACK, process.env.IGNORED_FILE_VAR);\n",
    );
    write(
        root,
        "ignored/b.ts",
        "console.log(process.env.IGNORED_CODE_VAR);\n",
    );

    let result = analyze_project(root);

    let invalid = rules_for(&result, "invalid-format");
    assert_eq!(invalid.len(), 1, "{:?}", result.findings);
    assert_eq!(invalid[0].variable.as_deref(), Some("CALLBACK"));
    assert_eq!(invalid[0].severity, Severity::Warning);
    assert_eq!(invalid[0].file.as_deref(), Some(".env.local"));

    // `ignore = ["missing-example"]` suppresses the rule globally.
    assert!(rules_for(&result, "missing-example").is_empty());
    // Excluded directories are not scanned for code reads.
    assert!(
        !result
            .variables
            .iter()
            .any(|v| v.name == "IGNORED_CODE_VAR")
    );
    assert!(
        result
            .variables
            .iter()
            .any(|v| v.name == "IGNORED_FILE_VAR")
    );
    // `required` from TOML works.
    let required = rules_for(&result, "missing-required");
    assert_eq!(required.len(), 1);
    assert_eq!(required[0].variable.as_deref(), Some("REQUIRED_KEY"));
}

#[test]
fn optional_reads_and_code_type_hints_are_used() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "COUNT=not-a-number\nDEBUG=maybe\nOPTIONAL_DECLARED=\n",
    );
    write(root, ".env.local", "COUNT=5\nDEBUG=true\n");
    write(
        root,
        "src/app.ts",
        r#"
        const count = Number(process.env.COUNT);
        const debug = Boolean(process.env.DEBUG);
        const optionalOnly = process.env.OPTIONAL_FLAG ?? "off";
        const optionalDeclared = process.env.OPTIONAL_DECLARED || "fallback";
        const requiredVar = process.env.REQUIRED_VAR;
        "#,
    );

    let result = analyze_project(root);

    let count = result.variables.iter().find(|v| v.name == "COUNT").unwrap();
    assert_eq!(count.value_type, Some(envpilot_core::model::ValueType::Int));
    assert_eq!(count.type_source.as_deref(), Some("code"));
    let debug = result.variables.iter().find(|v| v.name == "DEBUG").unwrap();
    assert_eq!(
        debug.value_type,
        Some(envpilot_core::model::ValueType::Bool)
    );
    assert_eq!(debug.type_source.as_deref(), Some("code"));

    // The code-derived types make bad example values errors.
    let invalid: Vec<&str> = rules_for(&result, "invalid-format")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(invalid.contains(&"COUNT"), "{:?}", result.findings);
    assert!(invalid.contains(&"DEBUG"), "{:?}", result.findings);

    // Optional-only reads do not demand declarations or local values.
    let missing_example: Vec<&str> = rules_for(&result, "missing-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(missing_example, vec!["REQUIRED_VAR"]);
    let missing_local: Vec<&str> = rules_for(&result, "missing-local")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(
        !missing_local.contains(&"OPTIONAL_DECLARED"),
        "{:?}",
        missing_local
    );
}

#[test]
fn polyglot_sources_dockerfile_gitlab_include_and_workflow_call() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "PY_PORT=3000\nRS_PORT=4000\nPY_OPT=value\n",
    );
    write(
        root,
        "app.py",
        "import os\nport = int(os.environ['PY_PORT'])\nopt = os.getenv('PY_OPT', 'x')\n",
    );
    write(
        root,
        "main.go",
        "package main\nimport \"os\"\nfunc main() { v := os.Getenv(\"GO_VAR\"); x, _ := os.LookupEnv(\"GO_OPT\"); _, _ = v, x }\n",
    );
    write(
        root,
        "main.rs",
        "fn main() {\n  let p: u16 = std::env::var(\"RS_PORT\").unwrap().parse::<u16>().unwrap();\n  let o = std::env::var(\"RS_OPT\").unwrap_or_default();\n  let _ = (p, o);\n}\n",
    );
    write(
        root,
        "Program.cs",
        "class P { static void Main() { var a = int.Parse(Environment.GetEnvironmentVariable(\"CS_PORT\")); var b = Environment.GetEnvironmentVariable(\"CS_OPT\") ?? \"x\"; } }\n",
    );
    write(
        root,
        "Dockerfile",
        "ARG NODE_VERSION=22\nENV DOCKER_FLAG=true\nENV API_BASE=https://api.example.com\n",
    );
    write(
        root,
        ".gitlab-ci.yml",
        "include:\n  - local: ci/test.yml\nvariables:\n  GL_ROOT: \"1\"\ntest:\n  script:\n    - echo \"$GL_ROOT $GL_INCLUDED\"\n",
    );
    write(
        root,
        "ci/test.yml",
        "variables:\n  GL_INCLUDED: \"included\"\n",
    );
    write(
        root,
        ".github/workflows/reusable.yml",
        "name: Reusable\non:\n  workflow_call:\n    secrets:\n      WF_SECRET:\n        required: true\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \"${{ secrets.WF_SECRET }}\"\n",
    );

    let result = analyze_project(root);

    let find = |name: &str| result.variables.iter().find(|v| v.name == name);

    // Python read + code-derived int type (name-derived type would be unknown).
    let py_port = find("PY_PORT").expect("python read");
    assert!(py_port.presence.code);
    assert_eq!(
        py_port.value_type,
        Some(envpilot_core::model::ValueType::Port)
    );
    assert_eq!(py_port.type_source.as_deref(), Some("code"));
    assert!(
        py_port
            .reads
            .iter()
            .any(|r| r.source == "python:os.environ")
    );
    assert!(find("PY_OPT").is_some_and(|v| v.presence.code));
    // Go, Rust, C# reads.
    assert!(find("GO_VAR").is_some_and(|v| v.presence.code));
    assert!(find("GO_OPT").is_some_and(|v| v.presence.code));
    let rs_port = find("RS_PORT").expect("rust read");
    assert!(rs_port.presence.code);
    assert_eq!(rs_port.type_source.as_deref(), Some("code"));
    assert!(find("RS_OPT").is_some_and(|v| v.presence.code));
    let cs_port = find("CS_PORT").expect("csharp read");
    assert_eq!(cs_port.type_source.as_deref(), Some("code"));
    assert!(find("CS_OPT").is_some_and(|v| v.presence.code));
    // Optional reads from Python/Go/Rust/C# are not reported as missing from .env.example.
    let missing_example: Vec<&str> = rules_for(&result, "missing-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    for optional in ["PY_OPT", "GO_OPT", "RS_OPT", "CS_OPT"] {
        assert!(
            !missing_example.contains(&optional),
            "{optional} flagged: {missing_example:?}"
        );
    }

    // Dockerfile declarations and presence.
    let docker_flag = find("DOCKER_FLAG").expect("dockerfile ENV");
    assert!(docker_flag.presence.dockerfile);
    assert_eq!(docker_flag.occurrences[0].source, "dockerfile");
    assert_eq!(docker_flag.occurrences[0].value.as_deref(), Some("true"));
    assert!(find("NODE_VERSION").is_some_and(|v| v.presence.dockerfile));
    assert!(
        result
            .files
            .iter()
            .any(|f| f.path == "Dockerfile" && f.kind == "dockerfile")
    );

    // GitLab include is followed and its variables are seen as CI declarations.
    assert!(
        result
            .files
            .iter()
            .any(|f| f.path == "ci/test.yml" && f.kind == "gitlab-ci")
    );
    let gl_included = find("GL_INCLUDED").expect("included gitlab variable");
    assert!(gl_included.presence.ci);
    assert!(
        gl_included
            .occurrences
            .iter()
            .any(|o| o.source == "gitlab" && o.file == "ci/test.yml")
    );

    // GitHub workflow_call secrets count as provided by CI.
    let wf = find("WF_SECRET").expect("workflow_call secret");
    assert!(wf.presence.ci);
    assert!(
        wf.occurrences
            .iter()
            .any(|o| o.source == "github" && o.service.as_deref() == Some("workflow_call"))
    );
}

#[test]
fn public_prefixed_secrets_are_reported() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "VITE_API_SECRET=your_secret_here\nNEXT_PUBLIC_API_URL=https://example.com\n",
    );
    write(
        root,
        "src/config.ts",
        "export const secret = import.meta.env.VITE_API_SECRET; export const url = import.meta.env.NEXT_PUBLIC_API_URL;\n",
    );
    let result = analyze_project(root);
    let public: Vec<&str> = rules_for(&result, "public-secret")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(public, vec!["VITE_API_SECRET"]);
    assert_eq!(
        rules_for(&result, "public-secret")[0].severity,
        Severity::Error
    );
}

#[test]
fn workspace_root_discovers_nested_projects_and_compose() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        "gateway/identity/.env.example",
        "IDENTITY_PORT=3000\nSHARED_TOKEN=placeholder\nUNUSED_IDENTITY=\n",
    );
    write(
        root,
        "gateway/identity/.env.local",
        "IDENTITY_PORT=3000\nSHARED_TOKEN=local\n",
    );
    write(
        root,
        "gateway/identity/src/index.ts",
        "console.log(process.env.IDENTITY_PORT);\n",
    );
    write(
        root,
        "management/.env.example",
        "ApplyMigrations=false\nBooking__Url=http://booking\nUNUSED_MANAGEMENT=\n",
    );
    write(
        root,
        "management/.env.local",
        "ApplyMigrations=false\nBooking__Url=http://booking\n",
    );
    write(
        root,
        "management/Program.cs",
        r#"var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection("Booking"));
var apply = builder.Configuration.GetValue<bool>("ApplyMigrations");
var smtp = builder.Configuration["Email:SmtpHost"];
"#,
    );
    write(
        root,
        "infrastructure/docker-compose.yml",
        r#"services:
  identity:
    environment:
      - SHARED_TOKEN=${SHARED_TOKEN}
      - COMPOSE_ONLY=service
"#,
    );
    write(root, "infrastructure/.env.shared", "COMPOSE_ONLY=service\n");

    let result = analyze_project(root);
    let kinds: Vec<(&str, &str)> = result
        .files
        .iter()
        .map(|f| (f.path.as_str(), f.kind.as_str()))
        .collect();
    assert!(
        kinds.contains(&("gateway/identity/.env.example", "dotenv-example")),
        "{kinds:?}"
    );
    assert!(kinds.contains(&("management/.env.example", "dotenv-example")));
    assert!(kinds.contains(&("infrastructure/docker-compose.yml", "compose")));

    // Nested compose interpolation links SHARED_TOKEN to the identity service.
    let shared = result
        .variables
        .iter()
        .find(|v| v.name == "SHARED_TOKEN")
        .unwrap();
    assert!(shared.presence.example);
    assert!(shared.presence.compose);
    let unused: Vec<&str> = rules_for(&result, "unused-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(unused, vec!["UNUSED_IDENTITY", "UNUSED_MANAGEMENT"]);

    // Missing example key in Program.cs maps to management's own example file.
    let missing = rules_for(&result, "missing-example");
    let email = missing
        .iter()
        .find(|f| f.variable.as_deref() == Some("Email__SmtpHost"))
        .expect("missing Email__SmtpHost");
    let fix_id = email.fix_id.as_deref().expect("missing-example fix");
    let fix = result
        .fixes
        .iter()
        .find(|f| f.id == fix_id)
        .expect("fix attached");
    assert_eq!(fix.file, "management/.env.example");
    assert_eq!(
        fix.title,
        "Add `Email__SmtpHost` to management/.env.example"
    );

    let identity_before = fs::read_to_string(root.join("gateway/identity/.env.example")).unwrap();
    let outcome = apply_fixes(root, &result, &[fix_id.to_string()], true);
    assert!(outcome.errors.is_empty(), "{:?}", outcome.errors);
    assert_eq!(
        fs::read_to_string(root.join("gateway/identity/.env.example")).unwrap(),
        identity_before
    );
    let management = fs::read_to_string(root.join("management/.env.example")).unwrap();
    assert!(management.contains("Email__SmtpHost=\n"));
    assert!(management.contains("UNUSED_MANAGEMENT="));
}

#[test]
fn commented_example_alternatives_are_not_missing_or_unused() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "PORT=3000\n# ConnectionStrings__Postgres=Host=localhost;Database=app\n#SENTRY_DSN=\n",
    );
    write(
        root,
        "Program.cs",
        r#"var builder = WebApplication.CreateBuilder(args);
var cs = builder.Configuration.GetConnectionString("Postgres");
var port = builder.Configuration["PORT"];
"#,
    );
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "missing-example").is_empty(),
        "{:?}",
        result.findings
    );
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
    let cs = result
        .variables
        .iter()
        .find(|v| v.name == "ConnectionStrings__Postgres")
        .unwrap();
    assert!(cs.presence.example);
    assert!(cs.presence.code);
}

#[test]
fn compose_default_values_do_not_require_local_variables() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "PORT=3000\nOPTIONAL_FLAG=1\n");
    write(root, ".env.local", "PORT=3000\n");
    write(root, "src/app.ts", "console.log(process.env.PORT);\n");
    write(
        root,
        "compose.yaml",
        "services:\n  api:\n    environment:\n      OPTIONAL_FLAG: ${OPTIONAL_FLAG:-default}\n",
    );
    let result = analyze_project(root);
    let missing_local: Vec<&str> = rules_for(&result, "missing-local")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(
        !missing_local.contains(&"OPTIONAL_FLAG"),
        "{missing_local:?}"
    );
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
}

#[test]
fn aspnet_configuration_constants_appsettings_framework_and_library_vars() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "Booking__Window=30\nMenu__Currency=USD\nEmail__SmtpHost=smtp.example.com\nConnectionStrings__Postgres=Host=localhost\nASPNETCORE_ENVIRONMENT=Development\nLogging__LogLevel__Default=Information\nMEDIATR_LICENSE_KEY=license-placeholder\n",
    );
    write(
        root,
        "management/management.csproj",
        "<Project><ItemGroup><PackageReference Include=\"MediatR\" Version=\"12.0.0\" /></ItemGroup></Project>",
    );
    write(
        root,
        "management/appsettings.json",
        r#"{"ApplyMigrations": false, "Booking": {"Window": 30}}"#,
    );
    write(
        root,
        "management/BookingOptions.cs",
        "public class BookingOptions { public const string SectionName = \"Booking\"; public int Window { get; set; } }\n",
    );
    write(
        root,
        "management/Program.cs",
        r#"var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection(BookingOptions.SectionName));
var apply = builder.Configuration.GetValue<bool>("ApplyMigrations");
var menu = builder.Configuration.GetSection("Menu");
var email = builder.Configuration["Email:SmtpHost"];
var conn = builder.Configuration.GetConnectionString("Postgres");
"#,
    );
    let result = analyze_project(root);
    let unused: Vec<&str> = rules_for(&result, "unused-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(unused.is_empty(), "{unused:?}");
    assert!(
        rules_for(&result, "missing-example").is_empty(),
        "{:?}",
        result.findings
    );
    let apply = result
        .variables
        .iter()
        .find(|v| v.name == "ApplyMigrations")
        .unwrap();
    assert!(apply.presence.code);
    assert_eq!(
        apply.value_type,
        Some(envpilot_core::model::ValueType::Bool)
    );
    let window = result
        .variables
        .iter()
        .find(|v| v.name == "Booking__Window")
        .unwrap();
    assert!(window.presence.code);
    assert_eq!(
        window.value_type,
        Some(envpilot_core::model::ValueType::Int)
    );
    let license = result
        .variables
        .iter()
        .find(|v| v.name == "MEDIATR_LICENSE_KEY")
        .unwrap();
    assert!(license.presence.code);
}

#[test]
fn unresolved_csharp_config_sections_suppress_unused() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "UNKNOWN_SECTION_KEY=1\n");
    write(
        root,
        "Program.cs",
        "var s = builder.Configuration.GetSection(GetName());\n",
    );
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
}

#[test]
fn unit_only_ci_does_not_require_runtime_variables() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "PORT=3000\nDB_PASSWORD=secret-placeholder\n",
    );
    write(
        root,
        "src/app.ts",
        "console.log(process.env.PORT, process.env.DB_PASSWORD);\n",
    );
    let workflow = |body: &str| {
        format!(
            "name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: {body}\n"
        )
    };
    write(root, ".github/workflows/ci.yml", &workflow("bun test"));
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "missing-ci").is_empty(),
        "{:?}",
        result.findings
    );

    // Unit-only CI can still require selected variables explicitly.
    write(root, "envpilot.toml", "ci_required = [\"DB_PASSWORD\"]\n");
    let result = analyze_project(root);
    let vars: Vec<&str> = rules_for(&result, "missing-ci")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(vars, vec!["DB_PASSWORD"]);

    // Runtime/integration workflows fall back to checking required code reads.
    write(root, "envpilot.toml", "");
    write(
        root,
        ".github/workflows/ci.yml",
        &workflow("docker compose up -d && bun test"),
    );
    let result = analyze_project(root);
    let mut vars: Vec<&str> = rules_for(&result, "missing-ci")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    vars.sort();
    assert_eq!(vars, vec!["DB_PASSWORD", "PORT"]);
}

#[test]
fn workspace_projects_compose_paths_and_aliases() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("workspace");
    fs::create_dir_all(&root).unwrap();
    write(
        &root,
        "envpilot.toml",
        r#"
projects = ["service"]
compose = ["../infrastructure/docker-compose.yml"]
local_optional = ["OPTIONAL_LOCAL"]
extra_variables = ["CUSTOM_LIB_KEY"]

[section_aliases]
Settings = "Booking"

[variable_aliases]
DB_URL = "DATABASE_URL"
"#,
    );
    write(
        &root,
        "service/.env.example",
        "PORT=3000\nOPTIONAL_LOCAL=1\nCUSTOM_LIB_KEY=1\nBooking__Window=30\nDATABASE_URL=postgres://localhost/app\n",
    );
    write(
        &root,
        "service/.env.local",
        "PORT=3000\nBooking__Window=30\nDATABASE_URL=postgres://localhost/app\n",
    );
    write(&root, ".gitignore", ".env.local\n");
    write(
        &root,
        "service/src/app.ts",
        "console.log(process.env.PORT, process.env.DB_URL, process.env.OPTIONAL_LOCAL);\n",
    );
    write(
        &root,
        "service/Program.cs",
        "var s = builder.Configuration.GetSection(\"Settings\");\n",
    );
    write(&root, "unlisted/.env.example", "UNLISTED_VAR=1\n");
    write(
        dir.path(),
        "infrastructure/docker-compose.yml",
        "services:\n  app:\n    environment:\n      PORT: 3000\n",
    );

    let result = analyze_project(&root);
    let files: Vec<&str> = result.files.iter().map(|f| f.path.as_str()).collect();
    assert!(files.contains(&"service/.env.example"), "{files:?}");
    assert!(
        files.contains(&"../infrastructure/docker-compose.yml"),
        "{files:?}"
    );
    assert!(!files.contains(&"unlisted/.env.example"), "{files:?}");

    let names: Vec<&str> = result.variables.iter().map(|v| v.name.as_str()).collect();
    assert!(names.contains(&"DATABASE_URL"), "{names:?}");
    assert!(!names.contains(&"DB_URL"), "{names:?}");
    assert!(
        rules_for(&result, "unused-example").is_empty(),
        "{:?}",
        result.findings
    );
    assert!(
        rules_for(&result, "missing-example").is_empty(),
        "{:?}",
        result.findings
    );
    assert!(
        rules_for(&result, "missing-local").is_empty(),
        "{:?}",
        result.findings
    );
    let port = result.variables.iter().find(|v| v.name == "PORT").unwrap();
    assert!(port.presence.compose);
}

#[test]
fn missing_ci_considers_commands_test_mode_and_runner_variables() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "NODE_ENV=development\nDB_PASSWORD=placeholder\nTEST_ONLY=1\nAPI_TOKEN=placeholder\n",
    );
    write(
        root,
        "src/app.ts",
        "console.log(process.env.NODE_ENV, process.env.DB_PASSWORD, process.env.API_TOKEN);\n",
    );
    write(
        root,
        "tests/app.test.ts",
        "console.log(process.env.TEST_ONLY);\n",
    );
    write(
        root,
        ".github/workflows/ci.yml",
        r#"name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: bun test
      - run: |
          API_TOKEN=ci-token docker compose up -d
"#,
    );
    let result = analyze_project(root);
    let vars: Vec<&str> = rules_for(&result, "missing-ci")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    // NODE_ENV is managed by the test runner, TEST_ONLY is read only in tests,
    // API_TOKEN is provided inline by a workflow command.
    assert_eq!(vars, vec!["DB_PASSWORD"]);

    write(
        root,
        "envpilot.toml",
        "ignore = [\"missing-ci:DB_PASSWORD\"]\n",
    );
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "missing-ci").is_empty(),
        "{:?}",
        result.findings
    );
}

#[test]
fn validates_custom_regex_and_range_types_from_config() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "SLUG=good-slug\nWORKERS=5\n");
    write(
        root,
        "envpilot.toml",
        "[types]\nSLUG = { regex = \"^[a-z0-9-]+$\" }\nWORKERS = { min = 1, max = 32 }\n",
    );
    let result = analyze_project(root);
    assert!(
        !rules_for(&result, "invalid-format")
            .iter()
            .any(|f| f.variable.as_deref() == Some("SLUG"))
    );
    assert!(
        !rules_for(&result, "invalid-format")
            .iter()
            .any(|f| f.variable.as_deref() == Some("WORKERS"))
    );

    write(root, ".env.example", "SLUG=BAD SLUG\nWORKERS=99\n");
    let result = analyze_project(root);
    let invalid: Vec<&str> = rules_for(&result, "invalid-format")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(invalid, vec!["SLUG", "WORKERS"]);
}

#[test]
fn unknown_config_keys_report_config_error() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "API_URL=https://example.com\n");
    write(root, "envpilot.toml", "requred = [\"API_URL\"]\n");
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "config-error")
            .iter()
            .any(|f| f.message.contains("requred")),
        "{:?}",
        result.findings
    );
}

#[test]
fn scans_php_and_ruby_environment_reads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "APP_KEY=\nDB_HOST=\nAPI_URL=\nPORT=\nDEBUG=\n",
    );
    write(
        root,
        "app.php",
        "<?php\nenv('APP_KEY');\nenv('DB_HOST', 'localhost');\n$_ENV['API_URL'];\ngetenv('DEBUG');\n",
    );
    write(
        root,
        "config.rb",
        "key = ENV[\"APP_KEY\"]\nopt = ENV.fetch(\"PORT\", \"3000\")\n",
    );
    let result = analyze_project(root);
    let unused: Vec<&str> = rules_for(&result, "unused-example")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert!(unused.is_empty(), "{unused:?}");
    let report = result
        .variables
        .iter()
        .find(|v| v.name == "DB_HOST")
        .unwrap();
    assert!(report.reads.iter().any(|r| r.source == "php:env"));
    let ruby = result
        .variables
        .iter()
        .find(|v| v.name == "APP_KEY")
        .unwrap();
    assert!(ruby.reads.iter().any(|r| r.source == "ruby:ENV"));
}

#[test]
fn scans_java_and_kotlin_spring_reads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "DB_URL=\nPORT=\nWORKERS=\n");
    write(
        root,
        "src/App.java",
        "class App {\n  @Value(\"${DB_URL}\") String db;\n  @Value(\"${PORT:3000}\") int port;\n  int w = Integer.parseInt(System.getenv(\"WORKERS\"));\n}\n",
    );
    write(
        root,
        "src/Config.kt",
        "val host = System.getenv(\"HOST\") ?: \"localhost\"\n",
    );
    let result = analyze_project(root);
    let names: Vec<&str> = result.variables.iter().map(|v| v.name.as_str()).collect();
    assert!(names.contains(&"DB_URL"));
    assert!(names.contains(&"PORT"));
    assert!(names.contains(&"WORKERS"));
    assert!(names.contains(&"HOST"));
    let db = result
        .variables
        .iter()
        .find(|v| v.name == "DB_URL")
        .unwrap();
    assert!(db.reads.iter().any(|r| r.source == "spring:@Value"));
    let workers = result
        .variables
        .iter()
        .find(|v| v.name == "WORKERS")
        .unwrap();
    assert_eq!(
        workers.value_type,
        Some(envpilot_core::model::ValueType::Int)
    );
}

#[test]
fn scans_kubernetes_workload_env_declarations() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "DATABASE_URL=postgres://localhost/app\nAPI_TOKEN=\n",
    );
    write(
        root,
        "k8s/deploy.yaml",
        r#"apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    spec:
      containers:
        - name: app
          env:
            - name: DATABASE_URL
              value: postgres://db/app
            - name: API_TOKEN
              valueFrom:
                secretKeyRef:
                  name: app-secrets
                  key: token
"#,
    );
    let result = analyze_project(root);
    assert!(rules_for(&result, "unused-example").is_empty());
    let db = result
        .variables
        .iter()
        .find(|v| v.name == "DATABASE_URL")
        .unwrap();
    assert!(db.presence.kubernetes);
    let token = result
        .variables
        .iter()
        .find(|v| v.name == "API_TOKEN")
        .unwrap();
    let k8s = token
        .occurrences
        .iter()
        .find(|o| o.source == "kubernetes")
        .unwrap();
    assert_eq!(k8s.value_state, "reference");
    assert!(
        result
            .files
            .iter()
            .any(|f| f.path == "k8s/deploy.yaml" && f.kind == "kubernetes")
    );
}

#[test]
fn secret_manager_references_are_not_flagged_or_masked() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "DB_PASSWORD=op://vault/db/password\n");
    write(root, ".env.local", "DB_PASSWORD=op://vault/db/password\n");
    write(
        root,
        "src/app.ts",
        "console.log(process.env.DB_PASSWORD);\n",
    );
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "secret-committed").is_empty(),
        "{:?}",
        result.findings
    );
    assert!(rules_for(&result, "weak-default").is_empty());
    let db = result
        .variables
        .iter()
        .find(|v| v.name == "DB_PASSWORD")
        .unwrap();
    let example = db
        .occurrences
        .iter()
        .find(|o| o.source == "example")
        .unwrap();
    assert_eq!(example.value_state, "reference");
    assert_eq!(example.value.as_deref(), Some("op://vault/db/password"));
    assert!(!example.secret);
}

#[test]
fn scans_sveltekit_env_imports() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "DATABASE_URL=\nSECRET_TOKEN=\n");
    write(
        root,
        "src/routes/+page.server.ts",
        "import { DATABASE_URL } from '$env/static/private';\nimport { env } from '$env/dynamic/private';\nconsole.log(DATABASE_URL, env.SECRET_TOKEN);\n",
    );
    let result = analyze_project(root);
    assert!(rules_for(&result, "unused-example").is_empty());
    let token = result
        .variables
        .iter()
        .find(|v| v.name == "SECRET_TOKEN")
        .unwrap();
    assert!(
        token
            .reads
            .iter()
            .any(|r| r.source == "sveltekit:dynamic/private")
    );
}
