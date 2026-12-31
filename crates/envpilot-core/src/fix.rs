//! Generates reviewable fixes (as text edits) from findings and applies them safely.

use crate::config::Config;
use crate::model::{AnalysisResult, Finding, Fix, TextEdit};
use crate::scanner::ConfigSources;
use crate::values::{is_placeholder, is_secret_name, looks_like_secret, value_is_sensitive};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    pub applied: usize,
    pub files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
    pub errors: Vec<String>,
}

fn name_default(key: &str) -> Option<String> {
    let u = key.to_ascii_uppercase();
    if u == "NODE_ENV" {
        return Some("development".into());
    }
    if u == "PORT" || u.ends_with("_PORT") {
        return Some("3000".into());
    }
    if u.ends_with("_HOST") {
        return Some("localhost".into());
    }
    if u == "DEBUG"
        || u.ends_with("_DEBUG")
        || u.starts_with("ENABLE_")
        || u.starts_with("DISABLE_")
        || u.starts_with("IS_")
        || u.starts_with("HAS_")
        || u.ends_with("_ENABLED")
    {
        return Some("false".into());
    }
    if u == "EMAIL" || u.ends_with("_EMAIL") {
        return Some("dev@example.com".into());
    }
    None
}

fn generated_secret(root: &Path, key: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let hash = blake3::hash(format!("{}|{}|{}", root.display(), key, nanos).as_bytes());
    hash.to_hex().chars().take(32).collect()
}

fn dirname_of(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("")
}

fn ancestor_score(file: Option<&str>, candidate: &str) -> Option<usize> {
    let file = file?;
    let dir = dirname_of(candidate);
    if dir.is_empty() {
        Some(0)
    } else if file == candidate || file.starts_with(&format!("{dir}/")) {
        Some(dir.len())
    } else {
        None
    }
}

/// Chooses the example file belonging to the same nested project as `from_file`.
fn nearest_example<'a>(
    sources: &'a ConfigSources,
    from_file: Option<&str>,
) -> Option<&'a crate::scanner::DotenvSource> {
    let candidates: Vec<&crate::scanner::DotenvSource> = sources
        .dotenv
        .iter()
        .filter(|src| src.role == "example")
        .collect();
    if candidates.len() == 1 {
        return candidates.first().copied();
    }
    let mut best: Option<(usize, &crate::scanner::DotenvSource)> = None;
    for src in candidates {
        if let Some(score) = ancestor_score(from_file, &src.rel) {
            if best.is_none_or(|(best_score, _)| score > best_score) {
                best = Some((score, src));
            }
        }
    }
    best.map(|(_, src)| src)
}

fn nearest_local<'a>(
    sources: &'a ConfigSources,
    from_file: Option<&str>,
) -> Option<&'a crate::scanner::DotenvSource> {
    let project_dir = from_file.map(dirname_of).unwrap_or("");
    let candidates: Vec<&crate::scanner::DotenvSource> = sources
        .dotenv
        .iter()
        .filter(|src| src.role == "local" && dirname_of(&src.rel) == project_dir)
        .collect();
    candidates
        .iter()
        .find(|src| src.rel.ends_with("/.env.local") || src.rel == ".env.local")
        .copied()
        .or_else(|| {
            candidates
                .iter()
                .find(|src| src.rel.ends_with("/.env") || src.rel == ".env")
                .copied()
        })
        .or_else(|| candidates.first().copied())
}

fn example_raw_value(
    sources: &ConfigSources,
    key: &str,
    from_file: Option<&str>,
) -> Option<String> {
    nearest_example(sources, from_file)
        .and_then(|src| src.parsed.entries.iter().find(|e| e.key == key))
        .map(|e| e.value.clone())
}

