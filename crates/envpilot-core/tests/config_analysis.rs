mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;
use envpilot_core::model::Severity;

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
fn validates_extended_types_from_config() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        ".env.example",
        "TIMEOUT=15m\nID=123e4567-e89b-12d3-a456-426614174000\nALLOWED=a,b\nPAYLOAD={\"ok\":true}\nNAME=ab\n",
    );
    write(
        root,
        "envpilot.toml",
        r#"
[types]
TIMEOUT = "duration"
ID = "uuid"
ALLOWED = "csv"
PAYLOAD = "json"
NAME = { minLength = 2, maxLength = 5 }
"#,
    );
    let result = analyze_project(root);
    assert!(
        rules_for(&result, "invalid-format").is_empty(),
        "{:?}",
        result.findings
    );
    write(
        root,
        ".env.example",
        "TIMEOUT=forever\nID=nope\nALLOWED=a,,b\nPAYLOAD={bad}\nNAME=toolong\n",
    );
    let result = analyze_project(root);
    let invalid: Vec<&str> = rules_for(&result, "invalid-format")
        .iter()
        .filter_map(|f| f.variable.as_deref())
        .collect();
    assert_eq!(invalid, vec!["TIMEOUT", "ID", "ALLOWED", "PAYLOAD", "NAME"]);
}
