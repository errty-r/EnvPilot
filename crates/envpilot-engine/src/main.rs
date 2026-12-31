//! EnvPilot engine: a native binary that analyzes a project and exposes the result
//! either as one-shot JSON (`analyze`) or over an NDJSON JSON-RPC session (`serve`).

use envpilot_core::doctor::run_doctor;
use envpilot_core::envfiles::{diff_env_files, sync_env_files};
use envpilot_core::fix::apply_fixes;
use envpilot_core::generate::generate_env_example;
use envpilot_core::model::PROTOCOL_VERSION;
use envpilot_core::rules::all_rules;
use envpilot_core::suppress::add_ignore;
use envpilot_core::yaml;
use envpilot_core::{AnalyzeOptions, analyze_project, analyze_project_with_options};
use notify::{RecursiveMode, Watcher};
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

fn version_json() -> Value {
    json!({
        "name": "envpilot-engine",
        "version": ENGINE_VERSION,
        "protocolVersion": PROTOCOL_VERSION,
    })
}

fn root_from_params(params: &Value) -> PathBuf {
    params
        .get("root")
        .and_then(|r| r.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn analyze_value(params: &Value) -> Result<Value, String> {
    let root = root_from_params(params);
    if !root.is_dir() {
        return Err(format!("project root does not exist: {}", root.display()));
    }
    let options = analyze_options(params);
    let result = analyze_project_with_options(&root, &options);
    serde_json::to_value(result).map_err(|e| format!("cannot serialize result: {e}"))
}

fn analyze_options(params: &Value) -> AnalyzeOptions {
    AnalyzeOptions {
        config_path: params
            .get("config")
            .and_then(|v| v.as_str())
            .map(PathBuf::from),
        project: params
            .get("project")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    }
}

struct WatchHandle {
    stop: Arc<AtomicBool>,
}

fn start_watch(root: &Path, out: Arc<Mutex<std::io::Stdout>>) -> Result<WatchHandle, String> {
    let root = root
        .canonicalize()
        .map_err(|e| format!("cannot resolve project root {}: {e}", root.display()))?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = stop.clone();
    let watch_root = root.clone();

    // Set up the watcher before returning so errors (e.g. too many watches) surface
    // as an RPC error instead of silently producing no updates.
    let (tx, rx) = std::sync::mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(move |res| {
        let _ = tx.send(res);
    })
    .map_err(|e| format!("cannot create file watcher: {e}"))?;
    watcher
        .watch(&watch_root, RecursiveMode::Recursive)
        .map_err(|e| format!("cannot watch {}: {e}", watch_root.display()))?;

    std::thread::spawn(move || {
        let _watcher = watcher;
        loop {
            if stop_thread.load(Ordering::Relaxed) {
                break;
            }
            match rx.recv_timeout(std::time::Duration::from_millis(200)) {
                Ok(_event) => {
                    // Debounce: drain the burst of events editors produce on save.
                    let deadline =
                        std::time::Instant::now() + std::time::Duration::from_millis(120);
                    while std::time::Instant::now() < deadline {
                        if stop_thread.load(Ordering::Relaxed) {
                            return;
                        }
                        if rx
                            .recv_timeout(std::time::Duration::from_millis(20))
                            .is_err()
                        {
                            break;
                        }
                    }
                    let result = analyze_project(&watch_root);
                    if stop_thread.load(Ordering::Relaxed) {
                        return;
                    }
                    if let Ok(payload) = serde_json::to_value(result) {
                        let notification = json!({
                            "jsonrpc": "2.0",
                            "method": "analysis.updated",
                            "params": payload,
                        });
                        if let Ok(mut stdout) = out.lock() {
                            let _ = writeln!(stdout, "{notification}");
                            let _ = stdout.flush();
                        }
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });

    Ok(WatchHandle { stop })
}

struct Server {
    out: Arc<Mutex<std::io::Stdout>>,
    watch: Option<WatchHandle>,
}

impl Server {
    fn handle(&mut self, method: &str, params: &Value) -> Result<Value, (i64, String)> {
        match method {
            "initialize" => Ok(json!({
                "protocolVersion": PROTOCOL_VERSION,
                "engineVersion": ENGINE_VERSION,
                "capabilities": { "watch": true, "fixApply": true },
            })),
            "analyze" => analyze_value(params).map_err(|e| (-32000, e)),
            "fix.apply" => {
                let root = root_from_params(params);
                if !root.is_dir() {
                    return Err((
                        -32000,
                        format!("project root does not exist: {}", root.display()),
                    ));
                }
                let ids: Vec<String> = params
                    .get("ids")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                let backup = params
                    .get("backup")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                let options = analyze_options(params);
                let fresh = analyze_project_with_options(&root, &options);
                let outcome = apply_fixes(&root, &fresh, &ids, backup);
                let result = analyze_project_with_options(&root, &options);
                let outcome_value =
                    serde_json::to_value(outcome).map_err(|e| (-32000, e.to_string()))?;
                let result_value =
                    serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))?;
                Ok(json!({ "outcome": outcome_value, "result": result_value }))
            }
            "rules.list" => Ok(json!({ "rules": all_rules() })),
            "env.diff" => {
                let left = params
                    .get("left")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| (-32000, "env.diff requires `left`".to_string()))?;
                let right = params
                    .get("right")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| (-32000, "env.diff requires `right`".to_string()))?;
                let result =
                    diff_env_files(Path::new(left), Path::new(right)).map_err(|e| (-32000, e))?;
                serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))
            }
            "env.sync" => {
                let source = params
                    .get("source")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| (-32000, "env.sync requires `source`".to_string()))?;
                let target = params
                    .get("target")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| (-32000, "env.sync requires `target`".to_string()))?;
                let write = params
                    .get("write")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let result = sync_env_files(Path::new(source), Path::new(target), write)
                    .map_err(|e| (-32000, e))?;
                serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))
            }
            "doctor" => {
                let root = root_from_params(params);
                if !root.is_dir() {
                    return Err((
                        -32000,
                        format!("project root does not exist: {}", root.display()),
                    ));
                }
                let result = run_doctor(&root).map_err(|e| (-32000, e))?;
                serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))
            }
            "env.generate" => {
                let root = root_from_params(params);
                if !root.is_dir() {
                    return Err((
                        -32000,
                        format!("project root does not exist: {}", root.display()),
                    ));
                }
                let write = params
                    .get("write")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let generation = generate_env_example(&root, write).map_err(|e| (-32000, e))?;
                let result = analyze_project(&root);
                let generation =
                    serde_json::to_value(generation).map_err(|e| (-32000, e.to_string()))?;
                let result = serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))?;
                Ok(json!({ "generation": generation, "result": result }))
            }
            "rule.ignore" => {
                let root = root_from_params(params);
                if !root.is_dir() {
                    return Err((
                        -32000,
                        format!("project root does not exist: {}", root.display()),
                    ));
                }
                let rule = params
                    .get("rule")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let variable = params.get("variable").and_then(|v| v.as_str());
                let project = params
                    .get("project")
                    .and_then(|v| v.as_str())
                    .map(|p| p.trim().trim_matches('/').to_string())
                    .filter(|p| !p.is_empty());
                let project_dir = if let Some(project) = &project {
                    let rel = Path::new(project);
                    if rel.is_absolute()
                        || rel.components().any(|component| {
                            !matches!(
                                component,
                                std::path::Component::Normal(_) | std::path::Component::CurDir
                            )
                        })
                    {
                        return Err((-32000, "invalid project path".to_string()));
                    }
                    let dir = root.join(rel);
                    if !dir.is_dir() {
                        return Err((
                            -32000,
                            format!("project directory does not exist: {}", dir.display()),
                        ));
                    }
                    dir
                } else {
                    root.clone()
                };
                let mut outcome =
                    add_ignore(&project_dir, &rule, variable).map_err(|e| (-32000, e))?;
                if let Some(project) = &project {
                    outcome.file = format!("{project}/{}", outcome.file);
                }
                let options = AnalyzeOptions {
                    config_path: None,
                    project,
                };
                let result = analyze_project_with_options(&root, &options);
                let result_value =
                    serde_json::to_value(result).map_err(|e| (-32000, e.to_string()))?;
                Ok(json!({
                    "file": outcome.file,
                    "entry": outcome.entry,
                    "added": outcome.added,
                    "result": result_value,
                }))
            }
            "watch.start" => {
                let root = root_from_params(params);
                if let Some(existing) = self.watch.take() {
                    existing.stop.store(true, Ordering::Relaxed);
                }
                let handle = start_watch(&root, self.out.clone()).map_err(|e| (-32000, e))?;
                self.watch = Some(handle);
                Ok(json!({ "watching": true, "root": root.to_string_lossy() }))
            }
            "watch.stop" => {
                if let Some(existing) = self.watch.take() {
                    existing.stop.store(true, Ordering::Relaxed);
                }
                Ok(json!({ "watching": false }))
            }
            "shutdown" => {
                if let Some(existing) = self.watch.take() {
                    existing.stop.store(true, Ordering::Relaxed);
                }
                Ok(json!({ "ok": true }))
            }
            other => Err((-32601, format!("unknown method `{other}`"))),
        }
    }
}

