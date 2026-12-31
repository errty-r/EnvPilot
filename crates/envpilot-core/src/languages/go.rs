use super::{add_read, hint_for, normalize, prefix_window};
use crate::code::CodeScan;
use crate::dotenv::line_starts;
use regex::Regex;
use std::sync::OnceLock;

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
