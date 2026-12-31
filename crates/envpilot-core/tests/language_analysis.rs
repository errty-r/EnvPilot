mod common;

use common::{rules_for, write};
use envpilot_core::analyze_project;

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
