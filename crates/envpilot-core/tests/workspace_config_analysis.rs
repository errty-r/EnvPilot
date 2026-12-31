mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;

fn write_service(
    root: &std::path::Path,
    dir: &str,
    config: &str,
    example: &str,
    local: &str,
    code: &str,
) {
    write(root, &format!("{dir}/envpilot.toml"), config);
    write(root, &format!("{dir}/.env.example"), example);
    write(root, &format!("{dir}/.env.local"), local);
    write(root, &format!("{dir}/src/app.ts"), code);
}

#[test]
fn workspace_applies_service_configs_per_project() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        "envpilot.toml",
        "projects = [\"service-a\", \"service-b\"]\n",
    );
    write(root, ".gitignore", "**/.env.local\n");

    write_service(
        root,
        "service-a",
        r#"
          ignore = ["unused-example:DB_*"]
          local_optional = ["OPTIONAL_URL"]
          [types]
          PORT = "string"
        "#,
        "PORT=3000\nDB_UNUSED_A=1\nOPTIONAL_URL=https://example.com\n",
        "PORT=not-a-port\n",
        "console.log(process.env.OPTIONAL_URL);\n",
    );
    write_service(
        root,
        "service-b",
        r#"
          [types]
          PORT = "port"
        "#,
        "PORT=3000\nDB_UNUSED_B=1\nOPTIONAL_URL=https://example.com\n",
        "PORT=not-a-port\n",
        "console.log(process.env.OPTIONAL_URL);\n",
    );

    let result = analyze_project(root);

    let unused: Vec<(&str, Option<&str>, Option<&str>)> = rules_for(&result, "unused-example")
        .iter()
        .map(|f| {
            (
                f.variable.as_deref().unwrap_or(""),
                f.project.as_deref(),
                f.config_source.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        unused,
        vec![(
            "DB_UNUSED_B",
            Some("service-b"),
            Some("service-b/envpilot.toml")
        )]
    );

    let invalid: Vec<(&str, Option<&str>)> = rules_for(&result, "invalid-format")
        .iter()
        .map(|f| (f.variable.as_deref().unwrap_or(""), f.project.as_deref()))
        .collect();
    assert_eq!(invalid, vec![("PORT", Some("service-b"))]);

    let missing_local: Vec<Option<&str>> = rules_for(&result, "missing-local")
        .iter()
        .map(|f| f.project.as_deref())
        .collect();
    assert!(missing_local.contains(&Some("service-b")));
    assert!(
        !rules_for(&result, "missing-local")
            .iter()
            .any(|f| f.project.as_deref() == Some("service-a")
                && f.variable.as_deref() == Some("OPTIONAL_URL"))
    );

    let port_reports: Vec<(&str, Option<&str>)> = result
        .variables
        .iter()
        .filter(|v| v.name == "PORT")
        .map(|v| (v.type_source.as_deref().unwrap_or(""), v.project.as_deref()))
        .collect();
    assert!(port_reports.contains(&("config", Some("service-a"))));
    assert!(port_reports.contains(&("config", Some("service-b"))));
}

#[test]
fn running_from_service_uses_only_its_config() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(
        root,
        "envpilot.toml",
        "projects = [\"service-a\", \"service-b\"]\n",
    );
    write_service(
        root,
        "service-a",
        r#"
          [types]
          PORT = "string"
        "#,
        "PORT=not-a-port\n",
        "PORT=not-a-port\n",
        "console.log(process.env.PORT);\n",
    );
    write_service(
        root,
        "service-b",
        r#"
          [types]
          PORT = "port"
        "#,
        "PORT=not-a-port\n",
        "PORT=not-a-port\n",
        "console.log(process.env.PORT);\n",
    );

    let result = analyze_project(&root.join("service-a"));
    assert!(rules_for(&result, "invalid-format").is_empty());
    assert!(result.findings.iter().all(|f| f.project.is_none()));
    assert!(
        result
            .findings
            .iter()
            .all(|f| f.config_source.as_deref() == Some("envpilot.toml"))
    );
    assert!(result.variables.iter().all(|v| v.project.is_none()));
}

#[test]
fn service_compose_env_file_and_compose_dir_dotenv_are_linked() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "envpilot.toml", "projects = [\"service-a\"]\n");
    write(
        root,
        "service-a/envpilot.toml",
        "compose = [\"../infra/docker-compose.yml\"]\noptional_compose = [\"../missing/compose.yml\"]\n",
    );
    write(
        root,
        "service-a/.env.example",
        "ENV_FILE_KEY=\nFROM_DOTENV=\n",
    );
    write(
        root,
        "infra/docker-compose.yml",
        r#"
services:
  api:
    env_file:
      - .env.common
    environment:
      FROM_DOTENV: ${FROM_DOTENV}
"#,
    );
    write(root, "infra/.env.common", "ENV_FILE_KEY=from-env-file\n");
    write(root, "infra/.env", "FROM_DOTENV=from-compose-dotenv\n");

    let result = analyze_project(root);
    assert!(
        rules_for(&result, "compose-unset").is_empty(),
        "{:?}",
        result.findings
    );
    assert!(rules_for(&result, "unused-example").is_empty());
    let env_file = result
        .variables
        .iter()
        .find(|v| v.name == "ENV_FILE_KEY")
        .unwrap();
    assert!(env_file.presence.compose);
    assert!(
        env_file
            .occurrences
            .iter()
            .any(|o| o.file == "infra/.env.common" && o.source == "compose")
    );
    let from_dotenv = result
        .variables
        .iter()
        .find(|v| v.name == "FROM_DOTENV")
        .unwrap();
    assert!(from_dotenv.presence.local);
    assert!(
        result
            .files
            .iter()
            .any(|f| f.path == "infra/docker-compose.yml")
    );
    assert!(result.files.iter().any(|f| f.path == "infra/.env"));
}
