//! Catalog of analysis rules with human-readable documentation. Used by the
//! engine's `rules.list` RPC (TUI rule help, `envpilot explain`).

use crate::model::Severity;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleInfo {
    pub id: String,
    pub title: String,
    pub description: String,
    pub category: String,
    pub default_severity: Severity,
    pub hint: String,
}

fn rule(
    id: &str,
    title: &str,
    category: &str,
    severity: Severity,
    description: &str,
    hint: &str,
) -> RuleInfo {
    RuleInfo {
        id: id.to_string(),
        title: title.to_string(),
        description: description.to_string(),
        category: category.to_string(),
        default_severity: severity,
        hint: hint.to_string(),
    }
}

/// All rules known to this version of the engine.
pub fn all_rules() -> Vec<RuleInfo> {
    use Severity::*;
    vec![
        rule(
            "invalid-syntax",
            "Invalid syntax",
            "syntax",
            Error,
            "A dotenv file line could not be parsed, or a Compose/CI YAML file is malformed. The rest of the file is still analysed where possible.",
            "Fix the reported line so the file can be parsed.",
        ),
        rule(
            "config-error",
            "Invalid configuration",
            "config",
            Error,
            "envpilot.toml (or the legacy envpilot.json) could not be parsed or contains an invalid value. Defaults are used while the error is reported.",
            "Fix the reported key or remove the file to use defaults.",
        ),
        rule(
            "duplicate-key",
            "Duplicate key",
            "env",
            Warning,
            "The same variable is defined more than once in one dotenv file. Later definitions override earlier ones depending on the loader.",
            "Remove the duplicate so the effective value is unambiguous.",
        ),
        rule(
            "missing-example",
            "Missing from .env.example",
            "env",
            Warning,
            "A variable is read in source code, or referenced by Docker Compose interpolation without a default, but is not declared in .env.example. New environments will not know it is required.",
            "Add the variable to .env.example (an automatic fix is available when the file exists).",
        ),
        rule(
            "missing-local",
            "Missing locally",
            "env",
            Warning,
            "A used variable is declared in .env.example but is not set in any local env file (.env, .env.local, .env.<mode>). Local runs may fall back to unexpected defaults.",
            "Copy the variable into .env.local and set a value.",
        ),
        rule(
            "missing-ci",
            "Missing in CI",
            "ci",
            Warning,
            "A variable read in code is not provided by GitHub Actions (workflow/job/step env, ${{ secrets.X }} or ${{ vars.X }}). Only checked when GitHub workflows exist.",
            "Define the variable in workflow env, reference a repository secret/variable, or ignore this rule.",
        ),
        rule(
            "missing-required",
            "Required variable missing",
            "config",
            Error,
            "A variable listed under `required` in envpilot.toml is not present in any local env file.",
            "Add the variable to a local env file.",
        ),
        rule(
            "required-empty",
            "Required value is empty",
            "env",
            Warning,
            "A local env file sets a required or typed variable to an empty value.",
            "Set a value matching the variable's type.",
        ),
        rule(
            "unused-example",
            "Unused key in .env.example",
            "env",
            Warning,
            "A variable is declared in .env.example but is never read in code or referenced by CI/Compose. Suppressed automatically when dynamic environment access is detected.",
            "Remove the key from .env.example or ignore the rule for the variable.",
        ),
        rule(
            "invalid-format",
            "Invalid value format",
            "types",
            Error,
            "A value does not match the variable's type: explicit config type, type inferred from code usage (Number/Boolean/comparisons/parse), type inferred from the name, or value patterns. Placeholders and values containing $ are skipped.",
            "Fix the value or override the type in envpilot.toml.",
        ),
        rule(
            "compose-unset",
            "Compose variable has no value",
            "compose",
            Warning,
            "Docker Compose references ${VAR} without a default and the variable is not set in local env files. `docker compose` will warn and leave it empty.",
            "Add the variable to a local env file or give the Compose reference a default.",
        ),
        rule(
            "secret-committed",
            "Secret may be committed",
            "security",
            Error,
            "A secret-looking value is hardcoded in a tracked-looking file: .env.example, Compose, CI config, or a local env file that git would commit (not ignored). Weak defaults are reported by weak-default instead.",
            "Move the value to an untracked env file or secret store, add the env file to .gitignore, and rotate the exposed secret.",
        ),
        rule(
            "weak-default",
            "Weak default secret",
            "security",
            Warning,
            "A secret-named variable has a guessable default such as password, postgres, changeme or admin, including defaults in Compose interpolation.",
            "Use a strong unique value; leave .env.example empty or use a clear placeholder.",
        ),
        rule(
            "prod-debug-in-ci",
            "Debug settings in CI",
            "ci",
            Warning,
            "CI configuration sets NODE_ENV=development or enables DEBUG/VERBOSE/*_DEBUG. Builds and tests may behave differently from production.",
            "Use production-safe settings in CI; enable debug locally only.",
        ),
        rule(
            "public-secret",
            "Secret in client-exposed variable",
            "security",
            Error,
            "A variable with a public prefix (VITE_, NEXT_PUBLIC_, REACT_APP_, EXPO_PUBLIC_, PUBLIC_, NUXT_PUBLIC_, VUE_APP_) has a secret-like value or secret-like name. These values are bundled into client code and visible to every user.",
            "Remove the secret from the public variable, move it to a server-only variable, and rotate it.",
        ),
        rule(
            "dynamic-access",
            "Dynamic environment access",
            "code",
            Info,
            "Code accesses process.env with a computed key or passes the whole env object around. Unused-key checks are relaxed for the project to avoid false positives.",
            "Prefer static process.env.NAME reads so EnvPilot can verify every key.",
        ),
        rule(
            "unresolved-config",
            "Unresolved configuration access",
            "code",
            Info,
            "A framework configuration lookup (for example ASP.NET Core GetSection(...), Bind(...) or @ConfigurationProperties) could not be resolved to a concrete env variable name. Related keys are not flagged as unused.",
            "Use a literal section/key or annotate the variable so EnvPilot can map it.",
        ),
    ]
}

/// Looks up a single rule by id.
pub fn find_rule(id: &str) -> Option<RuleInfo> {
    all_rules().into_iter().find(|r| r.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn catalog_ids_are_unique_and_documented() {
        let rules = all_rules();
        assert!(rules.len() >= 16);
        let ids: HashSet<_> = rules.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids.len(), rules.len());
        for rule in &rules {
            assert!(!rule.title.is_empty());
            assert!(!rule.description.is_empty());
            assert!(!rule.hint.is_empty());
            assert!(!rule.category.is_empty());
        }
        assert!(find_rule("missing-local").is_some());
        assert!(find_rule("nope").is_none());
    }
}
