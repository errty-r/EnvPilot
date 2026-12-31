//! Analysis orchestration: load config and sources, build variable occurrences, run
//! rules and generate fixes.

mod ctx;
mod rules;

use crate::fix;
use crate::model::{
    AnalysisResult, Finding, Occurrence, ReadRef, Severity, SourceFile, Summary, ValueType,
    VariableReport,
};
use crate::scanner::GitInfo;
use crate::sources::{Origin, RawDecl};
use crate::values::{
    infer_type, is_placeholder, is_weak_value, looks_like_secret, mask_secret, value_is_sensitive,
};
use crate::{config::Config, dockerfile, k8s, scanner};
use ctx::{
    Acc, Ctx, alias_value, appsettings_value, classify_value, is_builtin_read, is_test_file,
    new_acc, source_rank,
};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Clone, Copy)]
enum PresenceTarget {
    Compose,
    Dockerfile,
    Kubernetes,
    Ci,
}

fn record_decl(
    vars: &mut BTreeMap<String, Acc>,
    decl: &RawDecl,
    presence: PresenceTarget,
    reference_state: bool,
) {
    let raw = decl.value.clone();
    let value_state = if reference_state && decl.reference {
        "reference"
    } else {
        match &raw {
            None => "unset",
            Some(value) if value.trim().is_empty() => "empty",
            Some(value) => classify_value(value),
        }
    };
    let secret = raw
        .as_deref()
        .is_some_and(|value| value_is_sensitive(&decl.var, value) || looks_like_secret(value));
    let shown = raw
        .clone()
        .map(|value| if secret { mask_secret(&value) } else { value });
    let occ = Occurrence {
        file: decl.file.clone(),
        line: decl.line,
        column: decl.column,
        source: decl.origin.as_str().to_string(),
        env_file: None,
        value: shown,
        value_state: value_state.to_string(),
        secret,
        service: decl.service.clone(),
    };
    let acc = new_acc(vars, &decl.var);
    match presence {
        PresenceTarget::Compose => acc.report.presence.compose = true,
        PresenceTarget::Dockerfile => acc.report.presence.dockerfile = true,
        PresenceTarget::Kubernetes => acc.report.presence.kubernetes = true,
        PresenceTarget::Ci => acc.report.presence.ci = true,
    }
    acc.items.push((occ, raw));
}

fn config_file_name(root: &Path) -> Option<String> {
    if root.join(crate::config::CONFIG_FILE_TOML).is_file() {
        Some(crate::config::CONFIG_FILE_TOML.to_string())
    } else if root.join(crate::config::CONFIG_FILE_JSON).is_file() {
        Some(crate::config::CONFIG_FILE_JSON.to_string())
    } else {
        None
    }
}

