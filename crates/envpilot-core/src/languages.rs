//! Environment-read extraction for Python, Go, Rust and C# using focused regex
//! scanners. These run only on files that pass the content prefilter.

use crate::code::{CodeRead, CodeScan, CodeSection};
use crate::dotenv::{line_starts, offset_to_line_col};
use regex::Regex;
use std::collections::BTreeMap;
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
    for section in &mut scan.sections {
        section.file = file.to_string();
    }
    scan.sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.prefix.cmp(&b.prefix))
    });
    scan.sections.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.prefix == b.prefix
    });
    for unknown in &mut scan.unknown_sections {
        unknown.file = file.to_string();
    }
    scan.unknown_sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.source.cmp(&b.source))
    });
    scan.unknown_sections.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.source == b.source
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

fn csharp_patterns() -> (
    &'static Regex,
    &'static Regex,
    &'static Regex,
    &'static Regex,
    &'static Regex,
    &'static Regex,
) {
    static ENV: OnceLock<Regex> = OnceLock::new();
    static INDEX: OnceLock<Regex> = OnceLock::new();
    static SECTION: OnceLock<Regex> = OnceLock::new();
    static VALUE: OnceLock<Regex> = OnceLock::new();
    static CONNECTION: OnceLock<Regex> = OnceLock::new();
    static BIND: OnceLock<Regex> = OnceLock::new();
    (
        ENV.get_or_init(|| {
            Regex::new(r#"Environment\.GetEnvironmentVariable\s*\(\s*"([A-Za-z_][A-Za-z0-9_]*)"#)
                .unwrap()
        }),
        INDEX.get_or_init(|| {
            Regex::new(
                r#"(?i)\b(?:[A-Za-z_][A-Za-z0-9_]*\.)*(?:[A-Za-z_]*[Cc]onfig(?:uration)?)\s*\[\s*([^\]]+?)\s*\]"#,
            )
            .unwrap()
        }),
        SECTION.get_or_init(|| {
            Regex::new(r#"(?i)\.(?:GetSection|GetRequiredSection)\s*\(\s*([^)]+?)\s*\)"#).unwrap()
        }),
        VALUE.get_or_init(|| {
            Regex::new(
                r#"(?i)\.GetValue\s*<\s*([A-Za-z0-9_?.]+)\s*>\s*\(\s*([^)]+?)\s*\)"#,
            )
            .unwrap()
        }),
        CONNECTION.get_or_init(|| {
            Regex::new(r#"(?i)\.GetConnectionString\s*\(\s*([^)]+?)\s*\)"#).unwrap()
        }),
        BIND.get_or_init(|| {
            Regex::new(r#"(?i)\b(?:configuration|config)\s*\.Bind\s*\("#).unwrap()
        }),
    )
}

fn config_key_to_env(key: &str) -> String {
    key.trim().replace(':', "__")
}

fn config_type_hint(ty: &str) -> Option<&'static str> {
    let ty = ty.trim().trim_end_matches('?');
    match ty {
        "int" | "long" | "short" | "byte" | "uint" | "ulong" | "ushort" | "sbyte" | "double"
        | "float" | "decimal" => Some("int"),
        "bool" | "Boolean" => Some("bool"),
        _ => None,
    }
}

fn valid_csharp_symbol(raw: &str) -> bool {
    !raw.is_empty()
        && raw.split('.').all(|part| {
            let mut chars = part.chars();
            matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
                && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
}

fn resolve_csharp_arg(raw: &str, constants: &BTreeMap<String, String>) -> Option<String> {
    let raw = raw.trim();
    if raw.len() >= 2 && raw.starts_with('"') && raw.ends_with('"') && !raw.starts_with("$\"") {
        return Some(raw[1..raw.len() - 1].to_string());
    }
    if valid_csharp_symbol(raw) {
        return constants.get(raw).cloned();
    }
    None
}

fn record_unknown_config(scan: &mut CodeScan, content: &str, starts: &[usize], start: usize) {
    let (line, column) = offset_to_line_col(content, starts, start);
    scan.unknown_sections.push(crate::model::ReadRef {
        file: String::new(),
        line,
        column,
        source: "csharp:config-unknown".to_string(),
    });
}

/// C#: `Environment.GetEnvironmentVariable("X")`; a following `??` marks an optional read.
/// Also recognises ASP.NET Core `IConfiguration` reads (`GetSection`, `GetValue`,
/// `GetConnectionString`, indexer `Configuration["Section:Key"]`) mapped to the
/// standard double-underscore environment variable names.
fn sveltekit_import_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?s)import\s*\{([^}]*)\}\s*from\s*["']\$env/(static|dynamic)/(private|public)["']"#,
        )
        .unwrap()
    })
}

