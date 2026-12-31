use crate::model::ValueType;

const WEAK_VALUES: &[&str] = &[
    "password",
    "passwd",
    "postgres",
    "root",
    "admin",
    "administrator",
    "changeme",
    "change_me",
    "change-me",
    "secret",
    "123456",
    "12345678",
    "1234567890",
    "qwerty",
    "letmein",
    "guest",
    "test",
    "testing",
    "dev",
    "development",
    "default",
    "demo",
    "example",
    "master",
    "mysql",
    "redis",
    "mongo",
    "minio",
    "token",
    "1234",
    "abc123",
    "foobar",
    "foo",
    "bar",
];

pub fn is_weak_value(value: &str) -> bool {
    let v = value.trim().to_ascii_lowercase();
    WEAK_VALUES.contains(&v.as_str())
}

pub fn is_placeholder(value: &str) -> bool {
    let v = value.trim().to_ascii_lowercase();
    if v.is_empty() {
        return false;
    }
    if (v.starts_with('<') && v.ends_with('>')) || (v.starts_with('[') && v.ends_with(']')) {
        return true;
    }
    const MARKERS: &[&str] = &[
        "your_",
        "your-",
        "your ",
        "changeme",
        "change_me",
        "change-me",
        "placeholder",
        "example",
        "dummy",
        "sample",
        "todo",
        "fixme",
        "insert_",
        "insert-",
        "replace_",
        "replace-",
        "xxxx",
        "put_your",
        "put-your",
        "<",
        ">",
        "...",
        "{{",
        "}}",
    ];
    MARKERS.iter().any(|m| v.contains(m))
}

fn tokens(name: &str) -> Vec<String> {
    name.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(|t| t.to_ascii_uppercase())
        .collect()
}

pub fn is_secret_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if upper.ends_with("_KEY") || upper == "KEY" || upper.contains("APIKEY") {
        return true;
    }
    if upper.ends_with("_DSN") || upper == "DATABASE_URL" || upper == "REDIS_URL" {
        return true;
    }
    let toks = tokens(name);
    toks.iter().any(|t| {
        matches!(
            t.as_str(),
            "SECRET"
                | "SECRETS"
                | "TOKEN"
                | "PASSWORD"
                | "PASSWD"
                | "PWD"
                | "PASSPHRASE"
                | "CREDENTIAL"
                | "CREDENTIALS"
                | "CREDS"
                | "PRIVATE"
        )
    })
}

pub fn has_url_credentials(value: &str) -> bool {
    let Some(scheme_end) = value.find("://") else {
        return false;
    };
    let rest = &value[scheme_end + 3..];
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    match authority.rsplit_once('@') {
        Some((userinfo, _)) => {
            let has_user = !userinfo.is_empty();
            let has_password = userinfo.contains(':') && !userinfo.ends_with(':');
            has_user && has_password
        }
        None => false,
    }
}

pub fn looks_like_secret(value: &str) -> bool {
    let v = value.trim();
    if v.len() < 12 {
        return false;
    }
    if has_url_credentials(v) {
        return true;
    }
    let has_prefix = |p: &str, min: usize| v.starts_with(p) && v.len() >= p.len() + min;
    if v.starts_with("AKIA") && v.len() == 20 && v[4..].chars().all(|c| c.is_ascii_alphanumeric()) {
        return true;
    }
    if ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"]
        .iter()
        .any(|p| has_prefix(p, 16))
    {
        return true;
    }
    if [
        "sk_live_", "rk_live_", "sk_test_", "sk-", "xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-",
        "glpat-", "npm_", "dop_v1_", "SG.",
    ]
    .iter()
    .any(|p| has_prefix(p, 16))
    {
        return true;
    }
    if v.starts_with("AIza") && v.len() >= 30 {
        return true;
    }
    if v.contains("-----BEGIN") && v.contains("PRIVATE KEY") {
        return true;
    }
    if v.starts_with("eyJ") && v.len() >= 40 && v.matches('.').count() == 2 {
        return true;
    }
    false
}