/// Analyzes a project rooted at `root` and returns a deterministic report.
pub fn analyze_project(root: &Path) -> AnalysisResult {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let root_str = root.to_string_lossy().to_string();
    let mut result = AnalysisResult::empty(&root_str);
    let mut config_findings: Vec<Finding> = Vec::new();

    let config = match Config::load(&root) {
        Ok(loaded) => loaded.config,
        Err(err) => {
            config_findings.push(Finding {
                rule: "config-error".into(),
                severity: Severity::Error,
                message: err.message,
                hint: Some(format!("Fix {} or remove it to use defaults", err.file)),
                variable: None,
                file: Some(err.file.into()),
                line: None,
                column: None,
                source: Some("config".into()),
                fix_id: None,
                project: None,
                config_source: Some(err.file.to_string()),
            });
            Config::default()
        }
    };
    let config_source = config_file_name(&root);

    let sources = scanner::discover_config_sources(&root, &config);
    let compose = scanner::scan_compose_sources(&sources.compose);
    let ci = scanner::scan_ci_sources(&root, &sources);
    let mut code = scanner::scan_code(&root, &config.exclude);
    let appsettings = scanner::discover_appsettings(&root, &config.exclude);
    for (name, file) in scanner::discover_library_vars(&root, &config.exclude) {
        code.reads.push(crate::code::CodeRead {
            name,
            file,
            line: 1,
            column: 1,
            source: "library:PackageReference".to_string(),
            optional: true,
        });
    }
    for name in &config.extra_variables {
        if !name.is_empty() {
            code.reads.push(crate::code::CodeRead {
                name: name.clone(),
                file: "envpilot.toml".to_string(),
                line: 1,
                column: 1,
                source: "config:extra-variable".to_string(),
                optional: true,
            });
        }
    }
    let git = GitInfo::discover(&root);

    let mut vars: BTreeMap<String, Acc> = BTreeMap::new();

    // Code reads. C# configuration reads are deferred until env sources are loaded so
    // their case-insensitive variable names can be matched to existing declarations.
    let mut required_read_vars: BTreeSet<String> = BTreeSet::new();
    let mut required_ci_vars: BTreeSet<String> = BTreeSet::new();
    let mut config_reads: Vec<&crate::code::CodeRead> = Vec::new();
    for read in &code.reads {
        if is_builtin_read(&read.source, &read.name) {
            continue;
        }
        if read.source.starts_with("csharp:config") {
            config_reads.push(read);
            continue;
        }
        let target_name =
            alias_value(&config.variable_aliases, &read.name).unwrap_or_else(|| read.name.clone());
        let acc = new_acc(&mut vars, &target_name);
        acc.report.reads.push(ReadRef {
            file: read.file.clone(),
            line: read.line,
            column: read.column,
            source: read.source.clone(),
        });
        acc.report.presence.code = true;
        if !read.optional {
            required_read_vars.insert(target_name.clone());
            if !is_test_file(&read.file) {
                required_ci_vars.insert(target_name);
            }
        }
    }

    // Dotenv files.
    for src in &sources.dotenv {
        let origin = if src.role == "example" {
            Origin::Example
        } else {
            Origin::Local
        };
        for entry in &src.parsed.entries {
            let secret =
                value_is_sensitive(&entry.key, &entry.value) || looks_like_secret(&entry.value);
            let shown = if secret {
                mask_secret(&entry.value)
            } else {
                entry.value.clone()
            };
            let occ = Occurrence {
                file: src.rel.clone(),
                line: entry.line,
                column: entry.column,
                source: origin.as_str().to_string(),
                env_file: Some(src.role.to_string()),
                value: Some(shown),
                value_state: classify_value(&entry.value).to_string(),
                secret,
                service: None,
            };
            let acc = new_acc(&mut vars, &entry.key);
            if src.role == "example" {
                acc.report.presence.example = true;
            } else {
                acc.report.presence.local = true;
            }
            acc.items.push((occ, Some(entry.value.clone())));
        }
        if src.role == "example" {
            for alt in &src.commented {
                let acc = new_acc(&mut vars, &alt.key);
                acc.report.presence.example = true;
            }
        }
    }

    // Compose declarations.
    for d in &compose.decls {
        record_decl(&mut vars, d, PresenceTarget::Compose, false);
    }
    let mut compose_required_vars: BTreeSet<String> = BTreeSet::new();
    for d in &compose.decls {
        if d.reference {
            compose_required_vars.insert(d.var.clone());
        }
    }

    // Dockerfile ARG / ENV declarations.
    for src in &sources.dockerfiles {
        let scan = dockerfile::scan(&src.rel, &src.content);
        for d in &scan.decls {
            record_decl(&mut vars, d, PresenceTarget::Dockerfile, false);
        }
    }

    // Kubernetes workload env declarations.
    for src in &sources.kubernetes {
        for d in k8s::scan(&src.rel, &src.content) {
            record_decl(&mut vars, &d, PresenceTarget::Kubernetes, true);
        }
    }

    // Compose interpolation references (usage, not declaration).
    let mut interp_vars: BTreeSet<String> = BTreeSet::new();
    let mut interp_required: BTreeSet<String> = BTreeSet::new();
    for i in &compose.interpolations {
        interp_vars.insert(i.var.clone());
        if !i.has_default {
            interp_required.insert(i.var.clone());
        }
        new_acc(&mut vars, &i.var);
    }

    // CI declarations.
    for d in &ci.decls {
        record_decl(&mut vars, d, PresenceTarget::Ci, true);
    }

    // Resolve C# configuration keys against declared variables without case sensitivity.
    for read in &config_reads {
        let desired =
            alias_value(&config.variable_aliases, &read.name).unwrap_or_else(|| read.name.clone());
        let resolved = vars
            .keys()
            .find(|name| name.eq_ignore_ascii_case(&desired))
            .cloned()
            .unwrap_or(desired);
        let acc = new_acc(&mut vars, &resolved);
        if !acc.report.reads.iter().any(|r| {
            r.file == read.file
                && r.line == read.line
                && r.column == read.column
                && r.source == read.source
        }) {
            acc.report.reads.push(ReadRef {
                file: read.file.clone(),
                line: read.line,
                column: read.column,
                source: read.source.clone(),
            });
        }
        acc.report.presence.code = true;
        let has_appsettings_default = appsettings_value(&appsettings, &acc.report.name).is_some();
        if !read.optional && !has_appsettings_default {
            required_read_vars.insert(acc.report.name.clone());
            if !is_test_file(&read.file) {
                required_ci_vars.insert(acc.report.name.clone());
            }
        }
    }

    // C# GetSection("Booking") binds every `Booking__*` key in the env files.
    for section in &code.sections {
        let aliased_prefix = alias_value(&config.section_aliases, &section.prefix)
            .unwrap_or_else(|| section.prefix.clone());
        let prefix = aliased_prefix.to_ascii_lowercase();
        let child_prefix = format!("{prefix}__");
        let matched: Vec<String> = vars
            .keys()
            .filter(|name| {
                let lower = name.to_ascii_lowercase();
                lower == prefix || lower.starts_with(&child_prefix)
            })
            .cloned()
            .collect();
        for name in matched {
            let acc = vars.get_mut(&name).expect("matched variable");
            acc.report.presence.code = true;
            if !acc.report.reads.iter().any(|r| {
                r.file == section.file
                    && r.line == section.line
                    && r.column == section.column
                    && r.source == section.source
            }) {
                acc.report.reads.push(ReadRef {
                    file: section.file.clone(),
                    line: section.line,
                    column: section.column,
                    source: section.source.clone(),
                });
            }
            if appsettings_value(&appsettings, &name).is_none() {
                required_read_vars.insert(name.clone());
                if !is_test_file(&section.file) {
                    required_ci_vars.insert(name);
                }
            }
        }
    }

    // Finalize variable reports: ordering and type inference.
    for acc in vars.values_mut() {
        acc.items.sort_by(|(a, _), (b, _)| {
            (
                source_rank(&a.source),
                &a.file,
                a.line,
                a.column,
                &a.value_state,
            )
                .cmp(&(
                    source_rank(&b.source),
                    &b.file,
                    b.line,
                    b.column,
                    &b.value_state,
                ))
        });
        let mut concrete: Vec<&str> = Vec::new();
        for (_, raw) in &acc.items {
            if let Some(v) = raw.as_deref() {
                let t = v.trim();
                if !t.is_empty()
                    && !is_placeholder(v)
                    && !is_weak_value(v)
                    && !v.contains('$')
                    && !v.contains("{{")
                {
                    concrete.push(t);
                }
            }
        }
        if let Some(spec) = config.types.get(&acc.report.name) {
            if let Ok(vt) = spec.to_value_type() {
                acc.report.value_type = Some(vt);
                acc.report.type_source = Some("config".into());
            }
        }
        if acc.report.value_type.is_none() {
            let hint = code.hints.get(&acc.report.name).or_else(|| {
                code.hints
                    .iter()
                    .find(|(name, _)| name.eq_ignore_ascii_case(&acc.report.name))
                    .map(|(_, hint)| hint)
            });
            if let Some(hint) = hint {
                let upper = acc.report.name.to_ascii_uppercase();
                let vt = match hint.as_str() {
                    "int" if upper == "PORT" || upper.ends_with("_PORT") => Some(ValueType::Port),
                    "int" => Some(ValueType::Int),
                    "bool" => Some(ValueType::Bool),
                    _ => None,
                };
                if let Some(vt) = vt {
                    acc.report.value_type = Some(vt);
                    acc.report.type_source = Some("code".into());
                }
            }
        }
        if acc.report.value_type.is_none() {
            let inferred_from_appsettings = match appsettings_value(&appsettings, &acc.report.name)
            {
                Some(serde_json::Value::Bool(_)) => Some(ValueType::Bool),
                Some(serde_json::Value::Number(_)) => {
                    let upper = acc.report.name.to_ascii_uppercase();
                    Some(if upper == "PORT" || upper.ends_with("_PORT") {
                        ValueType::Port
                    } else {
                        ValueType::Int
                    })
                }
                Some(serde_json::Value::String(text)) if !text.trim().is_empty() => {
                    infer_type(&acc.report.name, &[text.as_str()])
                }
                _ => None,
            };
            if let Some(vt) =
                inferred_from_appsettings.or_else(|| infer_type(&acc.report.name, &concrete))
            {
                acc.report.value_type = Some(vt);
                acc.report.type_source = Some("inferred".into());
            }
        }
        acc.report.occurrences = acc.items.iter().map(|(occ, _)| occ.clone()).collect();
        acc.report.reads.sort_by(|a, b| {
            a.file
                .cmp(&b.file)
                .then(a.line.cmp(&b.line))
                .then(a.column.cmp(&b.column))
                .then(a.source.cmp(&b.source))
        });
        acc.report.reads.dedup_by(|a, b| {
            a.file == b.file && a.line == b.line && a.column == b.column && a.source == b.source
        });
    }

    let local_paths = sources.local_paths.clone();

    let mut ctx = Ctx {
        root: root.clone(),
        config,
        sources,
        compose,
        ci,
        code,
        git,
        vars,
        interp: {
            // Re-read interpolations from ctx.compose reference is borrow-friendly: clone.
            Vec::new()
        },
        findings: Vec::new(),
        interp_vars,
        interp_required,
        compose_required_vars,
        required_read_vars,
        required_ci_vars,
        local_paths,
        project: None,
        config_source,
    };
    ctx.interp = ctx.compose.interpolations.clone();
    ctx.run_rules();
    ctx.findings.extend(config_findings);

    // Sort findings deterministically.
    let mut findings = ctx.findings;
    findings.sort_by(|a, b| {
        a.severity
            .rank()
            .cmp(&b.severity.rank())
            .then_with(|| a.file.cmp(&b.file))
            .then_with(|| a.line.cmp(&b.line))
            .then_with(|| a.column.cmp(&b.column))
            .then_with(|| a.rule.cmp(&b.rule))
            .then_with(|| a.variable.cmp(&b.variable))
            .then_with(|| a.message.cmp(&b.message))
            .then_with(|| a.project.cmp(&b.project))
            .then_with(|| a.config_source.cmp(&b.config_source))
    });

    // Fixes.
    let (fixes, fixed_findings) = fix::build_fixes(&root, &ctx.config, &ctx.sources, findings);
    result.findings = fixed_findings;
    result.fixes = fixes;

    // Source files list.
    let mut files: Vec<SourceFile> = Vec::new();
    let mk_file = |path: &str, kind: &str, git: &GitInfo| SourceFile {
        path: path.to_string(),
        kind: kind.to_string(),
        git_ignored: !git.is_committable(&root, path),
        git_tracked: if git.is_repo {
            Some(git.tracked.contains(path))
        } else {
            None
        },
    };
    for src in &ctx.sources.dotenv {
        let kind = if src.role == "example" {
            "dotenv-example"
        } else {
            "dotenv-local"
        };
        files.push(mk_file(&src.rel, kind, &ctx.git));
    }
    for src in &ctx.sources.compose {
        files.push(mk_file(&src.rel, "compose", &ctx.git));
    }
    for src in &ctx.sources.dockerfiles {
        files.push(mk_file(&src.rel, "dockerfile", &ctx.git));
    }
    for src in &ctx.sources.kubernetes {
        files.push(mk_file(&src.rel, "kubernetes", &ctx.git));
    }
    for src in &ctx.sources.github {
        files.push(mk_file(&src.rel, "github-workflow", &ctx.git));
    }
    for src in &ctx.sources.gitlab {
        files.push(mk_file(&src.rel, "gitlab-ci", &ctx.git));
    }
    for rel in &ctx.ci.included_files {
        files.push(mk_file(rel, "gitlab-ci", &ctx.git));
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));

    let variables: Vec<VariableReport> = ctx
        .vars
        .into_values()
        .map(|mut a| {
            a.report.project = ctx.project.clone();
            a.report
        })
        .collect();
    let errors = result
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Error)
        .count();
    let warnings = result
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Warning)
        .count();
    let infos = result
        .findings
        .iter()
        .filter(|f| f.severity == Severity::Info)
        .count();
    let reads = variables.iter().map(|v| v.reads.len()).sum();
    result.summary = Summary {
        errors,
        warnings,
        infos,
        variables: variables.len(),
        files: files.len(),
        reads,
        fixes: result.fixes.len(),
        dynamic_access: ctx.code.dynamic.len(),
    };
    result.variables = variables;
    result.files = files;
    result.dynamic_access = ctx.code.dynamic.clone();
    result
}
