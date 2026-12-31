//! Docker Compose scanning: service `environment`, `env_file` and `${VAR}` interpolation.

use crate::sources::{Interp, Origin, RawDecl, SourceError};
use crate::yaml::{self, YKind, YNode};

#[derive(Debug, Clone)]
pub struct ComposeEnvFile {
    pub service: String,
    pub path: String,
    /// Compose file directory relative to the project root.
    pub compose_dir: String,
    pub line: u32,
    pub column: u32,
}

#[derive(Debug, Clone, Default)]
pub struct ComposeScan {
    pub decls: Vec<RawDecl>,
    pub interpolations: Vec<Interp>,
    pub errors: Vec<SourceError>,
    pub env_files: Vec<ComposeEnvFile>,
}

fn trim_scalar(s: &str) -> &str {
    s.trim()
}

/// Extracts `${VAR}`, `${VAR:-default}`, `$VAR` interpolations from a scalar string.
fn scan_interpolations(text: &str) -> Vec<(String, bool, Option<String>)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'$' {
            i += 1;
            continue;
        }
        // `$$` is an escaped literal dollar.
        if i > 0 && bytes[i - 1] == b'$' {
            i += 1;
            continue;
        }
        let next = bytes.get(i + 1).copied();
        if next == Some(b'{') {
            // Find the matching closing brace (no nesting supported, same as Compose).
            let Some(rel_end) = text[i + 2..].find('}') else {
                i += 1;
                continue;
            };
            let body = &text[i + 2..i + 2 + rel_end];
            i = i + 2 + rel_end + 1;
            // Split name from operator.
            let name_end = body
                .char_indices()
                .take_while(|(idx, c)| {
                    if *idx == 0 {
                        c.is_ascii_alphabetic() || *c == '_'
                    } else {
                        c.is_ascii_alphanumeric() || *c == '_'
                    }
                })
                .map(|(idx, c)| idx + c.len_utf8())
                .last()
                .unwrap_or(0);
            if name_end == 0 {
                continue;
            }
            let name = &body[..name_end];
            let rest = &body[name_end..];
            let (has_default, default) = if let Some(d) = rest.strip_prefix(":-") {
                (true, Some(d.to_string()))
            } else if let Some(d) = rest.strip_prefix('-') {
                (true, Some(d.to_string()))
            } else if let Some(d) = rest.strip_prefix(":+") {
                (true, Some(d.to_string()))
            } else if let Some(d) = rest.strip_prefix('+') {
                (true, Some(d.to_string()))
            } else if let Some(d) = rest.strip_prefix(":?") {
                (false, Some(d.to_string()))
            } else if let Some(d) = rest.strip_prefix('?') {
                (false, Some(d.to_string()))
            } else if rest.is_empty() {
                (false, None)
            } else {
                continue;
            };
            out.push((name.to_string(), has_default, default));
        } else if let Some(c) = next {
            if c.is_ascii_alphabetic() || c == b'_' {
                let start = i + 1;
                let mut end = start + 1;
                while end < bytes.len()
                    && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_')
                {
                    end += 1;
                }
                out.push((text[start..end].to_string(), false, None));
                i = end;
            } else {
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    out
}

fn collect_interpolations(node: &YNode, file: &str, out: &mut Vec<Interp>) {
    match &node.kind {
        YKind::Scalar(s) => {
            for (var, has_default, default) in scan_interpolations(s) {
                out.push(Interp {
                    var,
                    file: file.to_string(),
                    line: node.line,
                    column: node.col,
                    has_default,
                    default,
                });
            }
        }
        YKind::Seq(items) => {
            for item in items {
                collect_interpolations(item, file, out);
            }
        }
        YKind::Map(entries) => {
            for (_, value) in entries {
                collect_interpolations(value, file, out);
            }
        }
    }
}

fn env_decls(service: &str, env_node: &YNode, file: &str, out: &mut Vec<RawDecl>) {
    match &env_node.kind {
        YKind::Map(entries) => {
            for (key, value) in entries {
                let (val, reference) = if value.is_null() {
                    (None, true)
                } else {
                    match value.scalar() {
                        Some(s) => (Some(s.to_string()), false),
                        None => (None, true),
                    }
                };
                out.push(RawDecl {
                    var: key.name.clone(),
                    file: file.to_string(),
                    line: key.line,
                    column: key.col,
                    origin: Origin::Compose,
                    value: val,
                    reference,
                    service: Some(service.to_string()),
                });
            }
        }
        YKind::Seq(items) => {
            for item in items {
                let Some(s) = item.scalar() else { continue };
                let trimmed = trim_scalar(s);
                if trimmed.is_empty() {
                    continue;
                }
                match trimmed.split_once('=') {
                    Some((k, v)) => {
                        let var = k.trim();
                        if var.is_empty() {
                            continue;
                        }
                        out.push(RawDecl {
                            var: var.to_string(),
                            file: file.to_string(),
                            line: item.line,
                            column: item.col,
                            origin: Origin::Compose,
                            value: Some(v.to_string()),
                            reference: false,
                            service: Some(service.to_string()),
                        });
                    }
                    None => out.push(RawDecl {
                        var: trimmed.to_string(),
                        file: file.to_string(),
                        line: item.line,
                        column: item.col,
                        origin: Origin::Compose,
                        value: None,
                        reference: true,
                        service: Some(service.to_string()),
                    }),
                }
            }
        }
        _ => {}
    }
}

/// Scans one Compose file. `file` is relative to the project root.
pub fn scan(file: &str, content: &str) -> ComposeScan {
    let mut scan = ComposeScan::default();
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

    if let Some(services) = root.get("services").and_then(|s| s.as_map()) {
        for (svc_key, svc_node) in services {
            let Some(svc_map) = svc_node.as_map() else {
                continue;
            };
            for (k, v) in svc_map {
                if k.name == "environment" {
                    env_decls(&svc_key.name, v, file, &mut scan.decls);
                } else if k.name == "env_file" {
                    let compose_dir = file
                        .rsplit_once('/')
                        .map(|(dir, _)| dir.to_string())
                        .unwrap_or_default();
                    let mut entries: Vec<(String, u32, u32)> = Vec::new();
                    match &v.kind {
                        YKind::Scalar(path) => entries.push((path.clone(), v.line, v.col)),
                        YKind::Seq(items) => {
                            for item in items {
                                if let Some(path) = item.scalar() {
                                    entries.push((path.to_string(), item.line, item.col));
                                } else if let Some(path) = item.get("path").and_then(|p| p.scalar())
                                {
                                    entries.push((path.to_string(), item.line, item.col));
                                }
                            }
                        }
                        _ => {}
                    }
                    for (path, line, column) in entries {
                        if !path.trim().is_empty() {
                            scan.env_files.push(ComposeEnvFile {
                                service: svc_key.name.clone(),
                                path,
                                compose_dir: compose_dir.clone(),
                                line,
                                column,
                            });
                        }
                    }
                }
            }
        }
    }
    collect_interpolations(&root, file, &mut scan.interpolations);
    scan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_environment_forms() {
        let src = r#"
services:
  web:
    image: nginx
    environment:
      NODE_ENV: production
      DEBUG: true
      PASS_THROUGH:
    env_file:
      - .env.common
  worker:
    environment:
      - API_URL=http://api:3000
      - QUEUE_NAME=jobs
"#;
        let scan = scan("compose.yaml", src);
        assert!(scan.errors.is_empty());
        let vars: Vec<(&str, Option<&str>, bool, Option<&str>)> = scan
            .decls
            .iter()
            .map(|d| {
                (
                    d.var.as_str(),
                    d.value.as_deref(),
                    d.reference,
                    d.service.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            vars,
            vec![
                ("NODE_ENV", Some("production"), false, Some("web")),
                ("DEBUG", Some("true"), false, Some("web")),
                ("PASS_THROUGH", None, true, Some("web")),
                ("API_URL", Some("http://api:3000"), false, Some("worker")),
                ("QUEUE_NAME", Some("jobs"), false, Some("worker")),
            ]
        );
        assert_eq!(scan.decls[0].line, 6);
    }

    #[test]
    fn collects_env_file_entries() {
        let src = r#"
services:
  web:
    env_file:
      - .env.common
      - path: ../shared.env
        required: false
  worker:
    env_file: .env.worker
"#;
        let scan = scan("services/api/compose.yaml", src);
        let files: Vec<(&str, &str, &str)> = scan
            .env_files
            .iter()
            .map(|e| (e.service.as_str(), e.path.as_str(), e.compose_dir.as_str()))
            .collect();
        assert_eq!(
            files,
            vec![
                ("web", ".env.common", "services/api"),
                ("web", "../shared.env", "services/api"),
                ("worker", ".env.worker", "services/api"),
            ]
        );
    }

    #[test]
    fn parses_interpolation() {
        let src = r#"
services:
  db:
    image: postgres:${PG_VERSION:-16}
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      URL: "postgres://u:${DB_PASS}@db/app"
  web:
    command: echo $$HOME $PLAIN
"#;
        let scan = scan("compose.yaml", src);
        let found: Vec<(&str, bool, Option<&str>)> = scan
            .interpolations
            .iter()
            .map(|i| (i.var.as_str(), i.has_default, i.default.as_deref()))
            .collect();
        assert_eq!(
            found,
            vec![
                ("PG_VERSION", true, Some("16")),
                ("DB_PASSWORD", false, None),
                ("DB_PASS", false, None),
                ("PLAIN", false, None),
            ]
        );
    }

    #[test]
    fn reports_yaml_errors() {
        let scan = scan("compose.yaml", "services:\n  web: [\n");
        assert_eq!(scan.errors.len(), 1);
    }
}
