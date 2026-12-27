# AGENTS.md — EnvPilot

EnvPilot is a project configuration linter. It compares `.env.example`, local `.env*`
files, JS/TS source code, CI configuration (GitHub Actions, GitLab CI) and Docker
Compose, then reports missing variables, unused keys, invalid value formats and
dangerous settings. It can also apply reviewable fixes.

## Repository layout

```
crates/envpilot-core/     Rust library: parsers, rules, fixes, cache
crates/envpilot-engine/   Rust binary: `analyze`, `serve` (JSON-RPC over stdio)
protocol/schema.json      Source of truth for the engine protocol (v1)
packages/engine/          TS client for the engine + protocol types
packages/cli/             `envpilot` CLI (commander), compiled with `bun build --compile`
packages/tui/             OpenTUI + React terminal UI, compiled with `bun build --compile`
scripts/build.ts          Builds dist/ (Rust engine + both Bun binaries)
fixtures/                 Small example projects used by tests and manual checks
.opencode/skills/         Project skills: dev workflow, adding rules, evolving protocol
```

Dependency direction is strictly one-way: `core ← engine ← TS clients`.
The CLI/TUI never parse project configuration themselves — all analysis and file
writes happen in the Rust engine, reached through `EngineClient`.

## Commands

```sh
cargo test --workspace                 # Rust unit + integration tests
cargo build -p envpilot-engine         # debug engine -> target/debug/envpilot-engine
cargo build --release -p envpilot-engine

bun install                            # TS dependencies (Bun workspaces)
bun run typecheck                      # tsc --noEmit for all packages
bun test                               # TS unit + integration tests (needs engine binary)
bun run build                          # cargo release engine + dist/ binaries
bun run packages/cli/src/index.ts check fixtures/basic --no-color   # run CLI from source
bun run packages/tui/src/index.tsx fixtures/basic                   # run TUI from source (needs a TTY)
```

`scripts/build.ts` copies `envpilot`, `envpilot-tui` and `envpilot-engine` into `dist/`.
Compiled binaries look for the engine next to themselves; `ENVPILOT_ENGINE` and
`ENVPILOT_TUI_BIN` override binary discovery.

## Non-negotiable invariants

- **Never modify project files implicitly.** The analyzer only reads. Writes happen
  exclusively through `fix.apply`, with atomic replace and a backup in the cache dir
  (`~/.cache/envpilot/<hash>/backups/<timestamp>/`), never inside the project.
- **Secrets never leak.** Values matching secret names/patterns are masked in
  `AnalysisResult` before it leaves Rust; raw values must not be added to messages,
  logs or protocol payloads. `envpilot.json` is the only config file we ever create.
- **Deterministic output.** Sort findings by severity rank, file, line, column, rule.
  Sort variables by name. Fix ids are content hashes, not counters.
- **Fail soft.** A malformed dotenv line or YAML file becomes an `invalid-syntax`
  finding; it must never panic or abort analysis. Rules catch bad config gracefully.
- **The engine owns analysis.** Keep parsing/rules/fixes in Rust. TS packages only
  format results, drive UI and pass fix ids back.

## How the pieces fit

- `core`: `analyze_project(root) -> AnalysisResult` in `src/lib.rs`. Optional config
  is `envpilot.json` (`crates/envpilot-core/src/config.rs`).
- Rules are applied inside `Ctx::run_rules` (`src/lib.rs`). Each finding goes through
  `Ctx::push`, which applies `ignore` and `severity` overrides from config.
- Fixes are generated in `src/fix.rs` from finding rules and attached via `fix_id`.
- Engine (`src/main.rs`) exposes NDJSON JSON-RPC: `initialize`, `analyze`,
  `fix.apply`, `watch.start`, `watch.stop`, `shutdown`; watcher pushes
  `analysis.updated` notifications.
- Code scanning (`src/code.rs`) parses with `oxc` only files whose content contains
  an env marker (cheap prefilter). Per-file results are cached by mtime+size in
  `~/.cache/envpilot/<hash>/code-cache.json`; bump `CACHE_VERSION` when extraction
  changes.
- Protocol changes require updating **all three**: Rust structs (`model.rs`),
  `protocol/schema.json`, `packages/engine/src/protocol.ts`.

## Adding an analysis rule

Follow `.opencode/skills/add-analysis-rule/SKILL.md`. In short: collect data in the
existing parsers, emit a finding via `ctx.push(...)` in `run_rules`, add a fix in
`fix.rs` only if a safe deterministic edit exists, add an integration test in
`crates/envpilot-core/tests/analyze.rs`, and document the new config knob if needed.
Rule ids are lowercase kebab-case and stable; users suppress them via `ignore`.

## TUI notes

- `packages/tui/src/app.tsx` holds the whole UI; `index.tsx` owns renderer/client
  lifecycle and exits. Keys: `↑↓/jk`, `Tab`, `f`, `Enter` (fix dialog), `y/n`, `r`, `q`.
- Live updates arrive from the engine watcher; while a confirmation dialog is open
  and files change, the dialog closes instead of applying a stale fix.
- Use theme colors from `C` in `app.tsx`; avoid inline ANSI in React trees.

## Environment

Bun ≥ 1.4, Rust ≥ 1.98 (edition 2024, required by oxc 0.164), Node not required. README/user documentation
is intentionally written after the feature set stabilises.
