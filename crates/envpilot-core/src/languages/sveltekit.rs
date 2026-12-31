use super::{add_read, normalize};
use crate::code::CodeScan;
use crate::dotenv::line_starts;
use regex::Regex;
use std::sync::OnceLock;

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

#[cfg(test)]
mod tests {
    use super::*;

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
