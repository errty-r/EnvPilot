use super::{add_read, hint_for, normalize, prefix_window, suffix_window};
use crate::code::{CodeScan, CodeSection};
use crate::dotenv::{line_starts, offset_to_line_col};
use regex::Regex;
use std::collections::BTreeMap;
use std::sync::OnceLock;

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

fn typed_section_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)Configure\s*<\s*([A-Za-z_][A-Za-z0-9_.]*)\s*>\s*\([^;]{0,300}?Get(?:Required)?Section\s*\(\s*([^)]+?)\s*\)|Get(?:Required)?Section\s*\(\s*([^)]+?)\s*\)\s*\.Get\s*<\s*([A-Za-z_][A-Za-z0-9_.]*)\s*>|AddOptions\s*<\s*([A-Za-z_][A-Za-z0-9_.]*)\s*>\s*\(\s*\)[^;]{0,200}?Get(?:Required)?Section\s*\(\s*([^)]+?)\s*\)"#,
        )
        .unwrap()
    })
}

fn add_options_section_reads(
    scan: &mut CodeScan,
    content: &str,
    starts: &[usize],
    whole_start: usize,
    raw_section: &str,
    type_name: &str,
    constants: &BTreeMap<String, String>,
    options: &CsharpOptions,
) {
    let Some(section) = resolve_csharp_arg(raw_section, constants) else {
        return;
    };
    let prefix = config_key_to_env(&section);
    let simple_type = type_name.rsplit('.').next().unwrap_or(type_name);
    let Some(props) = options.get(type_name).or_else(|| options.get(simple_type)) else {
        return;
    };
    for (prop, hint) in props {
        let name = if prefix.is_empty() {
            prop.clone()
        } else {
            format!("{prefix}__{prop}")
        };
        add_read(
            scan,
            content,
            starts,
            whole_start,
            &name,
            "csharp:config",
            false,
        );
        if let Some(hint) = hint {
            hint_for(scan, &name, hint);
        }
    }
}

/// C#: `Environment.GetEnvironmentVariable("X")`; a following `??` marks an optional read.
/// Also recognises ASP.NET Core `IConfiguration` reads (`GetSection`, `GetValue`,
/// `GetConnectionString`, indexer `Configuration["Section:Key"]`) mapped to the
/// standard double-underscore environment variable names.
pub fn scan_csharp(file: &str, content: &str) -> CodeScan {
    scan_csharp_with_constants(file, content, &BTreeMap::new())
}

pub fn scan_csharp_with_constants(
    file: &str,
    content: &str,
    constants: &BTreeMap<String, String>,
) -> CodeScan {
    scan_csharp_with_metadata(file, content, constants, &CsharpOptions::new())
}

pub fn scan_csharp_with_metadata(
    file: &str,
    content: &str,
    constants: &BTreeMap<String, String>,
    options: &CsharpOptions,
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
    for caps in typed_section_re().captures_iter(content) {
        let whole = caps.get(0).unwrap();
        let (type_name, raw_section) = if let (Some(ty), Some(sec)) = (caps.get(1), caps.get(2)) {
            (ty.as_str(), sec.as_str())
        } else if let (Some(sec), Some(ty)) = (caps.get(3), caps.get(4)) {
            (ty.as_str(), sec.as_str())
        } else if let (Some(ty), Some(sec)) = (caps.get(5), caps.get(6)) {
            (ty.as_str(), sec.as_str())
        } else {
            continue;
        };
        add_options_section_reads(
            &mut scan,
            content,
            &starts,
            whole.start(),
            raw_section,
            type_name,
            constants,
            options,
        );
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

/// Options-class properties: `ClassName -> [(config_key, type_hint)]`.
pub type CsharpOptions = BTreeMap<String, Vec<(String, Option<&'static str>)>>;

fn csharp_option_prop_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?s)(?:\[ConfigurationKeyName\(\s*"([^"]+)"\s*\)\]\s*)?(?:\[[^\]]*\]\s*)*(?:public|required)\s+(?:(?:virtual|new|override|sealed)\s+)*([A-Za-z_][A-Za-z0-9_<>\?\[\]\.,]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{\s*get\s*;"#,
        )
        .unwrap()
    })
}

/// Collects bindable options-class properties, honoring `[ConfigurationKeyName]`.
pub fn collect_csharp_options(content: &str) -> CsharpOptions {
    let mut out: CsharpOptions = BTreeMap::new();
    let prop_re = csharp_option_prop_re();
    for class_caps in csharp_class_re().captures_iter(content) {
        let class_name = class_caps[1].to_string();
        let Some(rel_open) = content[class_caps.get(0).unwrap().end()..].find('{') else {
            continue;
        };
        let open = class_caps.get(0).unwrap().end() + rel_open;
        let Some(close) = matching_brace(content, open) else {
            continue;
        };
        let body = &content[open + 1..close];
        let props = out.entry(class_name).or_default();
        for caps in prop_re.captures_iter(body) {
            let key = caps
                .get(1)
                .map(|m| m.as_str().to_string())
                .unwrap_or_else(|| caps[3].to_string());
            if props.iter().any(|(existing, _)| existing == &key) {
                continue;
            }
            props.push((key, config_type_hint(&caps[2])));
        }
    }
    out.retain(|_, props| !props.is_empty());
    out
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
    fn csharp_options_props_bind_section_reads_with_key_name() {
        let options = collect_csharp_options(
            r#"
public class BookingOptions {
    public const string SectionName = "Booking";
    public int WindowMinutes { get; set; }
    [ConfigurationKeyName("EndpointUrl")]
    public string Endpoint { get; set; }
    public bool Enabled { get; init; }
}
"#,
        );
        let constants = collect_csharp_constants(
            r#"public class BookingOptions { public const string SectionName = "Booking"; }"#,
        );
        let scan = scan_csharp_with_metadata(
            "Program.cs",
            r#"
builder.Services.Configure<BookingOptions>(builder.Configuration.GetSection(BookingOptions.SectionName));
var opts = builder.Configuration.GetSection("Booking").Get<BookingOptions>();
"#,
            &constants,
            &options,
        );
        let names: Vec<&str> = scan.reads.iter().map(|r| r.name.as_str()).collect();
        assert!(names.contains(&"Booking__WindowMinutes"), "{names:?}");
        assert!(names.contains(&"Booking__EndpointUrl"), "{names:?}");
        assert!(names.contains(&"Booking__Enabled"), "{names:?}");
        assert!(!names.contains(&"Booking__Endpoint"), "{names:?}");
        assert_eq!(
            scan.hints.get("Booking__WindowMinutes").map(String::as_str),
            Some("int")
        );
        assert_eq!(
            scan.hints.get("Booking__Enabled").map(String::as_str),
            Some("bool")
        );
    }
}
