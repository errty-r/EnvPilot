---
name: add-analysis-rule
description: Add a new analysis rule (finding) to EnvPilot's Rust core, optionally with an automatic fix, plus tests. Use when extending checks for env files, CI, Docker Compose or JS/TS code reads.
---

# Adding an analysis rule

All analysis lives in `crates/envpilot-core`. Rules are not a plugin system: each
rule is a method on `Ctx` in `src/analysis/rules/` (called from `Ctx::run_rules` in
`rules/mod.rs`) over already-collected data. Pick the matching rule group
(`sources.rs`, `security.rs`, `env.rs`, `ci.rs`) or add a new module declared in
`rules/mod.rs`. Adding a rule touches 3–5 files.

## 1. Choose the data source

Check what is already collected before writing parsers:

| Data                                           | Where it comes from                               |
| ---------------------------------------------- | ------------------------------------------------- |
| Per-variable occurrences, reads, presence      | `self.vars: BTreeMap<String, Acc>`                |
| Dotenv files, raw entries, byte spans, errors  | `self.sources.dotenv` (`DotenvSource`)            |
| Compose declarations / `${VAR}` interpolations | `self.vars` + `self.interp` (also `self.compose`) |
| CI declarations / `$VAR` usages                | `self.vars` + `self.ci.decls`, `self.ci.usages`   |
| Code reads, dynamic access                     | `self.vars[*].report.reads`, `self.code.dynamic`  |
| Git view                                       | `self.git.is_committable(root, rel_path)`         |

`Acc.items` keeps `(Occurrence, Option<raw value>)` in sync. The raw value is the
unmasked literal and is only used inside Rust; never copy it into a finding message
unless it is known non-secret.

## 1.5 Register the rule in the catalog

Add a `RuleInfo` entry to `crates/envpilot-core/src/rules.rs` (`id`, `title`,
`category`, `default_severity`, `description`, `hint`). The TUI Rules view, rule
help (`?`), `rules.list` RPC and documentation read from it. Tests there check that
ids are unique and every field is non-empty.

## 2. Emit the finding

Inside the matching `analysis/rules/*.rs` method (after the data sections, before
per-occurrence rules if you need occurrence-level checks):

```rust
self.push(
    "my-rule-id",              // stable kebab-case id
    Severity::Warning,         // default severity; config may override
    Some(&name),               // variable (used for ignore "rule:VAR")
    Some(&occ.file),           // relative path
    Some(occ.line),
    Some(occ.column),
    Some(&occ.source),         // example | env | compose | github | gitlab | code | config
    format!("`{name}` ..."),   // message, no secret values
    Some("How to fix it"),     // hint
);
```

`Ctx::push` already applies `ignore` (`"rule"` or `"rule:VAR"`) and `severity`
overrides from `envpilot.json`. Do not duplicate that logic.

Guidelines:

- One finding per real problem, not per file when the problem is project-wide.
- Message explains the problem and names the variable in backticks.
- Hint is an actionable next step (can mention CI secrets, `.gitignore`, config).
- Infos should not fail `--fail-on warning` (only `info` threshold catches them).
- Deterministic: iterate `self.vars` (BTreeMap) or sort before pushing.
- Unknown is not unused: unresolved C# config sections and dynamic reads suppress
  `unused-example`; commented `.env.example` alternatives suppress `missing-example`
  (and are not validated). Project-specific exceptions belong in `envpilot.toml`
  fields, not built-in name lists.

## 3. Optional automatic fix

Only if a deterministic, minimal text edit exists (append/remove a line, etc.). In
`src/fix.rs::build_fixes`, add a match arm on `finding.rule`. Return a `Fix` built
with `make_fix(rule, title, file, line, safety, vec![TextEdit{..}])`:

- `safety: "safe"` for known defaults (`NODE_ENV=development`, `PORT=3000`, appends);
  `"review"` for removals or generated values.
- Edits are UTF-8 byte offsets into the current file, non-overlapping.
- Files must be inside the project root; `apply_fixes` enforces this and writes
  atomically with backup.
- Add an `append_edit(...)`-style helper instead of hand-computing newlines.

## 4. Tests

Add an integration test to the matching `crates/envpilot-core/tests/*_analysis.rs` file
(`tests/common/mod.rs` provides `write` and `rules_for`) using
`tempfile::tempdir()` + `write(root, rel, content)`:

```rust
#[test]
fn my_rule_detects_problem() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, ".env.example", "FOO=bar\n");
    write(root, "src/a.ts", "console.log(process.env.FOO);\n");
    let result = analyze_project(root);
    let hits = rules_for(&result, "my-rule-id");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].variable.as_deref(), Some("FOO"));
}
```

If the rule has a fix: assert `fix_id` is set, apply it with `apply_fixes`, check the
file content, re-analyze and assert the finding is gone. Also assert a negative case
(no false positive on valid config) and, for secret-related rules, assert bounded
behavior if needed.

## 5. Check

```sh
cargo test -p envpilot-core
cargo build -p envpilot-engine
bun test
bun run packages/cli/src/index.ts check fixtures/basic --no-color
```

CLI/TUI need no changes: they render whatever findings/fixes the engine returns.
If the rule requires a new config field, update `Config` in `src/config.rs`
(`#[serde(default)]` keeps old TOML and JSON files valid), add it to the template in
`packages/cli/src/index.ts` (`PROJECT_CONFIG_TEMPLATE`) if users should see it, and
cover both `envpilot.toml` and legacy `envpilot.json` in tests. Update `AGENTS.md`
and the README when docs are written; user-facing text must stay English.
