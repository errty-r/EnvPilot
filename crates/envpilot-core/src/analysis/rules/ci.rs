use super::super::ctx::{Ctx, is_runner_managed_variable, is_test_runner_variable, is_truthy};
use crate::model::Severity;
use std::collections::BTreeSet;

impl Ctx {
    pub(super) fn check_missing_ci(&mut self) {
        // --- Missing from CI (only when GitHub workflows exist) ------------------
        if self.ci.has_github {
            let mut provided: BTreeSet<String> = self.ci.usages.clone();
            provided.extend(self.ci.run_env.iter().cloned());
            for d in &self.ci.decls {
                provided.insert(d.var.clone());
            }
            let ci_required = self.config.ci_required.clone();
            let read_names: Vec<String> = if !ci_required.is_empty() {
                ci_required
            } else if self.ci.has_runtime_github {
                self.vars
                    .iter()
                    .filter(|(name, a)| {
                        a.report.presence.code && self.required_ci_vars.contains(*name)
                    })
                    .map(|(n, _)| n.clone())
                    .collect()
            } else {
                Vec::new()
            };
            for name in read_names {
                if provided.contains(&name)
                    || is_runner_managed_variable(&name)
                    || (self.ci.has_test_runner_github && is_test_runner_variable(&name))
                {
                    continue;
                }
                let (file, line, col) = self
                    .first_example_occ(&name)
                    .or_else(|| self.first_read(&name))
                    .map(|(f, l, c)| (Some(f), Some(l), Some(c)))
                    .unwrap_or((None, None, None));
                self.push(
                    "missing-ci",
                    Severity::Warning,
                    Some(&name),
                    file.as_deref(),
                    line,
                    col,
                    Some("github"),
                    format!("`{name}` is read in code but not provided by CI"),
                    Some("Define it in workflow `env`, reference `${{ secrets.NAME }}` / `${{ vars.NAME }}`, or list it in ci_required when CI runs integration tests"),
                );
            }
        }
    }
}

impl Ctx {
    pub(super) fn check_ci_debug(&mut self) {
        // --- Debug settings in CI -------------------------------------------------
        let decls = self.ci.decls.clone();
        for d in &decls {
            if !d.origin.is_ci() {
                continue;
            }
            let Some(value) = d.value.as_deref() else {
                continue;
            };
            let v = value.trim();
            let debug_var = d.var == "DEBUG"
                || d.var.ends_with("_DEBUG")
                || matches!(d.var.as_str(), "APP_DEBUG" | "FLASK_DEBUG" | "VERBOSE");
            if (d.var == "NODE_ENV" && v == "development") || (debug_var && is_truthy(v)) {
                self.push(
                    "prod-debug-in-ci",
                    Severity::Warning,
                    Some(&d.var),
                    Some(&d.file),
                    Some(d.line),
                    Some(d.column),
                    Some(d.origin.as_str()),
                    format!("CI sets `{}={}`", d.var, v),
                    Some("Use production-safe settings in CI; enable debug locally only"),
                );
            }
        }
    }
}
