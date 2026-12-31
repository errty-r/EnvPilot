use super::{add_read, hint_for, normalize, prefix_window};
use crate::code::CodeScan;
use crate::dotenv::line_starts;
use regex::Regex;
use std::sync::OnceLock;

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
}