/// SvelteKit `$env/static/*` named imports and `$env/dynamic/*` object member reads.
pub fn scan_sveltekit(file: &str, content: &str) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    for caps in sveltekit_import_re().captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let specifiers = caps.get(1).unwrap();
        let kind = &caps[2];
        let visibility = &caps[3];
        let spec_text = specifiers.as_str();
        for raw in spec_text.split(',') {
            let item = raw.trim();
            if item.is_empty() {
                continue;
            }
            let (original, alias) = match item.split_once(" as ") {
                Some((orig, alias)) => (orig.trim(), alias.trim()),
                None => (item, item),
            };
            if original.is_empty() || alias.is_empty() {
                continue;
            }
            if kind == "static" {
                let offset = spec_text
                    .find(original)
                    .map(|pos| specifiers.start() + pos)
                    .unwrap_or(whole.start());
                add_read(
                    &mut scan,
                    content,
                    &starts,
                    offset,
                    original,
                    &format!("sveltekit:static/{visibility}"),
                    false,
                );
            } else {
                let member_re = Regex::new(&format!(
                    r#"\b{}(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\])"#,
                    regex::escape(alias)
                ))
                .unwrap();
                for member in member_re.captures_iter(content) {
                    let m = member.get(0).unwrap();
                    let name = member
                        .get(1)
                        .or_else(|| member.get(2))
                        .map(|m| m.as_str())
                        .unwrap_or("");
                    add_read(
                        &mut scan,
                        content,
                        &starts,
                        m.start(),
                        name,
                        &format!("sveltekit:dynamic/{visibility}"),
                        false,
                    );
                }
            }
        }
    }
    normalize(file, scan)
}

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

pub fn scan_csharp(file: &str, content: &str) -> CodeScan {
    scan_csharp_with_constants(file, content, &BTreeMap::new())
}

pub fn scan_csharp_with_constants(
    file: &str,
    content: &str,
    constants: &BTreeMap<String, String>,
) -> CodeScan {
    let mut scan = CodeScan::default();
    let starts = line_starts(content);
    let (env_re, index_re, section_re, value_re, connection_re, bind_re) = csharp_patterns();
    for caps in env_re.captures_iter(content) {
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
    for caps in index_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let raw = caps.get(1).unwrap().as_str();
        match resolve_csharp_arg(raw, constants) {
            Some(key) => {
                let key = config_key_to_env(&key);
                add_read(
                    &mut scan,
                    content,
                    &starts,
                    whole.start(),
                    &key,
                    "csharp:config",
                    false,
                );
            }
            None => record_unknown_config(&mut scan, content, &starts, whole.start()),
        }
    }
    for caps in value_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let ty = &caps[1];
        let raw = caps.get(2).unwrap().as_str();
        match resolve_csharp_arg(raw, constants) {
            Some(key) => {
                let key = config_key_to_env(&key);
                add_read(
                    &mut scan,
                    content,
                    &starts,
                    whole.start(),
                    &key,
                    "csharp:config",
                    false,
                );
                if let Some(hint) = config_type_hint(ty) {
                    hint_for(&mut scan, &key, hint);
                }
            }
            None => record_unknown_config(&mut scan, content, &starts, whole.start()),
        }
    }
    for caps in connection_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let raw = caps.get(1).unwrap().as_str();
        match resolve_csharp_arg(raw, constants) {
            Some(name) => {
                let key = format!("ConnectionStrings__{}", name.trim());
                add_read(
                    &mut scan,
                    content,
                    &starts,
                    whole.start(),
                    &key,
                    "csharp:config",
                    false,
                );
            }
            None => record_unknown_config(&mut scan, content, &starts, whole.start()),
        }
    }
    for caps in section_re.captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let raw = caps.get(1).unwrap().as_str();
        match resolve_csharp_arg(raw, constants) {
            Some(key) => {
                let key = config_key_to_env(&key);
                let (line, column) = offset_to_line_col(content, &starts, whole.start());
                scan.sections.push(CodeSection {
                    prefix: key,
                    file: String::new(),
                    line,
                    column,
                    source: "csharp:config-section".to_string(),
                });
            }
            None => record_unknown_config(&mut scan, content, &starts, whole.start()),
        }
    }
    for found in bind_re.find_iter(content) {
        record_unknown_config(&mut scan, content, &starts, found.start());
    }
    normalize(file, scan)
}

fn csharp_class_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"\b(?:class|record|struct|interface)\s+([A-Za-z_][A-Za-z0-9_]*)"#).unwrap()
    })
}

fn csharp_const_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?m)\b(?:const|static\s+readonly)\s+string\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)""#,
        )
        .unwrap()
    })
}