fn local_default(
    root: &Path,
    key: &str,
    vt: Option<&crate::model::ValueType>,
    example: Option<&str>,
) -> (String, bool) {
    if let Some(v) = name_default(key) {
        return (v, true);
    }
    if let Some(ex) = example {
        let t = ex.trim();
        if !t.is_empty()
            && !is_placeholder(ex)
            && !looks_like_secret(ex)
            && !value_is_sensitive(key, ex)
            && !ex.contains('$')
        {
            return (ex.to_string(), true);
        }
    }
    if is_secret_name(key) {
        return (generated_secret(root, key), false);
    }
    if let Some(vt) = vt {
        use crate::model::ValueType::*;
        match vt {
            String => {}
            Int => return ("0".into(), false),
            Port => return ("3000".into(), true),
            Url => return ("http://localhost:3000".into(), false),
            Bool => return ("false".into(), true),
            Email => return ("dev@example.com".into(), true),
            Enum(values) => {
                if let Some(first) = values.first() {
                    return (first.clone(), false);
                }
            }
            Regex(_) => {}
            Range { min, .. } => return (min.unwrap_or(0).to_string(), min.is_some()),
            Duration => return ("15m".into(), false),
            Uuid => return ("00000000-0000-0000-0000-000000000000".into(), false),
            Csv => return ("value".into(), false),
            Json => return ("{}".into(), true),
            StringLength { .. } => return ("value".into(), false),
        }
    }
    (String::new(), true)
}

fn make_fix(
    rule: &str,
    title: String,
    file: &str,
    line: Option<u32>,
    safety: &str,
    edits: Vec<TextEdit>,
) -> Fix {
    let payload = serde_json::json!({
        "rule": rule,
        "title": title,
        "file": file,
        "edits": edits,
    });
    let hash = blake3::hash(payload.to_string().as_bytes())
        .to_hex()
        .to_string();
    Fix {
        id: hash[..12].to_string(),
        rule: rule.to_string(),
        title,
        file: file.to_string(),
        line,
        safety: safety.to_string(),
        edits,
    }
}

fn append_edit(content_len: usize, content: &str, line: &str) -> TextEdit {
    let mut new_text = String::new();
    if !content.is_empty() && !content.ends_with('\n') {
        new_text.push('\n');
    }
    new_text.push_str(line);
    new_text.push('\n');
    TextEdit {
        start: content_len,
        end: content_len,
        new_text,
    }
}

/// Adds fixes to applicable findings. Returns the fixes and findings with `fix_id` set.
pub fn build_fixes(
    root: &Path,
    config: &Config,
    sources: &ConfigSources,
    mut findings: Vec<Finding>,
) -> (Vec<Fix>, Vec<Finding>) {
    let mut fixes: Vec<Fix> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for finding in &mut findings {
        let Some(var) = finding.variable.clone() else {
            continue;
        };
        let built: Option<(Fix, bool)> = match finding.rule.as_str() {
            "missing-example" => {
                nearest_example(sources, finding.file.as_deref()).and_then(|src| {
                    let path = src.rel.as_str();
                    let default = name_default(&var).unwrap_or_default();
                    let line = if default.is_empty() {
                        format!("{var}=")
                    } else {
                        format!("{var}={default}")
                    };
                    let edit = append_edit(src.content.len(), &src.content, &line);
                    Some((
                        make_fix(
                            &finding.rule,
                            format!("Add `{var}` to {path}"),
                            path,
                            None,
                            "review",
                            vec![edit],
                        ),
                        true,
                    ))
                })
            }
            "missing-local" => nearest_local(sources, finding.file.as_deref()).and_then(|src| {
                let target = src.rel.clone();
                let example = example_raw_value(sources, &var, Some(&target));
                let vt = config
                    .types
                    .get(&var)
                    .and_then(|spec| spec.to_value_type().ok());
                let (value, known) = local_default(root, &var, vt.as_ref(), example.as_deref());
                let edit = append_edit(src.content.len(), &src.content, &format!("{var}={value}"));
                Some((
                    make_fix(
                        &finding.rule,
                        format!("Add `{var}` to {target}"),
                        &target,
                        None,
                        if known { "safe" } else { "review" },
                        vec![edit],
                    ),
                    true,
                ))
            }),
            _ => None,
        };
        if let Some((fix, attach)) = built {
            if seen.insert(fix.id.clone()) {
                fixes.push(fix.clone());
            }
            if attach {
                finding.fix_id = Some(fix.id);
            }
        }
    }

    (fixes, findings)
}

