use super::SKIP_DIRS;
use super::config_files::{is_excluded_path, read_text};
use ignore::WalkBuilder;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn walk_metadata_files(root: &Path, exclude: &[String]) -> Vec<(String, PathBuf)> {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .parents(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .follow_links(false);
    let skip: Vec<String> = SKIP_DIRS
        .iter()
        .map(|s| s.to_string())
        .chain([".git", ".hg", ".svn"].into_iter().map(str::to_string))
        .collect();
    let exclude_filter = exclude.to_vec();
    let walk_root = root.to_path_buf();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
        }
        let Ok(rel) = entry.path().strip_prefix(&walk_root) else {
            return true;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if is_excluded_path(&rel, &exclude_filter) {
            return false;
        }
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            let name = entry.file_name().to_string_lossy();
            if skip.iter().any(|s| s == name.as_ref()) {
                return false;
            }
        }
        true
    });
    let mut files = Vec::new();
    for entry in builder.build().flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if is_excluded_path(&rel, exclude) {
            continue;
        }
        files.push((rel, entry.path().to_path_buf()));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

fn flatten_json(
    prefix: &str,
    value: &serde_json::Value,
    out: &mut BTreeMap<String, serde_json::Value>,
) {
    if let Some(map) = value.as_object() {
        for (key, child) in map {
            let next = if prefix.is_empty() {
                key.clone()
            } else {
                format!("{prefix}__{key}")
            };
            flatten_json(&next, child, out);
        }
    } else if !prefix.is_empty() {
        out.insert(prefix.to_string(), value.clone());
    }
}

/// Reads appsettings*.json files and returns flattened keys per file.
pub fn discover_appsettings_entries(
    root: &Path,
    exclude: &[String],
) -> Vec<(String, BTreeMap<String, serde_json::Value>)> {
    let mut entries = Vec::new();
    for (rel, path) in walk_metadata_files(root, exclude) {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = name.to_ascii_lowercase();
        if !(lower == "appsettings.json"
            || (lower.starts_with("appsettings.") && lower.ends_with(".json")))
        {
            continue;
        }
        let Some(content) = read_text(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&content) else {
            continue;
        };
        let mut flattened = BTreeMap::new();
        flatten_json("", &value, &mut flattened);
        entries.push((rel, flattened));
    }
    entries.sort_by(|(a, _), (b, _)| {
        let key = |rel: &str| {
            let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
            let priority = if name.eq_ignore_ascii_case("appsettings.json") {
                0
            } else {
                1
            };
            (dir.to_string(), priority, name.to_lowercase())
        };
        key(a).cmp(&key(b))
    });
    entries
}

/// Reads appsettings*.json files and flattens JSON paths (`Section:Property`)
/// into double-underscore environment variable names (`Section__Property`).
pub fn discover_appsettings(
    root: &Path,
    exclude: &[String],
) -> BTreeMap<String, serde_json::Value> {
    let mut out = BTreeMap::new();
    for (_, flattened) in discover_appsettings_entries(root, exclude) {
        out.extend(flattened);
    }
    out
}

fn package_re_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(r#"(?i)<PackageReference[^>]*\b(?:Include|Update)\s*=\s*"([^"]+)""#)
            .unwrap()
    })
}

fn package_library_vars(package: &str) -> &'static [&'static str] {
    match package.to_ascii_lowercase().as_str() {
        "mediatr" => &["MEDIATR_LICENSE_KEY"],
        _ => &[],
    }
}

/// Maps known .NET PackageReference entries to environment variables read by
/// those libraries (e.g. MediatR -> MEDIATR_LICENSE_KEY).
pub fn discover_library_vars(root: &Path, exclude: &[String]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (rel, path) in walk_metadata_files(root, exclude) {
        if !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("csproj"))
        {
            continue;
        }
        let Some(content) = read_text(&path) else {
            continue;
        };
        for caps in package_re_re().captures_iter(&content) {
            let package = caps[1].split('/').next().unwrap_or("").trim();
            for var in package_library_vars(package) {
                out.push(((*var).to_string(), rel.clone()));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

pub(super) fn collect_csharp_options_from_files(
    files: &[(String, PathBuf)],
) -> crate::languages::CsharpOptions {
    let mut options = crate::languages::CsharpOptions::new();
    for (rel, path) in files {
        if !std::path::Path::new(rel)
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cs"))
        {
            continue;
        }
        if let Some(content) = read_text(path) {
            for (class_name, mut props) in crate::languages::collect_csharp_options(&content) {
                let entry = options.entry(class_name).or_default();
                for property in props.drain(..) {
                    if !entry.iter().any(|(key, _)| key == &property.0) {
                        entry.push(property);
                    }
                }
            }
        }
    }
    options
}

pub(super) fn collect_csharp_constants_from_files(
    files: &[(String, PathBuf)],
) -> BTreeMap<String, String> {
    let mut constants = BTreeMap::new();
    for (rel, path) in files {
        if !std::path::Path::new(rel)
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cs"))
        {
            continue;
        }
        if let Some(content) = read_text(path) {
            constants.extend(crate::languages::collect_csharp_constants(&content));
        }
    }
    constants
}
