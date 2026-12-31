---
name: envpilot-dev
description: Build, run and verify the EnvPilot workspace (Rust core + engine, TS CLI/TUI). Use when changing anything in this repository, running tests, debugging analysis output, or building dist/ binaries.
---

# EnvPilot development workflow

EnvPilot is a Bun + Rust workspace. Read `AGENTS.md` first for architecture and
invariants. Layering: `crates/envpilot-core` ← `crates/envpilot-engine` ←
`packages/engine` ← `packages/cli` / `packages/tui`; shared UI settings and themes
live in `packages/config` (`@envpilot/config`) and are imported by CLI and TUI.

## Inner loop

```sh
cargo test -p envpilot-core                  # fast: rules, parsers, fixes
cargo test --workspace                       # + engine unit tests
cargo build -p envpilot-engine               # debug binary used by TS clients
bun run format                               # format with oxfmt (dev-only)
bun run lint                                 # lint with oxlint (dev-only)
bun run typecheck                            # tsc --noEmit, whole workspace (incl. tests)
bun run check                                # format:check + lint + typecheck
bun test                                     # TS tests; needs the engine binary
```

Run the tools from source:

```sh
bun run packages/cli/src/index.ts check fixtures/basic --no-color
bun run packages/cli/src/index.ts check fixtures/basic --format json --fail-on never
bun run packages/cli/src/index.ts check . --changed-only        # git diff + untracked findings
bun run packages/cli/src/index.ts check . --baseline .envpilot-baseline.json --update-baseline
bun run packages/cli/src/index.ts diff .env.example .env.local  # secrets masked
bun run packages/cli/src/index.ts sync . --write                # append missing keys
bun run packages/cli/src/index.ts generate .                    # preview .env.example keys
bun run packages/cli/src/index.ts generate . --write            # append KEY= lines
bun run packages/cli/src/index.ts doctor .                      # health checks
bun run packages/cli/src/index.ts rules --category security
bun run packages/cli/src/index.ts explain missing-local
bun run packages/cli/src/index.ts ignore missing-ci:OPTIONAL .  # add ignore entry
bun run packages/cli/src/index.ts context . --json              # agent brief
bun run packages/cli/src/index.ts mcp .                         # MCP stdio server
bun run packages/cli/src/index.ts agent instructions . --write  # AGENTS.md block
bun run packages/cli/src/index.ts config validate .
bun run packages/cli/src/index.ts config schema                 # JSON Schema for envpilot.toml
bun run packages/cli/src/index.ts init . --hook                 # pre-commit hook
bun run packages/cli/src/index.ts fix fixtures/basic            # dry-run preview
bun run packages/tui/src/index.tsx fixtures/basic               # interactive TTY only
bun run packages/cli/src/index.ts themes --json                 # list UI themes
bun run packages/cli/src/index.ts config show                   # effective user config
bun run packages/cli/src/index.ts completions bash              # shell completions
bun run version:check                                           # workspace version consistency
bun run version:set 1.16.0                                      # bump all versions
bun run package:release                                         # build release/ archive
```

To exercise the TUI without a real terminal, use `script` with a pipe:

```sh
rm -rf /tmp/ep-tui && cp -r fixtures/basic /tmp/ep-tui
(sleep 2; printf 'j'; sleep 0.2; printf '\r'; sleep 0.8; printf 'y'; sleep 1; printf 'q'; sleep 0.2) \
  | timeout 20 script -qec "bun run packages/tui/src/index.tsx /tmp/ep-tui" /tmp/tui.log
```

## Configuration and themes

- Project analysis config: `envpilot.toml` (preferred) or legacy `envpilot.json` in
  the project root. `envpilot init` writes the TOML template; unknown keys are
  rejected. `schemas/envpilot.schema.json` is the single source for `envpilot config
  schema`; edit the JSON file, not a TypeScript copy.
- User app config: `ENVPILOT_CONFIG` → `$XDG_CONFIG_HOME/envpilot/config.toml` →
  `~/.config/envpilot/config.toml`. `envpilot config init|path|show` manages it.
  `[ui] theme = "system" | <theme id>`, `background = true|false`,
  `border = "rounded" | "straight"`.
