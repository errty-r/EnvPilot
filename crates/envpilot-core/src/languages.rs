//! Environment-read extraction for Python, Go, Rust and C# using focused regex
//! scanners. These run only on files that pass the content prefilter.

use crate::code::{CodeRead, CodeScan};
use crate::dotenv::{line_starts, offset_to_line_col};
use regex::Regex;
use std::sync::OnceLock;

fn add_read(
    scan: &mut CodeScan,
    content: &str,
    starts: &[usize],
    start: usize,
    name: &str,
    source: &str,
    optional: bool,
) {
    let (line, column) = offset_to_line_col(content, starts, start);
    scan.reads.push(CodeRead {
        name: name.to_string(),
        file: String::new(),
        line,
        column,
        source: source.to_string(),
        optional,
    });
}

fn prefix_window(content: &str, start: usize) -> &str {
    let from = start.saturating_sub(40);
    // Move to a char boundary.
    let mut from = from;
    while from < start && !content.is_char_boundary(from) {
        from += 1;
    }
    &content[from..start]
}

fn suffix_window<'a>(content: &'a str, end: usize, len: usize) -> &'a str {
    let mut to = (end + len).min(content.len());
    while to > end && !content.is_char_boundary(to) {
        to -= 1;
    }
    &content[end..to]
}

fn hint_for(scan: &mut CodeScan, name: &str, hint: &'static str) {
    scan.hints
        .entry(name.to_string())
        .or_insert_with(|| hint.to_string());
}

fn normalize(file: &str, mut scan: CodeScan) -> CodeScan {
    for read in &mut scan.reads {
        read.file = file.to_string();
    }
    scan.reads.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.name.cmp(&b.name))
    });
    scan.reads.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.name == b.name
    });
    scan
}

fn python_patterns() -> (&'static Regex, &'static Regex) {
    static INDEX: OnceLock<Regex> = OnceLock::new();
    static GET: OnceLock<Regex> = OnceLock::new();
    (
        INDEX.get_or_init(|| {
            Regex::new(r#"os\.environ\s*\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]"#).unwrap()
        }),
        GET.get_or_init(|| {
            Regex::new(r#"os\.(?:environ\.get|getenv)\s*\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']"#)
                .unwrap()
        }),
    )
}

/// Python: `os.environ["X"]` is required, `os.environ.get("X")` / `os.getenv("X")` are optional.
pub fn scan_python(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    let (index_re, get_re) = python_patterns();
    for caps in index_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let prefix = prefix_window(content, whole.start());
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "python:os.environ",
            false,
        );
        if prefix.ends_with("int(") || prefix.ends_with("float(") {
            hint_for(&mut scan, name, "int");
        }
    }
    for caps in get_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let prefix = prefix_window(content, whole.start());
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "python:os.getenv",
            true,
        );
        if prefix.ends_with("int(") || prefix.ends_with("float(") {
            hint_for(&mut scan, name, "int");
        }
    }
    normalize(file, scan)
}

fn go_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"os\.(Getenv|LookupEnv)\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)"#).unwrap()
    })
}

/// Go: `os.Getenv` is required-looking, `os.LookupEnv` is optional (explicit presence check).
pub fn scan_go(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    for caps in go_pattern().captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let func = &caps[1];
        let name = &caps[2];
        let optional = func == "LookupEnv";
        let source = if optional {
            "go:os.LookupEnv"
        } else {
            "go:os.Getenv"
        };
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            source,
            optional,
        );
        let prefix = prefix_window(content, whole.start());
        if prefix.ends_with("strconv.Atoi(")
            || prefix.ends_with("strconv.ParseInt(")
            || prefix.ends_with("strconv.ParseFloat(")
        {
            hint_for(&mut scan, name, "int");
        } else if prefix.ends_with("strconv.ParseBool(") {
            hint_for(&mut scan, name, "bool");
        }
    }
    normalize(file, scan)
}

fn rust_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:std::)?env::var(?:_os)?\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)"#).unwrap()
    })
}