fn matching_brace(content: &str, open: usize) -> Option<usize> {
    let bytes = content.as_bytes();
    let mut depth = 0usize;
    let mut i = open;
    let mut in_string = false;
    let mut in_char = false;
    let mut line_comment = false;
    let mut block_comment = false;
    while i < bytes.len() {
        let b = bytes[i];
        let next = bytes.get(i + 1).copied();
        if line_comment {
            if b == b'\n' {
                line_comment = false;
            }
            i += 1;
            continue;
        }
        if block_comment {
            if b == b'*' && next == Some(b'/') {
                block_comment = false;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if in_string {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if in_char {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'\'' {
                in_char = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'/' if next == Some(b'/') => {
                line_comment = true;
                i += 2;
            }
            b'/' if next == Some(b'*') => {
                block_comment = true;
                i += 2;
            }
            b'"' => {
                in_string = true;
                i += 1;
            }
            b'\'' => {
                in_char = true;
                i += 1;
            }
            b'{' => {
                depth += 1;
                i += 1;
            }
            b'}' => {
                depth = depth.saturating_sub(1);
                i += 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => i += 1,
        }
    }
    None
}

/// Collects `ClassName.Member -> "value"` for C# string constants, used to
/// resolve `GetSection(BookingOptions.SectionName)` and similar calls.
pub fn collect_csharp_constants(content: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let const_re = csharp_const_re();
    for class_caps in csharp_class_re().captures_iter(content) {
        let class_name = &class_caps[1];
        let Some(rel_open) = content[class_caps.get(0).unwrap().end()..].find('{') else {
            continue;
        };
        let open = class_caps.get(0).unwrap().end() + rel_open;
        let Some(close) = matching_brace(content, open) else {
            continue;
        };
        let body = &content[open + 1..close];
        for caps in const_re.captures_iter(body) {
            out.insert(format!("{class_name}.{}", &caps[1]), caps[2].to_string());
        }
    }
    out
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
    fn csharp_configuration_reads_sections_and_types() {
        let s = scan_csharp(
            "Program.cs",
            r#"
var builder = WebApplication.CreateBuilder(args);
var conn = builder.Configuration.GetConnectionString("Default");
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection("Booking"));
var apply = builder.Configuration.GetValue<bool>("ApplyMigrations");
var host = builder.Configuration["Email:SmtpHost"];
var missing = builder.Configuration["Missing:Key"];
"#,
        );
        let names: Vec<&str> = s.reads.iter().map(|r| r.name.as_str()).collect();
        assert!(names.contains(&"ConnectionStrings__Default"), "{names:?}");
        assert!(names.contains(&"ApplyMigrations"), "{names:?}");
        assert!(names.contains(&"Email__SmtpHost"), "{names:?}");
        assert!(names.contains(&"Missing__Key"), "{names:?}");
        assert_eq!(
            s.hints.get("ApplyMigrations").map(String::as_str),
            Some("bool")
        );
        let prefixes: Vec<&str> = s.sections.iter().map(|sec| sec.prefix.as_str()).collect();
        assert_eq!(prefixes, vec!["Booking"]);
    }

    #[test]
    fn csharp_constants_and_unknown_sections() {
        let constants = collect_csharp_constants(
            r#"
public class BookingOptions {
    public const string SectionName = "Booking";
}
"#,
        );
        assert_eq!(
            constants
                .get("BookingOptions.SectionName")
                .map(String::as_str),
            Some("Booking")
        );
        let s = scan_csharp_with_constants(
            "Program.cs",
            r#"
var booking = builder.Configuration.GetSection(BookingOptions.SectionName);
var dynamicSection = builder.Configuration.GetSection(GetName());
builder.Configuration.Bind(options);
"#,
            &constants,
        );
        let prefixes: Vec<&str> = s.sections.iter().map(|sec| sec.prefix.as_str()).collect();
        assert_eq!(prefixes, vec!["Booking"]);
        assert_eq!(s.unknown_sections.len(), 2);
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

    #[test]
    fn sveltekit_static_and_dynamic_env_reads() {
        let s = scan_sveltekit(
            "src/routes/+page.server.ts",
            "import { DATABASE_URL, API_KEY as key } from '$env/static/private';\nimport { env as priv } from '$env/dynamic/private';\nconst a = priv.SECRET_TOKEN;\nconst b = priv['PUBLIC_FLAG'];\n",
        );
        let names: Vec<(&str, &str)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.source.as_str()))
            .collect();
        assert_eq!(
            names,
            vec![
                ("DATABASE_URL", "sveltekit:static/private"),
                ("API_KEY", "sveltekit:static/private"),
                ("SECRET_TOKEN", "sveltekit:dynamic/private"),
                ("PUBLIC_FLAG", "sveltekit:dynamic/private")
            ]
        );
    }
}