- Themes are data-only in `packages/config/src/themes/palettes.ts` (+ `types.ts`, `index.ts`); `system` mirrors
  OpenCode: `renderer.getPalette({ size: 256 })` + `CliRenderEvents.PALETTE` /
  `THEME_MODE`, mode from palette background → `themeMode` → `COLORFGBG` → dark, and
  a palette derived from the terminal's own bg/fg/ANSI colors when available
  (`terminal-theme.ts`). When adding a theme, define every `ThemeColors` key as a
  6-digit hex color; tests in `packages/config/test` check this.
- Border style maps to OpenTUI `"rounded"` / `"single"` via `borderStyleFor()`.
  Minimum supported grid is 64 × 24; below that the TUI shows a "Terminal too small"
  screen. The `?` overlay lists all shortcuts; keep it in sync when adding keys.
- EnvPilot is a **single-screen dashboard**: no view switching, no separate
  list/detail screens. `OverviewPanel` in `components/OverviewPanel.tsx`
  (model from `buildOverview(..., query, options)` in `lib/views/overview.ts`) tiles five
  numbered sections: `1: [Variables]` top-left; `2: [Files]` top-right over the
  always-compact two-column `3: [Source coverage]`; `4: [Findings]` bottom-left;
  `5: [Rules]` bottom-right. Top/bottom rows split height 50/50; the left column
  is 58% wide. Panes butt together with zero gaps and share one horizontal inset:
  1 cell after the left border, 0 before the right border (top panes via paddingLeft,
  overview panes via the 1-cell `▸`/space marker/empty-state column, coverage via
  one leading space); overlays keep 1-cell padding on both sides; long lists window
  around the selection (`a–b of N · ↑↓`).
  `Tab`/`Shift+Tab` and number keys `1–5` focus panes in place in `PANES` order
  (1 variables, 2 files, 3 coverage, 4 findings, 5 rules); arrows move selection.
  Coverage is focusable but read-only (`Sort: —`, `Visible: 6`; arrows/sort no-op).
  Keep Coverage compact and do not duplicate severity totals inside Findings (they
  live in Status).
