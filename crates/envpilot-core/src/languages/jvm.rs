use super::{add_read, hint_for, normalize, prefix_window, suffix_window};
use crate::code::CodeScan;
use crate::dotenv::{line_starts, offset_to_line_col};
use regex::Regex;
use std::sync::OnceLock;

fn jvm_patterns() -> (
    &'static Regex,
    &'static Regex,
    &'static Regex,
    &'static Regex,
) {
    static VALUE: OnceLock<Regex> = OnceLock::new();
    static ENV: OnceLock<Regex> = OnceLock::new();
    static DEFAULT: OnceLock<Regex> = OnceLock::new();
    static PROPS: OnceLock<Regex> = OnceLock::new();
    (
        VALUE.get_or_init(|| {
            Regex::new(
                r#"@Value\s*\(\s*(?:value\s*=\s*)?"\$\{([A-Za-z_][A-Za-z0-9_.-]*)(?::([^}]*))?\}""#,
            )
            .unwrap()
        }),
        ENV.get_or_init(|| {
            Regex::new(r#"System\.getenv\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)"#).unwrap()
        }),
        DEFAULT.get_or_init(|| {
            Regex::new(r#"System\.getenv\(\)\.getOrDefault\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*,"#)
                .unwrap()
        }),
        PROPS.get_or_init(|| {
            Regex::new(
                r#"@ConfigurationProperties\s*\((?:[^)]*?prefix\s*=\s*)?"([A-Za-z0-9_.-]+)""#,
            )
            .unwrap()
        }),
    )
}

fn is_env_like_property(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// Java / Kotlin Spring: `@Value("${KEY}")` (optional with `:default`),
/// `System.getenv("KEY")`, `System.getenv().getOrDefault("KEY", ...)` and
/// `@ConfigurationProperties(prefix = "...")` (treated as an opaque section).
pub fn scan_jvm(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    let (value_re, env_re, default_re, props_re) = jvm_patterns();
    for caps in value_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        if !is_env_like_property(name) {
            continue;
        }
        let optional = caps.get(2).is_some();
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "spring:@Value",
            optional,
        );
        if let Some(suffix) = suffix_window(content, whole.end(), 80).strip_prefix("\")") {
            if suffix.trim_start().contains("toInt()") {
                hint_for(&mut scan, name, "int");
            }
        }
    }
    for caps in env_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let prefix = prefix_window(content, whole.start());
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "java:System.getenv",
            false,
        );
        if prefix.ends_with("Integer.parseInt(")
            || prefix.ends_with("Long.parseLong(")
            || prefix.ends_with("Double.parseDouble(")
            || prefix.ends_with("Float.parseFloat(")
        {
            hint_for(&mut scan, name, "int");
        } else if prefix.ends_with("Boolean.parseBoolean(") {
            hint_for(&mut scan, name, "bool");
        }
        let suffix = suffix_window(content, whole.end(), 40);
        if suffix.trim_start().starts_with(".toInt()") {
            hint_for(&mut scan, name, "int");
        } else if suffix.trim_start().starts_with(".toBoolean()") {
            hint_for(&mut scan, name, "bool");
        }
    }
    for caps in default_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "java:System.getenv",
            true,
        );
    }
    for caps in props_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let (line, column) = offset_to_line_col(content, &starts, whole.start());
        scan.unknown_sections.push(crate::model::ReadRef {
            file: file.to_string(),
            line,
            column,
            source: format!("spring:@ConfigurationProperties({})", &caps[1]),
        });
    }
    normalize(file, scan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jvm_reads_spring_values_and_getenv() {
        let s = scan_jvm(
            "App.java",
            "@Value(\"${DB_URL}\") String db;\n@Value(\"${PORT:3000}\") int port;\n@Value(\"${spring.datasource.url}\") String ignored;\nint p = Integer.parseInt(System.getenv(\"WORKERS\"));\nString host = System.getenv(\"HOST\");\nString flag = System.getenv().getOrDefault(\"DEBUG\", \"false\");\n@ConfigurationProperties(prefix = \"booking\")\nclass Booking {}\n",
        );
        let names: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            names,
            vec![
                ("DB_URL", false),
                ("PORT", true),
                ("WORKERS", false),
                ("HOST", false),
                ("DEBUG", true)
            ]
        );
        assert_eq!(s.reads[0].source, "spring:@Value");
        assert_eq!(s.hints.get("WORKERS").map(String::as_str), Some("int"));
        assert_eq!(s.unknown_sections.len(), 1);
    }
}
