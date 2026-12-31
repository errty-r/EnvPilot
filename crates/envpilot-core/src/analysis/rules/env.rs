use super::super::ctx::{Ctx, is_framework_variable};
use crate::model::{Severity, ValueType};
use crate::values::{
    is_placeholder, is_secret_name, is_secret_reference, is_weak_value, looks_like_secret, validate,
};
use std::collections::BTreeSet;

impl Ctx {
    pub(super) fn check_compose(&mut self) {
        // --- Compose interpolation without default and without a local value -----
        let interps = self.interp.clone();
        for i in &interps {
            let has_local = self
                .vars
                .get(&i.var)
                .map(|a| a.report.presence.local)
                .unwrap_or(false);
            if !i.has_default && !has_local {
                self.push(
                    "compose-unset",
                    Severity::Warning,
                    Some(&i.var),
                    Some(&i.file),
                    Some(i.line),
                    Some(i.column),
                    Some("compose"),
                    format!(
                        "Compose references `${{{}}}` without a default and it is not set in local env files",
                        i.var
                    ),
                    Some("Add the variable to a local env file or give the Compose reference a default"),
                );
            }
            if is_secret_name(&i.var)
                && i.default
                    .as_deref()
                    .is_some_and(|d| !d.is_empty() && is_weak_value(d))
            {
                self.push(
                    "weak-default",
                    Severity::Warning,
                    Some(&i.var),
                    Some(&i.file),
                    Some(i.line),
                    Some(i.column),
                    Some("compose"),
                    format!("Weak default value for `${{{}}}` in Compose", i.var),
                    Some("Do not ship a guessable default for a secret"),
                );
            }
        }
    }
}

impl Ctx {
    pub(super) fn check_missing_example(&mut self) {
        // --- Missing from .env.example (read in code or referenced by Compose) ----
        let mut used_outside_example: BTreeSet<String> = BTreeSet::new();
        for (name, acc) in &self.vars {
            // Optional reads (with a fallback value) do not require a declaration.
            if acc.report.presence.code && self.required_read_vars.contains(name) {
                used_outside_example.insert(name.clone());
            }
        }
        for name in &self.interp_required {
            used_outside_example.insert(name.clone());
        }
        for name in &used_outside_example {
            let has_example = self
                .vars
                .get(name)
                .map(|a| a.report.presence.example)
                .unwrap_or(false);
            if has_example {
                continue;
            }
            let location = self.first_read(name).or_else(|| {
                self.interp
                    .iter()
                    .find(|i| &i.var == name)
                    .map(|i| (i.file.clone(), i.line, i.column))
            });
            let (file, line, col, source) = match location {
                Some((f, l, c)) => (Some(f), Some(l), Some(c), Some("code")),
                None => (None, None, None, Some("compose")),
            };
            self.push(
                "missing-example",
                Severity::Warning,
                Some(name),
                file.as_deref(),
                line,
                col,
                source,
                format!("`{name}` is used but not declared in .env.example"),
                Some("Add the variable to .env.example so new environments know it is needed"),
            );
        }
    }
}

impl Ctx {
    pub(super) fn check_missing_local(&mut self) {
        // --- Missing from local env files ----------------------------------------
        if !self.local_paths.is_empty() {
            let example_vars: Vec<String> = self
                .vars
                .iter()
                .filter(|(name, a)| {
                    let used = self.required_read_vars.contains(*name)
                        || self.compose_required_vars.contains(*name)
                        || self.interp_required.contains(*name)
                        || self.ci.usages.contains(*name)
                        || self.config.required.contains(*name)
                        || self.config.types.contains_key(*name);
                    a.report.presence.example
                        && !a.report.presence.local
                        && used
                        && !is_framework_variable(name)
                        && !self
                            .config
                            .local_optional
                            .iter()
                            .any(|optional| optional.as_str() == name.as_str())
                })
                .map(|(n, _)| n.clone())
                .collect();
            for name in example_vars {
                if let Some((file, line, col)) = self.first_example_occ(&name) {
                    self.push(
                        "missing-local",
                        Severity::Warning,
                        Some(&name),
                        Some(&file),
                        Some(line),
                        Some(col),
                        Some("example"),
                        format!(
                            "`{name}` is declared in .env.example but not set in local env files"
                        ),
                        Some("Copy it into .env.local and fill in a value"),
                    );
                }
            }
        }
    }
}

impl Ctx {
    pub(super) fn check_required(&mut self) {
        // --- Variables required by config but absent/empty locally ---------------
        let required = self.config.required.clone();
        for name in &required {
            let has_local = self
                .vars
                .get(name)
                .map(|a| a.report.presence.local)
                .unwrap_or(false);
            if !has_local {
                self.push(
                    "missing-required",
                    Severity::Error,
                    Some(name),
                    None,
                    None,
                    None,
                    Some("config"),
                    format!(
                        "`{name}` is required by envpilot.json but not set in any local env file"
                    ),
                    Some("Add it to .env.local"),
                );
            }
        }
    }
}