/// True for values that point at an external secret manager rather than holding
/// a literal secret (`op://...`, `sops:...`, `vault://...`, `doppler://...`, ...).
pub fn is_secret_reference(value: &str) -> bool {
    let v = value.trim();
    if v.is_empty() {
        return false;
    }
    const PREFIXES: &[&str] = &[
        "op://",
        "sops:",
        "vault://",
        "doppler://",
        "keychain:",
        "aws-ssm://",
        "arn:aws:secretsmanager:",
        "{{resolve:secretsmanager:",
        "{{resolve:ssm:",
    ];
    PREFIXES.iter().any(|prefix| v.starts_with(prefix))
}

/// True when a concrete value must not be displayed verbatim.
pub fn value_is_sensitive(name: &str, value: &str) -> bool {
    if is_secret_reference(value) {
        return false;
    }
    if value.trim().is_empty() {
        return false;
    }
    if looks_like_secret(value) {
        return true;
    }
    if is_secret_name(name) {
        if is_placeholder(value) || is_weak_value(value) {
            return false;
        }
        // Values that reference other variables at runtime are not actual secrets.
        if value.contains("${") || value.starts_with('$') || value.contains("${{") {
            return false;
        }
        return true;
    }
    false
}

pub fn mask_secret(value: &str) -> String {
    if value.is_empty() {
        "********".to_string()
    } else {
        format!("******** ({} chars)", value.chars().count())
    }
}

/// Infers a value type from the variable name and its concrete values.
pub fn infer_type(name: &str, values: &[&str]) -> Option<ValueType> {
    let upper = name.to_ascii_uppercase();
    if upper == "NODE_ENV" {
        return Some(ValueType::Enum(vec![
            "development".into(),
            "test".into(),
            "production".into(),
        ]));
    }
    if upper == "PORT" || upper.ends_with("_PORT") {
        return Some(ValueType::Port);
    }
    if upper.ends_with("_URL") || upper.ends_with("_URI") || upper.ends_with("_DSN") {
        return Some(ValueType::Url);
    }
    if upper == "EMAIL" || upper.ends_with("_EMAIL") {
        return Some(ValueType::Email);
    }
    if upper == "DEBUG"
        || upper == "CI"
        || upper == "VERBOSE"
        || upper.ends_with("_DEBUG")
        || upper.ends_with("_ENABLED")
        || ["ENABLE_", "DISABLE_", "IS_", "HAS_", "SHOULD_", "USE_"]
            .iter()
            .any(|p| upper.starts_with(p))
    {
        return Some(ValueType::Bool);
    }

    // Value-based inference for otherwise untyped names.
    let concrete: Vec<&str> = values
        .iter()
        .map(|v| v.trim())
        .filter(|v| {
            !v.is_empty()
                && !is_placeholder(v)
                && !is_weak_value(v)
                && !v.contains('$')
                && !v.contains("{{")
        })
        .collect();
    if concrete.is_empty() {
        return None;
    }
    if concrete
        .iter()
        .all(|v| v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("false"))
    {
        return Some(ValueType::Bool);
    }
    if concrete.iter().all(|v| v.parse::<i64>().is_ok()) {
        let numeric_tokens = [
            "TIMEOUT", "INTERVAL", "DELAY", "LIMIT", "COUNT", "SIZE", "RETRIES", "RETRY", "TTL",
            "MAX", "MIN", "WORKERS", "THREADS", "POOL", "DEPTH", "NUM", "NUMBERS", "AMOUNT", "AGE",
            "LENGTH", "WIDTH", "HEIGHT",
        ];
        if tokens(name)
            .iter()
            .any(|t| numeric_tokens.contains(&t.as_str()))
        {
            return Some(ValueType::Int);
        }
    }
    if concrete.iter().all(|v| is_http_url(v)) {
        return Some(ValueType::Url);
    }
    None
}

pub fn is_http_url(value: &str) -> bool {
    let v = value.trim();
    let Some((scheme, rest)) = v.split_once("://") else {
        return false;
    };
    let mut chars = scheme.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return false;
    }
    !rest.is_empty() && !rest.chars().any(|c| c.is_whitespace())
}

