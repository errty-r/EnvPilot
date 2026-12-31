use super::{add_read, normalize, suffix_window};
use crate::code::CodeScan;
use crate::dotenv::line_starts;
use regex::Regex;
use std::sync::OnceLock;

fn ruby_patterns() -> (&'static Regex, &'static Regex) {
    static INDEX: OnceLock<Regex> = OnceLock::new();
    static FETCH: OnceLock<Regex> = OnceLock::new();
    (
        INDEX.get_or_init(|| {
            Regex::new(r#"\bENV\s*\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]"#).unwrap()
        }),
        FETCH.get_or_init(|| {
            Regex::new(r#"\bENV\.fetch\s*\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*([,)])"#).unwrap()
        }),
    )
}

/// Ruby: `ENV["KEY"]` is required unless followed by `||`; `ENV.fetch("KEY")` is
/// optional when a default argument or block is provided.
pub fn scan_ruby(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    let (index_re, fetch_re) = ruby_patterns();
    for caps in index_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let suffix = suffix_window(content, whole.end(), 24).trim_start();
        let optional = suffix.starts_with("||") || suffix.starts_with("&.");
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "ruby:ENV",
            optional,
        );
    }
    for caps in fetch_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        // A second argument or a block provides the default value.
        let suffix = suffix_window(content, whole.end(), 24).trim_start();
        let optional = &caps[2] == ","
            || (&caps[2] == ")" && (suffix.starts_with('{') || suffix.starts_with("do")));
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "ruby:ENV.fetch",
            optional,
        );
    }
    normalize(file, scan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ruby_reads_env_and_fetch_defaults() {
        let s = scan_ruby(
            "config.rb",
            "key = ENV[\"APP_KEY\"]\n host = ENV.fetch(\"DB_HOST\", \"localhost\")\n opt = ENV.fetch(\"API_URL\") { \"http://localhost\" }\n port = ENV[\"PORT\"] || \"3000\"\n debug = ENV.fetch(\"DEBUG\")\n",
        );
        let names: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            names,
            vec![
                ("APP_KEY", false),
                ("DB_HOST", true),
                ("API_URL", true),
                ("PORT", true),
                ("DEBUG", false)
            ]
        );
        assert_eq!(s.reads[0].source, "ruby:ENV");
        assert_eq!(s.reads[1].source, "ruby:ENV.fetch");
    }
}
