mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;
use envpilot_core::fix::apply_fixes;
use std::fs;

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
