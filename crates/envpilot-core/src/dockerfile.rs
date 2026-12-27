//! Dockerfile scanner: `ARG` and `ENV` instructions.

use crate::sources::{Origin, RawDecl};

#[derive(Debug, Clone, Default)]
pub struct DockerfileScan {
    pub decls: Vec<RawDecl>,
}

/// Splits `KEY=value KEY2="value two"` style assignments (Docker ENV form).
fn parse_assignments(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        let key_start = i;
        while i < chars.len() && !chars[i].is_whitespace() && chars[i] != '=' {
            i += 1;
        }
        if i == key_start || i >= chars.len() || chars[i] != '=' {
            // Not a KEY=value assignment; stop to let the caller handle legacy syntax.
            return Vec::new();
        }
        let key: String = chars[key_start..i].iter().collect();
        i += 1; // '='
        let mut value = String::new();
        if i < chars.len() && (chars[i] == '"' || chars[i] == '\'') {
            let quote = chars[i];
            i += 1;
            while i < chars.len() && chars[i] != quote {
                if chars[i] == '\\' && quote == '"' && i + 1 < chars.len() {
                    i += 1;
                    match chars[i] {
                        'n' => value.push('\n'),
                        't' => value.push('\t'),
                        'r' => value.push('\r'),
                        other => value.push(other),
                    }
                } else {
                    value.push(chars[i]);
                }
                i += 1;
            }
            if i < chars.len() {
                i += 1; // closing quote
            }
        } else {
            while i < chars.len() && !chars[i].is_whitespace() {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 1;
                    value.push(chars[i]);
                } else {
                    value.push(chars[i]);
                }
                i += 1;
            }
        }
        out.push((key, value));
    }
    out
}

fn decl(file: &str, var: &str, value: Option<String>, line: u32, column: u32) -> RawDecl {
    RawDecl {
        var: var.trim().to_string(),
        file: file.to_string(),
        line,
        column,
        origin: Origin::Dockerfile,
        value,
        reference: false,
        service: None,
    }
}

/// Scans one Dockerfile. `file` is relative to the project root.
pub fn scan(file: &str, content: &str) -> DockerfileScan {
    let mut scan = DockerfileScan::default();
    let raw_lines: Vec<&str> = content.lines().collect();
    let mut i = 0usize;
    while i < raw_lines.len() {
        let start_line = i + 1;
        let mut logical = raw_lines[i].trim_end_matches('\r').to_string();
        // Join backslash-continued instructions.
        while logical.trim_end().ends_with('\\') && i + 1 < raw_lines.len() {
            let trimmed = logical.trim_end();
            logical = format!(
                "{} {}",
                &trimmed[..trimmed.len() - 1],
                raw_lines[i + 1].trim()
            );
            i += 1;
        }
        i += 1;
        let trimmed = logical.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let instruction = parts.next().unwrap_or("").to_ascii_uppercase();
        let rest = parts.next().unwrap_or("").trim();
        if instruction != "ENV" && instruction != "ARG" {
            continue;
        }
        if rest.is_empty() {
            continue;
        }
        // Strip inline comments on ARG lines (`ARG NAME=value # comment`).
        let rest = if instruction == "ARG" {
            rest.split(" #").next().unwrap_or(rest).trim()
        } else {
            rest
        };
        if instruction == "ARG" {
            let (name, value) = match rest.split_once('=') {
                Some((name, value)) => (name.trim(), Some(value.trim().to_string())),
                None => (rest.split_whitespace().next().unwrap_or(""), None),
            };
            if !name.is_empty() {
                scan.decls
                    .push(decl(file, name, value, start_line as u32, 1));
            }
            continue;
        }
        // ENV
        let assignments = parse_assignments(rest);
        if !assignments.is_empty() {
            for (name, value) in assignments {
                if !name.is_empty() {
                    scan.decls
                        .push(decl(file, &name, Some(value), start_line as u32, 1));
                }
            }
        } else {
            // Legacy form: ENV KEY value with spaces.
            let mut legacy = rest.splitn(2, char::is_whitespace);
            let name = legacy.next().unwrap_or("");
            let value = legacy.next().unwrap_or("").trim().trim_matches('"');
            if !name.is_empty() {
                scan.decls.push(decl(
                    file,
                    name,
                    Some(value.to_string()),
                    start_line as u32,
                    1,
                ));
            }
        }
    }
    scan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_arg_and_env_forms() {
        let source = r#"
# base image
ARG NODE_VERSION=22
ARG CI_ONLY
ENV NODE_ENV=production
ENV API_URL="https://api.example.com" DEBUG=true
ENV LEGACY_FLAG some value
ENV MULTI="a b" OTHER='c d'
"#;
        let scan = scan("Dockerfile", source);
        let vars: Vec<(&str, Option<&str>)> = scan
            .decls
            .iter()
            .map(|d| (d.var.as_str(), d.value.as_deref()))
            .collect();
        assert_eq!(
            vars,
            vec![
                ("NODE_VERSION", Some("22")),
                ("CI_ONLY", None),
                ("NODE_ENV", Some("production")),
                ("API_URL", Some("https://api.example.com")),
                ("DEBUG", Some("true")),
                ("LEGACY_FLAG", Some("some value")),
                ("MULTI", Some("a b")),
                ("OTHER", Some("c d")),
            ]
        );
        assert_eq!(scan.decls[0].origin, Origin::Dockerfile);
        assert_eq!(scan.decls[0].line, 3);
    }

    #[test]
    fn joins_line_continuations() {
        let scan = scan(
            "Dockerfile",
            "ENV FIRST=one \\\n    SECOND=two \\\n    THIRD=three\nRUN echo hi\n",
        );
        let vars: Vec<&str> = scan.decls.iter().map(|d| d.var.as_str()).collect();
        assert_eq!(vars, vec!["FIRST", "SECOND", "THIRD"]);
        assert_eq!(scan.decls[2].value.as_deref(), Some("three"));
        assert_eq!(scan.decls[2].line, 1);
    }
}
