use super::{add_read, normalize, suffix_window};
use crate::code::CodeScan;
use crate::dotenv::line_starts;
use regex::Regex;
use std::sync::OnceLock;

fn php_patterns() -> (&'static Regex, &'static Regex, &'static Regex) {
    static ENV: OnceLock<Regex> = OnceLock::new();
    static SUPER: OnceLock<Regex> = OnceLock::new();
    static GETENV: OnceLock<Regex> = OnceLock::new();
    (
        ENV.get_or_init(|| {
            Regex::new(r#"\benv\s*\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*(,?)"#).unwrap()
        }),
        SUPER.get_or_init(|| {
            Regex::new(r#"\$_(?:ENV|SERVER)\s*\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]"#).unwrap()
        }),
        GETENV.get_or_init(|| {
            Regex::new(r#"\bgetenv\s*\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\)"#).unwrap()
        }),
    )
}

/// PHP / Laravel: `env('KEY')` is optional when a default argument is given,
/// `$_ENV['KEY']` / `$_SERVER['KEY']` / `getenv('KEY')` are required unless
/// followed by a `??` fallback.
pub fn scan_php(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    let (env_re, super_re, getenv_re) = php_patterns();
    for caps in env_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let has_default = &caps[2] == ",";
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "php:env",
            has_default,
        );
    }
    for caps in super_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let suffix = suffix_window(content, whole.end(), 24).trim_start();
        let optional = suffix.starts_with("??");
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "php:environment",
            optional,
        );
    }
    for caps in getenv_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let name = &caps[1];
        let suffix = suffix_window(content, whole.end(), 24).trim_start();
        let optional = suffix.starts_with("??") || suffix.starts_with("?:");
        add_read(
            &mut scan,
            content,
            &starts,
            whole.start(),
            name,
            "php:getenv",
            optional,
        );
    }
    normalize(file, scan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn php_reads_env_and_superglobals() {
        let s = scan_php(
            "app.php",
            "<?php\n$a = env('APP_KEY');\n$b = env('DB_HOST', 'localhost');\n$c = $_ENV['API_URL'];\n$d = $_SERVER['PORT'] ?? '3000';\n$e = getenv('DEBUG');\n",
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
                ("API_URL", false),
                ("PORT", true),
                ("DEBUG", false)
            ]
        );
        assert_eq!(s.reads[0].source, "php:env");
        assert_eq!(s.reads[2].source, "php:environment");
        assert_eq!(s.reads[4].source, "php:getenv");
    }
}