pub fn validate(vt: &ValueType, value: &str) -> Result<(), String> {
    let v = value.trim();
    match vt {
        ValueType::String => Ok(()),
        ValueType::Int => v
            .parse::<i64>()
            .map(|_| ())
            .map_err(|_| "expected an integer".to_string()),
        ValueType::Port => match v.parse::<u32>() {
            Ok(p) if (1..=65535).contains(&p) => Ok(()),
            _ => Err("expected a port number between 1 and 65535".to_string()),
        },
        ValueType::Url => {
            if is_http_url(v) {
                Ok(())
            } else {
                Err("expected a URL with scheme, e.g. https://example.com".to_string())
            }
        }
        ValueType::Bool => {
            let lower = v.to_ascii_lowercase();
            if matches!(lower.as_str(), "true" | "false" | "1" | "0") {
                Ok(())
            } else {
                Err("expected a boolean (true or false)".to_string())
            }
        }
        ValueType::Email => {
            let ok = match v.split_once('@') {
                Some((user, host)) => {
                    !user.is_empty()
                        && !host.is_empty()
                        && host.contains('.')
                        && !host.starts_with('.')
                        && !host.ends_with('.')
                        && !v.chars().any(|c| c.is_whitespace())
                }
                None => false,
            };
            if ok {
                Ok(())
            } else {
                Err("expected an email address".to_string())
            }
        }
        ValueType::Duration => {
            let ok = regex::Regex::new(r"^\d+(ms|s|m|h|d|w)$")
                .unwrap()
                .is_match(v);
            if ok {
                Ok(())
            } else {
                Err("expected a duration such as 15m, 30d or 5000ms".to_string())
            }
        }
        ValueType::Uuid => {
            let ok = regex::Regex::new(
                r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
            )
            .unwrap()
            .is_match(v);
            if ok {
                Ok(())
            } else {
                Err("expected a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)".to_string())
            }
        }
        ValueType::Csv => {
            if v.is_empty() || v.split(',').any(|part| part.trim().is_empty()) {
                Err("expected a comma-separated list of values".to_string())
            } else {
                Ok(())
            }
        }
        ValueType::Json => {
            if serde_json::from_str::<serde_json::Value>(v).is_ok() {
                Ok(())
            } else {
                Err("expected a JSON value".to_string())
            }
        }
        ValueType::StringLength { min, max } => {
            let len = v.chars().count();
            let min_ok = min.map(|min| len >= min).unwrap_or(true);
            let max_ok = max.map(|max| len <= max).unwrap_or(true);
            if min_ok && max_ok {
                Ok(())
            } else {
                Err(match (min, max) {
                    (Some(min), Some(max)) => {
                        format!("expected a string of length {min}..={max}")
                    }
                    (Some(min), None) => format!("expected a string of at least {min} characters"),
                    (None, Some(max)) => format!("expected a string of at most {max} characters"),
                    (None, None) => "expected a string".to_string(),
                })
            }
        }
        ValueType::Enum(values) => {
            if values.iter().any(|allowed| allowed == v) {
                Ok(())
            } else {
                Err(format!("expected one of: {}", values.join(", ")))
            }
        }
        ValueType::Regex(pattern) => {
            let re = regex::Regex::new(pattern)
                .map_err(|e| format!("invalid regex `{pattern}` in configuration: {e}"))?;
            if re.is_match(v) {
                Ok(())
            } else {
                Err(format!("expected a value matching /{pattern}/"))
            }
        }
        ValueType::Range { min, max } => {
            let number = v
                .parse::<i64>()
                .map_err(|_| "expected an integer".to_string())?;
            let min_ok = min.map(|min| number >= min).unwrap_or(true);
            let max_ok = max.map(|max| number <= max).unwrap_or(true);
            if min_ok && max_ok {
                Ok(())
            } else {
                Err(match (min, max) {
                    (Some(min), Some(max)) => {
                        format!("expected an integer between {min} and {max}")
                    }
                    (Some(min), None) => format!("expected an integer >= {min}"),
                    (None, Some(max)) => format!("expected an integer <= {max}"),
                    (None, None) => "expected an integer".to_string(),
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_secret_names() {
        assert!(is_secret_name("STRIPE_SECRET_KEY"));
        assert!(is_secret_name("DB_PASSWORD"));
        assert!(is_secret_name("GITHUB_TOKEN"));
        assert!(is_secret_name("DATABASE_URL"));
        assert!(!is_secret_name("MONKEY"));
        assert!(!is_secret_name("PUBLIC_URL"));
    }

    #[test]
    fn detects_secret_values() {
        assert!(looks_like_secret(
            "ghp_abcdefghijklmnopqrstuvwxyz0123456789"
        ));
        assert!(looks_like_secret(
            "postgres://user:secret@db.local:5432/app"
        ));
        assert!(!looks_like_secret("https://example.com"));
        assert!(!looks_like_secret("short"));
    }

    #[test]
    fn placeholders_and_weak_values() {
        assert!(is_placeholder("your_api_key_here"));
        assert!(is_placeholder("<changeme>"));
        assert!(!is_placeholder("s3cr3t-value"));
        assert!(is_weak_value("postgres"));
        assert!(is_weak_value("changeme"));
        assert!(!is_weak_value("s3cr3t-value"));
    }

    #[test]
    fn infers_and_validates() {
        assert_eq!(infer_type("PORT", &[]), Some(ValueType::Port));
        assert_eq!(infer_type("API_URL", &[]), Some(ValueType::Url));
        assert_eq!(
            infer_type("NODE_ENV", &[]),
            Some(ValueType::Enum(vec![
                "development".into(),
                "test".into(),
                "production".into()
            ]))
        );
        assert!(validate(&ValueType::Port, "3000").is_ok());
        assert!(validate(&ValueType::Port, "70000").is_err());
        assert!(validate(&ValueType::Bool, "TRUE").is_ok());
        assert!(validate(&ValueType::Bool, "yes").is_err());
        assert!(validate(&ValueType::Url, "http://localhost:3000").is_ok());
        assert!(validate(&ValueType::Url, "localhost:3000").is_err());
        let regex = ValueType::Regex("^[a-z]+$".into());
        assert!(validate(&regex, "abc").is_ok());
        assert!(validate(&regex, "ABC").is_err());
        let range = ValueType::Range {
            min: Some(1),
            max: Some(10),
        };
        assert!(validate(&range, "5").is_ok());
        assert!(validate(&range, "11").is_err());
        assert!(validate(&range, "x").is_err());
        assert!(validate(&ValueType::Duration, "15m").is_ok());
        assert!(validate(&ValueType::Duration, "5000ms").is_ok());
        assert!(validate(&ValueType::Duration, "15 minutes").is_err());
        assert!(validate(&ValueType::Uuid, "123e4567-e89b-12d3-a456-426614174000").is_ok());
        assert!(validate(&ValueType::Uuid, "not-a-uuid").is_err());
        assert!(validate(&ValueType::Csv, "a, b, c").is_ok());
        assert!(validate(&ValueType::Csv, "a,,b").is_err());
        assert!(validate(&ValueType::Json, "{\"a\": 1}").is_ok());
        assert!(validate(&ValueType::Json, "{a: 1}").is_err());
        let len = ValueType::StringLength {
            min: Some(2),
            max: Some(5),
        };
        assert!(validate(&len, "abc").is_ok());
        assert!(validate(&len, "a").is_err());
        assert!(validate(&len, "abcdef").is_err());
    }

    #[test]
    fn secret_manager_references_are_not_secrets() {
        assert!(is_secret_reference("op://vault/item/field"));
        assert!(is_secret_reference("sops:encrypted"));
        assert!(is_secret_reference("vault://secret/data/app#token"));
        assert!(!is_secret_reference("postgres://user:pass@host/db"));
        assert!(is_secret_reference(
            "{{resolve:secretsmanager:prod/db:password}}"
        ));
        assert!(is_secret_reference("{{resolve:ssm:/app/token}}"));
        assert!(!value_is_sensitive("DB_PASSWORD", "op://vault/db/password"));
        assert!(!is_secret_reference("plain-value"));
    }

    #[test]
    fn sensitive_values() {
        assert!(value_is_sensitive("DB_PASSWORD", "s3cr3t-value"));
        assert!(!value_is_sensitive("DB_PASSWORD", "changeme"));
        assert!(!value_is_sensitive("DB_PASSWORD", "your_password_here"));
        assert!(value_is_sensitive("DATABASE_URL", "postgres://u:p@host/db"));
    }
}