/// Rust: `env::var(NAME)`; `.unwrap_or(...)` marks an optional read and `.parse::<T>()` gives a type hint.
pub fn scan_rust(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    for caps in rust_pattern().captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let suffix = suffix_window(content, whole.end(), 60);
        let trimmed = suffix.trim_start();
        let optional = trimmed.starts_with(".unwrap_or");
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "rust:env::var",
            optional,
        );
        if let Some(parse_at) = trimmed.find(".parse::<") {
            let rest = &trimmed[parse_at + ".parse::<".len()..];
            if let Some(end) = rest.find('>') {
                let ty = &rest[..end];
                if ty == "bool" {
                    hint_for(&mut scan, name, "bool");
                } else if [
                    "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "usize", "f32", "f64",
                ]
                .contains(&ty)
                {
                    hint_for(&mut scan, name, "int");
                }
            }
        }
    }
    normalize(file, scan)
}

fn csharp_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"Environment\.GetEnvironmentVariable\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"#)
            .unwrap()
    })
}

/// C#: `Environment.GetEnvironmentVariable("X")`; a following `??` marks an optional read.
pub fn scan_csharp(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    for caps in csharp_pattern().captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let suffix = suffix_window(content, whole.end(), 25);
        let optional = suffix
            .trim_start_matches(|c: char| matches!(c, '"' | ')' | ' ' | '\t'))
            .starts_with("??");
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "csharp:Environment",
            optional,
        );
        let prefix = prefix_window(content, whole.start());
        if prefix.ends_with("int.Parse(")
            || prefix.ends_with("long.Parse(")
            || prefix.ends_with("Convert.ToInt32(")
            || prefix.ends_with("Convert.ToInt64(")
        {
            hint_for(&mut scan, name, "int");
        } else if prefix.ends_with("bool.Parse(") || prefix.ends_with("Convert.ToBoolean(") {
            hint_for(&mut scan, name, "bool");
        }
    }
    normalize(file, scan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn python_reads_optional_and_hints() {
        let s = scan_python(
            "app.py",
            "import os\nport = int(os.environ['PORT'])\nkey = os.environ.get('API_KEY')\nname = os.getenv('NAME', 'world')\n",
        );
        let names: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            names,
            vec![("PORT", false), ("API_KEY", true), ("NAME", true)]
        );
        assert_eq!(s.hints.get("PORT").map(String::as_str), Some("int"));
        assert_eq!(s.reads[0].line, 2);
        assert_eq!(s.reads[1].source, "python:os.getenv");
    }

    #[test]
    fn go_reads_optional_and_hints() {
        let s = scan_go(
            "main.go",
            "package main\nfunc main() {\n  p := os.Getenv(\"PORT\")\n  n, ok := os.LookupEnv(\"NAME\")\n  b, _ := strconv.ParseBool(os.Getenv(\"DEBUG\"))\n}\n",
        );
        let names: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            names,
            vec![("PORT", false), ("NAME", true), ("DEBUG", false)]
        );
        assert_eq!(s.hints.get("DEBUG").map(String::as_str), Some("bool"));
    }

    #[test]
    fn rust_reads_optional_and_hints() {
        let s = scan_rust(
            "src/main.rs",
            "fn main() {\n  let port: u16 = std::env::var(\"PORT\").unwrap().parse::<u16>().unwrap();\n  let home = env::var(\"HOME\").unwrap_or_default();\n  let flag = env::var(\"DEBUG\").unwrap().parse::<bool>().unwrap();\n}\n",
        );
        let names: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            names,
            vec![("PORT", false), ("HOME", true), ("DEBUG", false)]
        );
        assert_eq!(s.hints.get("PORT").map(String::as_str), Some("int"));
        assert_eq!(s.hints.get("DEBUG").map(String::as_str), Some("bool"));
    }

    #[test]
    fn csharp_reads_optional_and_hints() {
        let s = scan_csharp(
            "Program.cs",
            "var p = int.Parse(Environment.GetEnvironmentVariable(\"PORT\"));\nvar n = Environment.GetEnvironmentVariable(\"NAME\") ?? \"world\";\nvar d = Convert.ToBoolean(Environment.GetEnvironmentVariable(\"DEBUG\"));\n",
        );
        let names: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            names,
            vec![("PORT", false), ("NAME", true), ("DEBUG", false)]
        );
        assert_eq!(s.hints.get("PORT").map(String::as_str), Some("int"));
        assert_eq!(s.hints.get("DEBUG").map(String::as_str), Some("bool"));
    }
}