fn serve() -> i32 {
    let stdin = std::io::stdin();
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let mut server = Server {
        out: out.clone(),
        watch: None,
    };

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("parse error: {e}") },
                });
                if let Ok(mut stdout) = out.lock() {
                    let _ = writeln!(stdout, "{err}");
                    let _ = stdout.flush();
                }
                continue;
            }
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let method = request.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let params = request.get("params").cloned().unwrap_or(Value::Null);
        let is_notification = request.get("id").is_none();
        let response = match server.handle(method, &params) {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message)) => {
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
            }
        };
        if !is_notification {
            if let Ok(mut stdout) = out.lock() {
                let _ = writeln!(stdout, "{response}");
                let _ = stdout.flush();
            }
        }
        if method == "shutdown" {
            break;
        }
    }
    if let Some(existing) = server.watch.take() {
        existing.stop.store(true, Ordering::Relaxed);
    }
    0
}

fn print_help() {
    println!(
        "envpilot-engine {ENGINE_VERSION} (protocol v{PROTOCOL_VERSION})\n\n\
USAGE:\n  envpilot-engine analyze [ROOT]   Analyze a project and print JSON\n  \
envpilot-engine serve            JSON-RPC over stdio (NDJSON)\n  \
envpilot-engine version          Print version information\n  \
envpilot-engine check-config     Validate the YAML parser round-trip (debug)"
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(|s| s.as_str()) {
        Some("analyze") => {
            let root = args.get(1).cloned().unwrap_or_else(|| ".".into());
            let value = match analyze_value(&json!({ "root": root })) {
                Ok(v) => v,
                Err(e) => {
                    eprintln!("error: {e}");
                    std::process::exit(2);
                }
            };
            println!(
                "{}",
                serde_json::to_string(&value).unwrap_or_else(|_| "{}".into())
            );
            0
        }
        Some("serve") => serve(),
        Some("version") | Some("--version") | Some("-V") => {
            println!("{}", version_json());
            0
        }
        Some("check-config") => {
            let root = args.get(1).cloned().unwrap_or_else(|| ".".into());
            let path = Path::new(&root);
            let content = std::fs::read_to_string(path).unwrap_or_default();
            match yaml::parse(&content) {
                Ok(_) => {
                    println!("ok");
                    0
                }
                Err(e) => {
                    eprintln!("{}:{}: {}", e.line, e.col, e.message);
                    1
                }
            }
        }
        Some("-h") | Some("--help") | Some("help") | None => {
            print_help();
            0
        }
        Some(other) => {
            eprintln!("unknown command `{other}`\n");
            print_help();
            2
        }
    };
    std::process::exit(code);
}
