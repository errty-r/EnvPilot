use super::{CiScan, collect_scalars};
use crate::sources::{Origin, RawDecl, SourceError};
use crate::yaml::{self, YKind, YNode};
use regex::Regex;
use std::sync::OnceLock;

fn gitlab_vars_map(node: &YNode, file: &str, out: &mut Vec<RawDecl>) {
    let Some(map) = node.as_map() else { return };
    for (key, value) in map {
        let val = match &value.kind {
            YKind::Scalar(s) => Some(s.clone()),
            // GitLab allows `KEY: { value: "...", description: "..." }`.
            YKind::Map(_) => value
                .get("value")
                .and_then(|v| v.scalar())
                .map(|s| s.to_string()),
            _ => None,
        };
        out.push(RawDecl {
            var: key.name.clone(),
            file: file.to_string(),
            line: key.line,
            column: key.col,
            origin: Origin::Gitlab,
            value: val,
            reference: false,
            service: None,
        });
    }
}

fn gitlab_var_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)").unwrap())
}

const GITLAB_RESERVED: &[&str] = &[
    "variables",
    "stages",
    "include",
    "workflow",
    "default",
    "image",
    "services",
    "before_script",
    "after_script",
    "cache",
    "spec",
];

/// Scans a `.gitlab-ci.yml` file. `file` is relative to the project root.
pub fn scan_gitlab(file: &str, content: &str) -> CiScan {
    let mut scan = CiScan::default();
    let root = match yaml::parse(content) {
        Ok(Some(root)) => root,
        Ok(None) => return scan,
        Err(err) => {
            scan.errors.push(SourceError {
                file: file.to_string(),
                line: err.line,
                column: err.col,
                message: err.message,
            });
            return scan;
        }
    };

    let Some(root_map) = root.as_map() else {
        return scan;
    };
    for (key, value) in root_map {
        if key.name == "variables" {
            gitlab_vars_map(value, file, &mut scan.decls);
            continue;
        }
        if GITLAB_RESERVED.contains(&key.name.as_str()) {
            continue;
        }
        // Top-level maps that look like jobs contribute their `variables:` block.
        if value.as_map().is_some() {
            if let Some(vars) = value.get("variables") {
                gitlab_vars_map(vars, file, &mut scan.decls);
            }
        }
    }

    let mut scalars = Vec::new();
    collect_scalars(&root, &mut scalars);
    for node in scalars {
        let Some(text) = node.scalar() else { continue };
        if !text.contains('$') {
            continue;
        }
        let bytes = text.as_bytes();
        for cap in gitlab_var_re().captures_iter(text) {
            let m = cap.get(0).unwrap();
            let name = &cap[1];
            if matches!(name, "CI" | "GITLAB_CI") || name.starts_with("CI_") {
                continue;
            }
            // Ignore escaped `\$VAR` and `$$VAR`.
            if m.start() > 0 && matches!(bytes[m.start() - 1], b'\\' | b'$') {
                continue;
            }
            scan.usages.insert(name.to_string());
        }
    }
    scan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_gitlab_ci() {
        let src = r#"
variables:
  GLOBAL_VAR: "1"
  COMPUTED:
    value: "x"
    description: "test"
stages: [test]
test_job:
  stage: test
  variables:
    JOB_VAR: "a"
  script:
    - echo "$GLOBAL_VAR ${JOB_VAR} $CI_COMMIT_SHA"
"#;
        let scan = scan_gitlab(".gitlab-ci.yml", src);
        assert!(scan.errors.is_empty());
        let vars: Vec<&str> = scan.decls.iter().map(|d| d.var.as_str()).collect();
        assert_eq!(vars, vec!["GLOBAL_VAR", "COMPUTED", "JOB_VAR"]);
        assert!(scan.usages.contains("GLOBAL_VAR"));
        assert!(scan.usages.contains("JOB_VAR"));
        assert!(!scan.usages.contains("CI_COMMIT_SHA"));
    }
}