- Chrome is full-bleed with two adjacent bordered top panes: `Filter` (active
  filters + focused pane's sort/visible, grows 44–56% to fit) and `Status · <path>`
  (live + counts, notices, or search hint/match counts). No separate Search window:
  `/` turns Filter into the active input (`Filter · search`, `Search: …▌`) and
  Status shows `Type to search…` or `Matches  N findings · N files · N variables ·
  N rules`. Overlays replace the old detail screens: `DetailsPanel` for
  finding/variable details, fix/generate confirmations, project doctor and
  palette-triggered rule help; `HelpPanel`, `PalettePanel`, `SettingsPanel`,
  `BulkFixPanel`. `?` and `F1` open
  keyboard help from dashboard panes and detail overlays; rule help is only in the
  command palette (`Rule help for selection`, no key hint) as a regular details
  overlay. Footer has brand left, hints centered
  in a row (equal side widths when room allows, also in overlays without status)
  and `theme · border · bg` right; notices go to Status. The command palette must
  stay short: no per-view entries and no command per theme (themes live in the
  Settings overlay).
- TUI layout math uses `packages/tui/src/lib/text.ts` (`truncate`, `padEnd`,
  `wrapText`, `pluralize`) so CJK/emoji/combining text stays aligned. Headless UI
  tests in `packages/tui/test/app-*.test.tsx` (shared harness in
  `test/helpers/app-harness.tsx`) use `@opentui/react/test-utils` with a fake engine
  client — run `bun test packages/tui` after any UI change.
- Test transparency by running the TUI with `--no-background` (or
  `background = false`) under `script` and asserting the log contains no
  `48;2;…` / `48;5;…` background sequences, e.g.:
  `ENVPILOT_CONFIG=/tmp/transparent.toml bun run packages/tui/src/index.tsx /tmp/ep-tui`.
- UI text must be English-only. `packages/cli/test` asserts pretty output has no
  Cyrillic; keep TUI strings English too.

## Full build (dist/)

```sh
bun run compile          # cargo release engine + Bun AOT binaries -> dist/
bun run build            # alias for `bun run compile`
bun run build:ts         # AOT-compile TS binaries only (`scripts/compile.ts --skip-rust`)
bun run package:release  # archive dist binaries + completions + docs -> release/
```

Releases are tag-driven: `bun run version:set X.Y.Z`, commit, `git tag vX.Y.Z`, push
the tag. `.github/workflows/release.yml` verifies the tag, builds on Linux x86_64,
macOS arm64/x86_64 and Windows x86_64, publishes archives and `SHA256SUMS`.
`scripts/install.sh` downloads/verifies a release into `~/.local/bin`. Keep
`README.md` in sync with user-facing commands, flags, rules and keybindings.

`scripts/compile.ts` uses `bun build --compile --aot` (Bun ≥ 1.5, pinned in
`.bun-version`) and copies `envpilot`, `envpilot-tui` and `envpilot-engine` into
`dist/`. Compiled binaries resolve `envpilot-engine` from the same directory.
Override with `ENVPILOT_ENGINE=/path/to/engine`. `envpilot tui` finds
`envpilot-tui` next to itself, or falls back to the workspace source entry in a
dev checkout.

`oxlint` and `oxfmt` are root devDependencies only; they are never bundled into the
CLI/TUI binaries. Code layout: CLI commands in `packages/cli/src/commands/`,
formatters in `format/`, helpers in `lib/`; TUI app shell in `app/`, UI in
`components/`, state/effects in `hooks/`, pure logic in `lib/views/` and
`lib/detail/`. Keep new files in these folders rather than growing monoliths.

## Debugging tips

- The engine is stateless per request except the watcher. To inspect exact output:
  `./target/debug/envpilot-engine analyze fixtures/basic | python3 -m json.tool`.
- In a dev checkout the TS client prefers `target/debug/envpilot-engine` over
  `target/release` (so a stale release build cannot mask your changes). Run
  `cargo build -p envpilot-engine` after every Rust edit.
- Per-file code-read cache lives in `~/.cache/envpilot/<hash>/code-cache.json`.
  Delete that file or bump `CACHE_VERSION` in `crates/envpilot-core/src/scanner/cache.rs`
  after changing extraction logic.
- Fix backups are written under `~/.cache/envpilot/<hash>/backups/<timestamp>/`.
  `unused-example` intentionally has no automatic fix; never reintroduce deletion
  fixes for `.env.example` keys.
- Workspace roots that are not git repositories are supported: config discovery is
  recursive and `--changed-only` unions changed files from nested git repositories.
- SvelteKit `$env/static/*` and `$env/dynamic/*` reads are extracted by
  `languages::scan_sveltekit` and merged into JS/TS scans in `code.rs`.
- CLI tests are split by area in `packages/cli/test/` (`cli.test.ts`, `config.test.ts`,
  `agent.test.ts`, `mcp.test.ts`, `workflow.test.ts`) with `helpers/cli.ts` (`run`,
  `copyFixture`, `tempDir`).
- Core integration tests are split by domain in `crates/envpilot-core/tests/`
  (`env_analysis.rs`, `config_analysis.rs`, `ci_analysis.rs`, `language_analysis.rs`,
  `csharp_analysis.rs`, `workspace_analysis.rs`, `workspace_config_analysis.rs`,
  `code_analysis.rs`) with shared `common/mod.rs` helpers (`write`, `rules_for`).
- Project value types live in `model.rs::ValueType` / `config.rs::TypeSpec` /
  `values.rs::validate`; adding a type touches those three, `fix.rs`, the protocol
  schema/TS `ValueType`, `schemas/envpilot.schema.json` and the init template.
- MCP tools live in `packages/cli/src/lib/mcp/tools.ts`: analyze/doctor/rules/
  explain/diff, config_inspect/config_validate/check, generate/sync/fix/ignore
  (project-scoped ignore uses engine `rule.ignore` `project`).
- Project configs are auto-discovered per service (`scanner::discover_project_configs`)
  and merged with `Config::merge_service`; `analyze_project_with_options` supports
  `AnalyzeOptions { config_path, project }` (engine `analyze` params `config`,
  `project`; CLI `--workspace/--project/--config`). Findings/variables carry optional
  `project` and `configSource` fields.
- Workspace config composition lives in `analysis/workspace.rs`: root config +
  nested `<project>/envpilot.toml` configs, `Config::merge_service`, per-scope
  inputs and `project`/`configSource` metadata on findings and variables.
- Core analysis is split into `analysis/mod.rs` (`analyze_project` + occurrence
  building), `analysis/ctx.rs` (`Acc`/`Ctx`/helpers) and `analysis/rules/{mod,sources,
  security,env,ci}.rs`; `lib.rs` is just module declarations + re-exports.
- Regex language scanners live in `languages/` modules (one file per language: Python,
  Go, Rust, C#, PHP, Ruby, JVM, SvelteKit); shared helpers (`add_read`, `normalize`,
  `prefix_window`, `suffix_window`, `hint_for`) live in `languages/mod.rs`;
  `CODE_EXTENSIONS`, `scan_any` and the `may_read_env` prefilter in `code.rs` must
  include any new file extension/marker, and `CACHE_VERSION` must be bumped.
- Kubernetes manifests are discovered by content (`apiVersion` + `kind:`) and parsed
  with `yaml::parse_all` in `src/k8s.rs`; YAML parse errors in workload files are
  ignored (Helm/Kustomize templates). They set `presence.kubernetes`.
- C# options-class properties are collected by `languages::collect_csharp_options` into
  the cache hash (`scanner/metadata.rs`) and bound to sections by
  `scan_csharp_with_metadata`; `[ConfigurationKeyName]` overrides property names.
  Unresolved config accesses emit `unresolved-config` (info) and suppress `unused-example`.
- Code extraction changes require bumping `CACHE_VERSION` in `scanner/cache.rs`; C#
- `scanner/` is split into `config_files.rs` (discovery), `git.rs`, `cache.rs`,
  `metadata.rs` (appsettings/library/C# constants) and `code_scan.rs` (code walk +
  cache orchestration); `mod.rs` re-exports the public API.
  `IConfiguration` sections/unknown sections and the C# constants hash are cached
  too. `appsettings*.json`, `.csproj` library variables and commented `.env.example`
  alternatives are general mechanisms; project specifics belong in `envpilot.toml`
  (`projects`, `compose`, `ci_required`, `local_optional`, `extra_variables`,
  `[section_aliases]`, `[variable_aliases]`), never hard-coded in envpilot.
  `ignore` accepts `*`/`?` globs; `[types]` supports `{ regex = "..." }` and
  `{ min = ..., max = ... }` in addition to simple types and `{ enum = [...] }`.
- Compose `env_file` paths are collected by `compose::scan` (`env_files`) and loaded
  into compose declarations per scope in `analysis/workspace.rs`; `.env` next to a
  compose file is added as a local dotenv source when present.
- CI scanners live in `src/ci/` (`mod.rs` for `CiScan`/shared helpers, `github.rs`,
  `gitlab.rs`; add new CI providers as their own modules and re-export from `mod.rs`;
  `.github/actions/**/action.yml` composite actions are treated as GitHub sources).
- `missing-ci` is scoped to CI processes: `ci::scan_github` parses workflow `run:`
  scripts for runtime/test commands and inline `KEY=value`/`export` assignments;
  test-only files are excluded from `required_ci_vars`; runner/test-runner managed
  variables are skipped; `ci_required` and `ignore = ["missing-ci:VAR"]` control
  exceptions.
- TUI tests live in `packages/tui/test/` (`app-shell`, `app-dashboard`,
  `app-overlays`, `app-actions`, `views`, `workspace`, `args`, `text`) with the
  shared fake-engine/`testRender` harness in `helpers/app-harness.tsx`; TUI
  workspace/project/config options flow through `packages/tui/src/lib/args.ts` and
  `use-engine`/`use-actions`, with sync/diff details rendered from `lib/detail/envfiles.ts`.
- `fixtures/basic/.env.local` is intentionally committed (negated in root
  `.gitignore`) and is used by both Rust and TS tests. Do not mutate fixtures in
  tests — copy them to a temp directory first.

## Before handing off

1. `cargo test --workspace` passes.
2. `cargo build -p envpilot-engine` succeeds (TS tests use the debug binary).
3. `bun run check` (format:check + lint + typecheck) and `bun test` pass.
4. If behavior or UI changed, run the CLI/TUI against `fixtures/basic` (or a temp
   copy when applying fixes) and check the rendered output. For TUI changes also
   smoke-test `--theme <id>`, `--no-background` and `--border straight` under
   `script`, and run the headless UI tests (`bun test packages/tui`).
5. Docs: update `README.md`, `AGENTS.md` and the relevant `.skills/*/SKILL.md` when
   you add config keys, commands, keys, source types or invariants; update
   `schemas/envpilot.schema.json` when project config fields/types change.