fn safe_relative(root: &Path, rel: &str) -> Option<PathBuf> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        return None;
    }
    if !rel_path
        .components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return None;
    }
    Some(root.join(rel_path))
}

fn backups_base(root: &Path) -> PathBuf {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir);
    let key = blake3::hash(root.to_string_lossy().as_bytes())
        .to_hex()
        .to_string();
    base.join("envpilot").join(&key[..16]).join("backups")
}

/// Applies the selected fixes from an analysis result. Files are written atomically,
/// and a backup of every modified file is stored outside the project.
pub fn apply_fixes(
    root: &Path,
    result: &AnalysisResult,
    ids: &[String],
    backup: bool,
) -> ApplyOutcome {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut outcome = ApplyOutcome {
        applied: 0,
        files: Vec::new(),
        backup_dir: None,
        errors: Vec::new(),
    };
    if ids.is_empty() {
        outcome.errors.push("no fixes selected".into());
        return outcome;
    }
    let by_id: BTreeMap<&str, &Fix> = result.fixes.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut grouped: BTreeMap<String, Vec<&Fix>> = BTreeMap::new();
    for id in ids {
        match by_id.get(id.as_str()) {
            Some(fix) => grouped.entry(fix.file.clone()).or_default().push(fix),
            None => outcome.errors.push(format!(
                "fix `{id}` is not available (files may have changed)"
            )),
        }
    }
    if grouped.is_empty() {
        return outcome;
    }
    let backup_root = backups_base(&root).join(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis().to_string())
            .unwrap_or_else(|_| "now".into()),
    );

    for (file, file_fixes) in &grouped {
        let Some(abs) = safe_relative(&root, file) else {
            outcome
                .errors
                .push(format!("refusing to write outside the project: {file}"));
            continue;
        };
        let Ok(content) = std::fs::read_to_string(&abs) else {
            outcome.errors.push(format!("cannot read {file}"));
            continue;
        };
        let mut edits: Vec<(usize, usize, &str)> = Vec::new();
        for fix in file_fixes {
            for e in &fix.edits {
                edits.push((e.start, e.end, e.new_text.as_str()));
            }
        }
        edits.sort_by_key(|(start, _, _)| *start);

        let mut new_content = String::new();
        let mut cursor = 0usize;
        let mut conflict: Option<String> = None;
        for (start, end, text) in &edits {
            if *start < cursor
                || *end < *start
                || *end > content.len()
                || !content.is_char_boundary(*start)
                || !content.is_char_boundary(*end)
            {
                conflict = Some(format!("edits for {file} overlap or are out of date"));
                break;
            }
            new_content.push_str(&content[cursor..*start]);
            new_content.push_str(text);
            cursor = *end;
        }
        if let Some(err) = conflict {
            outcome.errors.push(err);
            continue;
        }
        new_content.push_str(&content[cursor..]);

        if backup {
            let backup_file = backup_root.join(file);
            if let Some(parent) = backup_file.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if std::fs::write(&backup_file, &content).is_ok() {
                outcome.backup_dir = Some(backup_root.to_string_lossy().to_string());
            }
        }

        let tmp = abs.with_file_name(format!(
            ".{}.envpilot-{}.tmp",
            abs.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
            std::process::id()
        ));
        let write_result = std::fs::write(&tmp, &new_content).and_then(|_| {
            if let Ok(meta) = std::fs::metadata(&abs) {
                let _ = std::fs::set_permissions(&tmp, meta.permissions());
            }
            std::fs::rename(&tmp, &abs)
        });
        match write_result {
            Ok(()) => {
                outcome.applied += file_fixes.len();
                outcome.files.push(file.clone());
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                outcome.errors.push(format!("cannot write {file}: {e}"));
            }
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn append_edit_adds_newline_when_missing() {
        let e = append_edit(5, "A=1\nB", "C=3");
        assert_eq!(e.new_text, "\nC=3\n");
        let e = append_edit(4, "A=1\n", "C=3");
        assert_eq!(e.new_text, "C=3\n");
    }
}
