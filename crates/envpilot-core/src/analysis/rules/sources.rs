use super::super::ctx::Ctx;
use crate::dotenv;
use crate::model::Severity;
use std::collections::HashMap;

impl Ctx {
    pub(super) fn check_sources(&mut self) {
        // --- Syntax errors from every parsed source -------------------------------
        let dotenv_files: Vec<(String, Vec<dotenv::DotenvError>)> = self
            .sources
            .dotenv
            .iter()
            .map(|s| (s.rel.clone(), s.parsed.errors.clone()))
            .collect();
        for (file, errors) in dotenv_files {
            for err in errors {
                self.push(
                    "invalid-syntax",
                    Severity::Error,
                    None,
                    Some(&file),
                    Some(err.line),
                    Some(err.column),
                    Some("dotenv"),
                    err.message,
                    Some("Fix the line so the env file can be parsed"),
                );
            }
        }
        let compose_errors = self.compose.errors.clone();
        for err in compose_errors {
            self.push(
                "invalid-syntax",
                Severity::Error,
                None,
                Some(&err.file),
                Some(err.line),
                Some(err.column),
                Some("compose"),
                err.message,
                Some("Fix the YAML syntax in the Compose file"),
            );
        }
        let ci_errors = self.ci.errors.clone();
        for err in ci_errors {
            let source = if err.file.contains(".gitlab-ci") {
                "gitlab"
            } else {
                "github"
            };
            self.push(
                "invalid-syntax",
                Severity::Error,
                None,
                Some(&err.file),
                Some(err.line),
                Some(err.column),
                Some(source),
                err.message,
                Some("Fix the YAML syntax in the CI configuration"),
            );
        }

        // --- Duplicate keys inside one dotenv file --------------------------------
        let dup_infos: Vec<(String, String, u32, u32, u32)> = self
            .sources
            .dotenv
            .iter()
            .flat_map(|src| {
                let mut first: HashMap<&str, u32> = HashMap::new();
                let mut dups = Vec::new();
                for entry in &src.parsed.entries {
                    match first.get(entry.key.as_str()) {
                        Some(first_line) => dups.push((
                            src.rel.clone(),
                            entry.key.clone(),
                            entry.line,
                            entry.column,
                            *first_line,
                        )),
                        None => {
                            first.insert(entry.key.as_str(), entry.line);
                        }
                    }
                }
                dups
            })
            .collect();
        for (file, key, line, column, first_line) in dup_infos {
            self.push(
                "duplicate-key",
                Severity::Warning,
                Some(&key),
                Some(&file),
                Some(line),
                Some(column),
                Some("dotenv"),
                format!("`{key}` is defined more than once in {file} (first at line {first_line})"),
                Some("Remove the duplicate so the effective value is unambiguous"),
            );
        }

        // --- Dynamic access note --------------------------------------------------
        let unresolved = self.code.unknown_sections.clone();
        for item in &unresolved {
            self.push_with_confidence(
                "unresolved-config",
                Severity::Info,
                None,
                Some(&item.file),
                Some(item.line),
                Some(item.column),
                Some(&item.source),
                format!(
                    "Configuration access could not be resolved statically ({})",
                    item.source
                ),
                Some("Use a literal section/key or annotate the variable so EnvPilot can map it"),
                "unresolved",
            );
        }
        let dynamic_refs = self.code.dynamic.clone();
        for d in &dynamic_refs {
            self.push_with_confidence(
                "dynamic-access",
                Severity::Info,
                None,
                Some(&d.file),
                Some(d.line),
                Some(d.column),
                Some("dynamic"),
                "Dynamic environment access cannot be analysed statically".to_string(),
                Some("Unused-key checks are relaxed for this project while dynamic access exists"),
                "inferred",
            );
        }
    }
}
