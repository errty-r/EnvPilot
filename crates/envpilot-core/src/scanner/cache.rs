use crate::code::{CodeRead, CodeSection};
use crate::model::ReadRef;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub(super) const CACHE_VERSION: u32 = 9;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CacheEntry {
    pub(super) mtime_ns: u128,
    pub(super) size: u64,
    pub(super) reads: Vec<CodeRead>,
    pub(super) dynamic: Vec<ReadRef>,
    #[serde(default)]
    pub(super) hints: BTreeMap<String, String>,
    #[serde(default)]
    pub(super) sections: Vec<CodeSection>,
    #[serde(default)]
    pub(super) unknown_sections: Vec<ReadRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheFile {
    version: u32,
    #[serde(default)]
    constants_hash: String,
    entries: BTreeMap<String, CacheEntry>,
}

fn cache_path(root: &Path) -> PathBuf {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir);
    let key = blake3::hash(root.to_string_lossy().as_bytes())
        .to_hex()
        .to_string();
    base.join("envpilot")
        .join(&key[..16])
        .join("code-cache.json")
}

pub(super) fn load_cache(root: &Path, constants_hash: &str) -> BTreeMap<String, CacheEntry> {
    let path = cache_path(root);
    let Ok(text) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    match serde_json::from_str::<CacheFile>(&text) {
        Ok(file) if file.version == CACHE_VERSION && file.constants_hash == constants_hash => {
            file.entries
        }
        _ => BTreeMap::new(),
    }
}

pub(super) fn save_cache(
    root: &Path,
    entries: &BTreeMap<String, CacheEntry>,
    constants_hash: &str,
) {
    let path = cache_path(root);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let file = CacheFile {
        version: CACHE_VERSION,
        constants_hash: constants_hash.to_string(),
        entries: entries.clone(),
    };
    if let Ok(text) = serde_json::to_string(&file) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

pub(super) fn mtime_ns(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}
