mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;
use envpilot_core::fix::apply_fixes;
use envpilot_core::model::Severity;
use std::fs;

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
