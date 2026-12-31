mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;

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