impl Ctx {
    pub(super) fn check_unused_example(&mut self) {
        // --- Unused keys in .env.example -----------------------------------------
        let has_dynamic = !self.code.dynamic.is_empty() || !self.code.unknown_sections.is_empty();
        let example_vars: Vec<String> = self
            .vars
            .iter()
            .filter(|(_, a)| a.report.presence.example)
            .map(|(n, _)| n.clone())
            .collect();
        for name in example_vars {
            if has_dynamic {
                break;
            }
            let acc = &self.vars[&name];
            let used = acc.report.presence.code
                || acc.report.presence.compose
                || acc.report.presence.dockerfile
                || acc.report.presence.kubernetes
                || self.interp_vars.contains(&name)
                || self.ci.usages.contains(&name)
                || self.ci.run_env.contains(&name)
                || self.config.required.contains(&name)
                || self.config.types.contains_key(&name)
                || is_framework_variable(&name);
            if used {
                continue;
            }
            if let Some((file, line, col)) = self.first_example_occ(&name) {
                self.push(
                    "unused-example",
                    Severity::Warning,
                    Some(&name),
                    Some(&file),
                    Some(line),
                    Some(col),
                    Some("example"),
                    format!("`{name}` is declared in .env.example but never read in code or referenced by CI/Compose"),
                    Some("Remove it from .env.example or ignore this rule for the variable"),
                );
            }
        }
    }
}

impl Ctx {
    pub(super) fn check_occurrences(&mut self) {
        // --- Per-occurrence rules -------------------------------------------------
        let names: Vec<String> = self.vars.keys().cloned().collect();
        for name in names {
            let (value_type, items_snapshot) = {
                let acc = &self.vars[&name];
                (acc.report.value_type.clone(), acc.items.clone())
            };
            let required = self.config.required.contains(&name);
            for (occ, raw) in &items_snapshot {
                let Some(raw_value) = raw else { continue };
                let trimmed = raw_value.trim();
                let is_placeholder_value = is_placeholder(raw_value);
                let is_reference = is_secret_reference(raw_value);

                // invalid-format
                if !trimmed.is_empty()
                    && !is_placeholder_value
                    && !is_reference
                    && !raw_value.contains('$')
                    && !raw_value.contains("{{")
                {
                    if let Some(vt) = &value_type {
                        if !matches!(vt, ValueType::String) {
                            if let Err(reason) = validate(vt, raw_value) {
                                self.push(
                                    "invalid-format",
                                    Severity::Error,
                                    Some(&name),
                                    Some(&occ.file),
                                    Some(occ.line),
                                    Some(occ.column),
                                    Some(&occ.source),
                                    format!(
                                        "`{name}` is not a valid {}: {reason}",
                                        vt.label()
                                    ),
                                    Some("Fix the value or override the inferred type in envpilot.json"),
                                );
                            }
                        }
                    }
                }

                // required-empty
                if occ.source == "env" && trimmed.is_empty() {
                    let typed_non_string = value_type
                        .as_ref()
                        .is_some_and(|vt| !matches!(vt, ValueType::String));
                    if required || typed_non_string {
                        self.push(
                            "required-empty",
                            Severity::Warning,
                            Some(&name),
                            Some(&occ.file),
                            Some(occ.line),
                            Some(occ.column),
                            Some("env"),
                            format!("`{name}` is empty in {}", occ.file),
                            Some("Set a value; the variable is required or has a typed format"),
                        );
                    }
                }

                // weak-default
                if is_secret_name(&name) && is_weak_value(raw_value) {
                    self.push(
                        "weak-default",
                        Severity::Warning,
                        Some(&name),
                        Some(&occ.file),
                        Some(occ.line),
                        Some(occ.column),
                        Some(&occ.source),
                        format!("Weak default value for `{name}` in {}", occ.file),
                        Some("Use a strong unique value; do not ship guessable credentials"),
                    );
                }

                // secret-committed
                let literal_concrete = !trimmed.is_empty()
                    && !is_placeholder_value
                    && !is_reference
                    && !raw_value.contains('$')
                    && !raw_value.contains("{{");
                let hardcoded_secret = if occ.source == "example" {
                    // Placeholders are expected in examples; only real-looking tokens are bad.
                    !is_placeholder_value && !is_reference && looks_like_secret(raw_value)
                } else if occ.source == "env" {
                    false // handled below with the git view
                } else {
                    literal_concrete && (is_secret_name(&name) || looks_like_secret(raw_value))
                };
                if hardcoded_secret {
                    self.push(
                        "secret-committed",
                        Severity::Error,
                        Some(&name),
                        Some(&occ.file),
                        Some(occ.line),
                        Some(occ.column),
                        Some(&occ.source),
                        format!("`{name}` contains a hardcoded secret in {}", occ.file),
                        Some("Move the value to a secret store or an untracked env file and rotate it"),
                    );
                }
                if occ.source == "env"
                    && literal_concrete
                    && is_secret_name(&name)
                    && !is_weak_value(raw_value)
                {
                    let committed = self.git.is_committable(&self.root, &occ.file);
                    if committed {
                        self.push(
                            "secret-committed",
                            Severity::Error,
                            Some(&name),
                            Some(&occ.file),
                            Some(occ.line),
                            Some(occ.column),
                            Some("env"),
                            format!("`{name}` holds a secret in {}, which would be committed to git", occ.file),
                            Some("Add the env file to .gitignore so secrets stay local, and rotate this value"),
                        );
                    }
                }
            }
        }
    }
}
