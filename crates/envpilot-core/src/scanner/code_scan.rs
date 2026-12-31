use super::cache::{CacheEntry, load_cache, mtime_ns, save_cache};
use super::config_files::read_text;
use super::metadata::{collect_csharp_constants_from_files, collect_csharp_options_from_files};
use super::{CODE_EXTENSIONS, SKIP_DIRS};
use crate::code::{CodeScan, may_read_env, scan_any};
use ignore::WalkBuilder;
use oxc_span::SourceType;
use rayon::prelude::*;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn is_code_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| CODE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn collect_code_files(root: &Path, exclude: &[String]) -> Vec<(String, PathBuf)> {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(true)
        .parents(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false);
    let skip: Vec<String> = SKIP_DIRS.iter().map(|s| s.to_string()).collect();
    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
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
        let path = entry.path();
        if !is_code_file(path) {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if exclude.iter().any(|prefix| {
            let p = prefix.trim_end_matches('/');
            rel == p || rel.starts_with(&format!("{p}/"))
        }) {
            continue;
        }
        files.push((rel, path.to_path_buf()));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

/// Scans JS/TS sources for environment reads, reusing cached results when file
/// metadata is unchanged. Results are sorted and deterministic.
pub fn scan_code(root: &Path, exclude: &[String]) -> CodeScan {
    let files = collect_code_files(root, exclude);
    let csharp_constants = collect_csharp_constants_from_files(&files);
    let csharp_options = collect_csharp_options_from_files(&files);
    let constants_hash = {
        let mut text = String::new();
        for (key, value) in &csharp_constants {
            text.push_str(key);
            text.push('=');
            text.push_str(value);
            text.push('\n');
        }
        for (class_name, props) in &csharp_options {
            text.push_str(class_name);
            for (prop, hint) in props {
                text.push('|');
                text.push_str(prop);
                text.push(':');
                text.push_str(hint.unwrap_or(""));
            }
            text.push('\n');
        }
        blake3::hash(text.as_bytes()).to_hex().to_string()
    };
    let cache = load_cache(root, &constants_hash);
    let cache_ref = &cache;

    let processed: Vec<Option<(String, CacheEntry)>> = files
        .par_iter()
        .map(|(rel, path)| {
            let meta = std::fs::metadata(path).ok()?;
            let mtime = mtime_ns(&meta);
            let size = meta.len();
            if let Some(entry) = cache_ref.get(rel) {
                if entry.mtime_ns == mtime && entry.size == size {
                    return Some((rel.clone(), entry.clone()));
                }
            }
            let content = read_text(path)?;
            let (reads, dynamic, hints, sections, unknown_sections) = if may_read_env(&content) {
                let source_type = SourceType::from_path(path).unwrap_or_else(|_| SourceType::tsx());
                let scan = scan_any(
                    rel,
                    &content,
                    source_type,
                    &csharp_constants,
                    &csharp_options,
                );
                (
                    scan.reads,
                    scan.dynamic,
                    scan.hints,
                    scan.sections,
                    scan.unknown_sections,
                )
            } else {
                (
                    Vec::new(),
                    Vec::new(),
                    BTreeMap::new(),
                    Vec::new(),
                    Vec::new(),
                )
            };
            Some((
                rel.clone(),
                CacheEntry {
                    mtime_ns: mtime,
                    size,
                    reads,
                    dynamic,
                    hints,
                    sections,
                    unknown_sections,
                },
            ))
        })
        .collect();

    let mut new_cache: BTreeMap<String, CacheEntry> = BTreeMap::new();
    let mut all = CodeScan::default();
    for item in processed.into_iter().flatten() {
        let (rel, entry) = item;
        all.reads.extend(entry.reads.iter().cloned());
        all.dynamic.extend(entry.dynamic.iter().cloned());
        all.sections.extend(entry.sections.iter().cloned());
        all.unknown_sections
            .extend(entry.unknown_sections.iter().cloned());
        for (name, hint) in &entry.hints {
            all.hints
                .entry(name.clone())
                .or_insert_with(|| hint.clone());
        }
        new_cache.insert(rel, entry);
    }
    let changed = new_cache.len() != cache_ref.len()
        || new_cache
            .iter()
            .any(|(rel, entry)| match cache_ref.get(rel) {
                Some(old) => old.mtime_ns != entry.mtime_ns || old.size != entry.size,
                None => true,
            });
    if changed {
        save_cache(root, &new_cache, &constants_hash);
    }

    all.reads.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.name.cmp(&b.name))
    });
    all.dynamic.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
    });
    all.sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.prefix.cmp(&b.prefix))
    });
    all.unknown_sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.source.cmp(&b.source))
    });
    all
}
