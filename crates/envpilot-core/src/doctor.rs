//! Project and environment diagnostics for `envpilot doctor` and the TUI.

use crate::config::Config;
use crate::model::PROTOCOL_VERSION;
use crate::scanner::{self, GitInfo};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorCheck {
    pub id: String,
    pub label: String,
    /// `ok`, `info`, `warning` or `error`.
    pub status: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorResult {
    pub root: String,
    pub engine_version: String,
    pub protocol_version: u32,
    pub ok: bool,
    pub checks: Vec<DoctorCheck>,
}

fn check(
    id: &str,
    label: &str,
    status: &str,
    message: impl Into<String>,
    hint: Option<&str>,
) -> DoctorCheck {
    DoctorCheck {
        id: id.to_string(),
        label: label.to_string(),
        status: status.to_string(),
        message: message.into(),
        hint: hint.map(|h| h.to_string()),
    }
}

pub fn run_doctor(root: &Path) -> Result<DoctorResult, String> {
    let root = root
        .canonicalize()
        .map_err(|e| format!("cannot resolve project root {}: {e}", root.display()))?;
    if !root.is_dir() {
        return Err(format!(
            "project root is not a directory: {}",
            root.display()
        ));
    }
    let mut checks = Vec::new();
    let engine_version = env!("CARGO_PKG_VERSION").to_string();
    checks.push(check(
        "engine",
        "Engine",
        "ok",
        format!("envpilot-engine v{engine_version} · protocol v{PROTOCOL_VERSION}"),
        None,
    ));

    let loaded_config = Config::load(&root);
    let cfg_for_sources = loaded_config
        .as_ref()
        .map(|loaded| loaded.config.clone())
        .unwrap_or_default();
    match loaded_config {
        Ok(loaded) => match loaded.source {
            Some(file) => checks.push(check(
                "config",
                "Project config",
                "ok",
                format!("using {file}"),
                None,
            )),
            None => checks.push(check(
                "config",
                "Project config",
                "info",
                "no envpilot.toml found; using defaults",
                Some("Run `envpilot init .` to create a project config"),
            )),
        },
        Err(err) => checks.push(check(
            "config",
            "Project config",
            "error",
            err.message,
            Some(&format!("Fix {} or remove it to use defaults", err.file)),
        )),
    }

    let git = GitInfo::discover(&root);
    if git.is_repo {
        checks.push(check("git", "Git", "ok", "repository detected", None));
    } else {
        checks.push(check(
            "git",
            "Git",
            "warning",
            "not a git repository",
            Some("`--changed-only` and git-aware secret checks fall back to .gitignore"),
        ));
    }

    let sources = scanner::discover_config_sources(&root, &cfg_for_sources);
    match &sources.example_path {
        Some(name) => checks.push(check(
            "example",
            ".env.example",
            "ok",
            format!("found {name}"),
            None,
        )),
        None => checks.push(check(
            "example",
            ".env.example",
            "warning",
            "no .env.example found",
            Some("Run `envpilot generate --write` to create it from code usage"),
        )),
    }
    if sources.local_paths.is_empty() {
        checks.push(check(
            "local",
            "Local env files",
            "warning",
            "no local env files found",
            Some("Copy the example to .env.local or run `envpilot sync --write`"),
        ));
    } else {
        let shown = sources
            .local_paths
            .iter()
            .take(3)
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        let extra = sources.local_paths.len().saturating_sub(3);
        let suffix = if extra > 0 {
            format!(" and {extra} more")
        } else {
            String::new()
        };
        let noun = if sources.local_paths.len() == 1 {
            "file"
        } else {
            "files"
        };
        checks.push(check(
            "local",
            "Local env files",
            "ok",
            format!("{} {noun}: {shown}{suffix}", sources.local_paths.len()),
            None,
        ));
    }

    let analysis = crate::analyze_project(&root);
    let summary = &analysis.summary;
    let status = if summary.errors > 0 {
        "error"
    } else if summary.warnings > 0 {
        "warning"
    } else {
        "ok"
    };
    let hint = if analysis.findings.is_empty() {
        None
    } else {
        Some("Run `envpilot check .` for details")
    };
    checks.push(check(
        "analysis",
        "Analysis",
        status,
        format!(
            "{} errors, {} warnings, {} infos · {} variables · {} files",
            summary.errors, summary.warnings, summary.infos, summary.variables, summary.files
        ),
        hint,
    ));
    if analysis.fixes.is_empty() {
        checks.push(check(
            "fixes",
            "Automatic fixes",
            "ok",
            "no automatic fixes available",
            None,
        ));
    } else {
        let noun = if analysis.fixes.len() == 1 {
            "fix"
        } else {
            "fixes"
        };
        checks.push(check(
            "fixes",
            "Automatic fixes",
            "info",
            format!("{} {noun} available", analysis.fixes.len()),
            Some("Run `envpilot fix .` or use the TUI bulk-fix action"),
        ));
    }

    let ok = checks.iter().all(|c| c.status != "error");
    Ok(DoctorResult {
        root: root.to_string_lossy().to_string(),
        engine_version,
        protocol_version: PROTOCOL_VERSION,
        ok,
        checks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_healthy_project_checks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".env.example"), "PORT=3000\n").unwrap();
        std::fs::write(root.join(".env.local"), "PORT=3000\n").unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/app.ts"), "console.log(process.env.PORT);\n").unwrap();

        let result = run_doctor(root).unwrap();
        let ids: Vec<&str> = result.checks.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "engine", "config", "git", "example", "local", "analysis", "fixes"
            ]
        );
        assert!(result.ok, "{:?}", result.checks);
        let analysis = result.checks.iter().find(|c| c.id == "analysis").unwrap();
        assert_eq!(analysis.status, "ok");
    }

    #[test]
    fn invalid_config_and_missing_files_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("envpilot.toml"), "required = [\n").unwrap();
        let result = run_doctor(root).unwrap();
        assert!(!result.ok);
        let config = result.checks.iter().find(|c| c.id == "config").unwrap();
        assert_eq!(config.status, "error");
        let example = result.checks.iter().find(|c| c.id == "example").unwrap();
        assert_eq!(example.status, "warning");
        let local = result.checks.iter().find(|c| c.id == "local").unwrap();
        assert_eq!(local.status, "warning");
    }
}
