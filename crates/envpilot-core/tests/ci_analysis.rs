mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;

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
