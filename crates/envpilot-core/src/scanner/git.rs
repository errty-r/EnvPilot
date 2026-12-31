use super::SKIP_DIRS;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct GitInfo {
    pub is_repo: bool,
    /// Files tracked by git or untracked-but-not-ignored (i.e. would be committed).
    pub committable: HashSet<String>,
    pub tracked: HashSet<String>,
    /// Nested repository prefixes relative to the analyzed root (non-empty only when
    /// the root itself is not a git repository but contains nested repositories).
    repos: Vec<String>,
}

fn git_ls(repo: &Path, args: &[&str]) -> Option<Vec<String>> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(
        out.stdout
            .split(|b| *b == 0)
            .filter(|part| !part.is_empty())
            .map(|part| String::from_utf8_lossy(part).to_string())
            .collect(),
    )
}

fn collect_nested_repos(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    dirs.sort();
    for path in dirs {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || SKIP_DIRS.contains(&name) {
            continue;
        }
        if path.join(".git").exists() {
            out.push(path);
            continue;
        }
        collect_nested_repos(&path, depth + 1, out);
    }
}

impl GitInfo {
    pub fn discover(root: &Path) -> GitInfo {
        let mut info = GitInfo::default();
        if let Some(files) = git_ls(root, &["ls-files", "-z"]) {
            info.is_repo = true;
            for file in files {
                info.tracked.insert(file.clone());
                info.committable.insert(file);
            }
            if let Some(untracked) =
                git_ls(root, &["ls-files", "-z", "--others", "--exclude-standard"])
            {
                info.committable.extend(untracked);
            }
            return info;
        }

        let mut repos = Vec::new();
        collect_nested_repos(root, 0, &mut repos);
        if repos.is_empty() {
            return info;
        }
        info.is_repo = true;
        for repo in repos {
            let rel = repo.strip_prefix(root).unwrap_or(&repo);
            let prefix = if rel.as_os_str().is_empty() {
                String::new()
            } else {
                format!("{}/", rel.to_string_lossy().replace('\\', "/"))
            };
            info.repos.push(prefix.clone());
            if let Some(files) = git_ls(&repo, &["ls-files", "-z"]) {
                for file in files {
                    let path = format!("{prefix}{file}");
                    info.tracked.insert(path.clone());
                    info.committable.insert(path);
                }
            }
            if let Some(untracked) =
                git_ls(&repo, &["ls-files", "-z", "--others", "--exclude-standard"])
            {
                for file in untracked {
                    info.committable.insert(format!("{prefix}{file}"));
                }
            }
        }
        info
    }

    fn ignored_fallback(root: &Path, rel: &str) -> bool {
        let mut builder = ignore::gitignore::GitignoreBuilder::new(root);
        let _ = builder.add(root.join(".gitignore"));
        match builder.build() {
            Ok(gi) => gi.matched_path_or_any_parents(rel, false).is_ignore(),
            Err(_) => false,
        }
    }

    /// Whether a relative path would be committed. Falls back to `.gitignore` matching
    /// when the project is not a git repository, and for workspace files outside
    /// nested repositories.
    pub fn is_committable(&self, root: &Path, rel: &str) -> bool {
        if self.is_repo {
            if self.repos.is_empty()
                || self.repos.iter().any(|prefix| {
                    prefix.is_empty()
                        || rel == prefix.trim_end_matches('/')
                        || rel.starts_with(prefix)
                })
            {
                return self.committable.contains(rel);
            }
        }
        !Self::ignored_fallback(root, rel)
    }
}
