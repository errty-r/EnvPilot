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
    assert!(result.fixes.len() >= 3, "{:?}", result.fixes);
    let outcome = apply_fixes(root, &result, &fix_ids, true);
    assert!(outcome.errors.is_empty(), "{:?}", outcome.errors);
    assert!(outcome.applied >= 3);
    assert!(outcome.backup_dir.is_some());

    let example = fs::read_to_string(root.join(".env.example")).unwrap();
    assert!(example.contains("MISSING_VAR=\n"), "{example}");
    assert!(!example.contains("UNUSED_KEY"), "{example}");
    let local = fs::read_to_string(root.join(".env.local")).unwrap();
    assert!(local.contains("NODE_ENV=development\n"), "{local}");
    assert!(!local.contains("UNUSED_KEY"), "{local}");

    // Re-analysis after applying fixes: the fixed findings are gone.
    let after = analyze_project(root);
    assert!(rules_for(&after, "unused-example").is_empty());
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
