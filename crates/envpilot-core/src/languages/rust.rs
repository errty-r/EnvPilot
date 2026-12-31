use super::{add_read, hint_for, normalize, suffix_window};
use crate::code::CodeScan;
use crate::dotenv::line_starts;
use regex::Regex;
use std::sync::OnceLock;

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
