# AGENTS.md — EnvPilot

EnvPilot is a project configuration linter. It compares `.env.example`, local `.env*`
files, JS/TS (including Zod and SvelteKit `$env/*`), Python, Go, Rust, PHP/Laravel,
Ruby, Java/Kotlin Spring, C#/ASP.NET Core, CI configuration (GitHub Actions, GitLab
CI), Docker Compose, Dockerfiles and Kubernetes workloads, then reports missing
variables, unused keys, invalid value formats and dangerous settings. It can also
apply reviewable fixes and exposes its analysis to coding agents via `context`, `mcp`
and `agent instructions`.

## Repository layout

```
crates/envpilot-core/     Rust library: parsers, rules catalog, fixes, suppression, cache
crates/envpilot-engine/   Rust binary: `analyze`, `serve` (JSON-RPC over stdio)
protocol/schema.json      Source of truth for the engine protocol (v1)
schemas/envpilot.schema.json  JSON Schema for envpilot.toml (CLI reads this file)
packages/config/          @envpilot/config: theme registry + TOML app settings (shared by CLI and TUI)
  src/themes/             types.ts, palettes.ts (data only), index.ts (resolution helpers)
packages/engine/          TS client for the engine + protocol types
packages/cli/             `envpilot` CLI (commander), AOT-compiled with Bun
  src/commands/           one module per command (`check`, `fix`, `generate`, `diff`, `sync`,
                          `doctor`, `rules`, `explain`, `ignore`, `context`, `mcp`, `agent`,
                          `init`, `config`, `themes`, `tui`, `completions`)
  src/format/             pretty/github/json/sarif formatters behind format/index.ts
  src/lib/                terminal styling, analysis/changed/baseline helpers, context brief,
                          MCP server, agent instructions, config schema, project paths,
                          fix preview, TUI launcher
  src/program.ts          commander wiring; src/index.ts is only the entrypoint
  test/                   CLI tests split by area (cli/config/agent/mcp/workflow) with helpers/
packages/tui/             OpenTUI + React terminal UI, AOT-compiled with Bun
  src/app/                App.tsx (composition/render), types, chrome helpers, command list
  src/components/         UI panels and chrome (TopChrome, FooterBar, OverviewPanel, overlays, screen states)
  src/hooks/              state/effects: use-engine, use-appearance, use-dashboard, use-actions, use-keyboard, use-notice
  src/lib/                pure helpers: views/ (filters/sorts/overview), detail/ (detail lines), text, editor, rules, args
  test/                   headless OpenTUI tests (app-*.test.tsx) + fixture harness
scripts/compile.ts        AOT builds dist/ (Rust engine + both Bun executables)
scripts/package-release.ts Packages dist/ + completions + docs into release/
scripts/version.ts        Checks/syncs the workspace version across Cargo and packages
scripts/install.sh        Downloads, verifies (SHA256) and installs a release
README.md / LICENSE       User documentation and MIT license
.github/workflows/release.yml  Tag-triggered release builds (Linux/macOS/Windows)
fixtures/                 Small example projects used by tests and manual checks
.skills/                  Project skills: envpilot-dev, add-analysis-rule, evolve-engine-protocol, release
.oxlintrc.json            oxlint config (dev-only linter)
.oxfmtrc.json             oxfmt config (dev-only formatter)
.bun-version              Pinned Bun toolchain version (1.5.0)
```

Dependency direction is strictly one-way: `core ← engine ← TS clients`,
`packages/config ← packages/cli` and `packages/config ← packages/tui`.
The CLI/TUI never parse project configuration themselves — all analysis and file
writes happen in the Rust engine, reached through `EngineClient`. `@envpilot/config`
holds only UI settings, themes and TOML parsing for the user config (no OpenTUI
imports, so the CLI can list themes without bundling the renderer).

## Commands

```sh
cargo test --workspace                 # Rust unit + integration tests
cargo build -p envpilot-engine         # debug engine -> target/debug/envpilot-engine
cargo build --release -p envpilot-engine

bun install                            # TS dependencies (Bun workspaces)
bun run format                         # format code with oxfmt (dev-only)
bun run format:check                   # verify formatting in CI
bun run lint                           # lint with oxlint (dev-only)
bun run lint:fix                       # auto-fix safe lint issues
bun run typecheck                      # tsc --noEmit for packages, tests and scripts
bun run check                          # format:check + lint + typecheck
bun test                               # TS unit + integration tests (needs engine binary)
bun run compile                        # cargo release engine + AOT Bun binaries into dist/
bun run build                          # alias for `bun run compile`
bun run build:ts                       # AOT-compile TS binaries only (reuse release engine)
bun run packages/cli/src/index.ts check fixtures/basic --no-color   # run CLI from source
bun run packages/cli/src/index.ts check . --changed-only            # report findings in changed/untracked files
bun run packages/cli/src/index.ts check . --baseline .envpilot-baseline.json
bun run packages/cli/src/index.ts check . --baseline .envpilot-baseline.json --update-baseline
bun run packages/cli/src/index.ts diff .env.example .env.local
bun run packages/cli/src/index.ts sync . [--from .env.example] [--to .env.local] [--write]
bun run packages/cli/src/index.ts generate [path] [--write] [--json]
bun run packages/cli/src/index.ts doctor [path] [--json]
bun run packages/cli/src/index.ts rules [--category security] [--json]
bun run packages/cli/src/index.ts explain missing-local [--json]
bun run packages/cli/src/index.ts ignore missing-ci:OPTIONAL .      # add a project ignore entry
bun run packages/cli/src/index.ts context . --json                  # agent brief
bun run packages/cli/src/index.ts mcp .                             # MCP stdio server
bun run packages/cli/src/index.ts agent instructions . --write      # managed AGENTS.md block
bun run packages/cli/src/index.ts config validate [path]
bun run packages/cli/src/index.ts config schema                     # JSON Schema for envpilot.toml
bun run packages/cli/src/index.ts init . --hook                      # add a git pre-commit hook
bun run packages/cli/src/index.ts fix . --write --safe               # apply safe fixes (preview by default)
bun run packages/cli/src/index.ts themes --json                     # list TUI themes
bun run packages/cli/src/index.ts config show                       # effective user config
bun run packages/cli/src/index.ts completions bash                  # bash | zsh | fish
bun run version:check                                               # verify Cargo/packages/lock versions
bun run version:set 1.16.0                                         # bump every version
bun run package:release                                             # archive release/ for current host
bun run packages/tui/src/index.tsx fixtures/basic                   # run TUI from source (needs a TTY)
```

`oxlint` and `oxfmt` are root **devDependencies only** — never add them (or their
configs) to runtime/client dependencies or dist artifacts. `scripts/compile.ts` builds
the Rust engine and AOT-compiles the CLI/TUI with `bun build --compile --aot`, then
copies `envpilot`, `envpilot-tui` and `envpilot-engine` into `dist/`. Requires
Bun ≥ 1.5 (pinned in `.bun-version` and CI).
Compiled binaries look for the engine next to themselves; `ENVPILOT_ENGINE` and
`ENVPILOT_TUI_BIN` override binary discovery. In a dev checkout the TS client
prefers `target/debug/envpilot-engine` over `target/release`.

## Configuration files (all TOML)

- **Project analysis config**: `envpilot.toml` in the project root with strict
  unknown-key rejection (including `[types]` options; `required`,
  `ignore`, `exclude`, `projects`, `compose`, `optional_compose`, `ci_required`, `local_optional`,
  `extra_variables`, `[types]`, `[severity]`, `[section_aliases]`,
  `[variable_aliases]`). `ignore` accepts `*`/`?` globs in rule/variable parts
  (`unused-example:LEGACY_*`, `*:DEBUG_*`); `[types]` supports simple types
  (`string`, `int`, `port`, `url`, `bool`, `email`, `duration`, `uuid`, `csv`,
  `json`), `{ enum = [...] }`, `{ regex = "..." }`, `{ min = ..., max = ... }` and
  `{ minLength = ..., maxLength = ... }`. The legacy `envpilot.json` is
  still read when no TOML exists; `envpilot init` scaffolds the TOML template and
  `envpilot config schema` prints the matching JSON Schema (`schemas/envpilot.schema.json`).
- **User app config**: `$ENVPILOT_CONFIG`, else
  `$XDG_CONFIG_HOME/envpilot/config.toml`, else `~/.config/envpilot/config.toml`.
  Holds `[ui] theme = "system" | <theme-id>`, `background = true | false` and
  `border = "rounded" | "straight"`.
  `envpilot config path|init|show` inspects/manages it; `envpilot themes` lists
  themes. Bad values are reported as warnings and fall back to defaults.
  `config.example.toml` is a documented sample; this repository's own analyzer
  config is the root `envpilot.toml` (self-check: `envpilot check .` is clean).

## Non-negotiable invariants

- **Never modify project files implicitly.** The analyzer only reads. Project writes
  happen only through explicit user actions: `fix.apply`, `env.sync --write` and
  `env.generate --write` (atomic replace + backup in
  `~/.cache/envpilot/<hash>/backups/<timestamp>/`) and `rule.ignore` (atomic
  `toml_edit` update of `envpilot.toml`, comments preserved, or legacy
  `envpilot.json`). Preview is the default for `fix`, `sync` and `generate`; TUI
  confirmations require an explicit `y`. Saving TUI settings writes only the user
  config via `@envpilot/config`'s `saveAppConfig` (atomic temp+rename).
- **Secrets never leak.** Values matching secret names/patterns are masked in
  `AnalysisResult` before it leaves Rust; raw values must not be added to messages,
  logs or protocol payloads. `envpilot init` is the only command that creates a
  project config file, and only on explicit request.
- **Deterministic output.** Sort findings by severity rank, file, line, column, rule.
  Sort variables by name. Fix ids are content hashes, not counters.
- **Fail soft.** A malformed dotenv line or YAML file becomes an `invalid-syntax`
  finding; a bad user config becomes a warning; it must never panic or abort.
- **The engine owns analysis.** Keep parsing/rules/fixes in Rust. TS packages only
  format results, drive UI and pass fix ids back.
- **The interface is English-only.** All CLI help/messages, TUI labels, hints and
  docs are written in English. Engine messages are English too. Do not reintroduce
  Russian strings into user-facing output.
- **Lint and format stay clean.** Run `bun run check` (oxfmt check + oxlint +
  typecheck) before handing off. `oxlint`/`oxfmt` are development tools only; do not
  move them to runtime dependencies. Keep source organized by concern in the folders
  listed above (commands/formatters in CLI, app/components/hooks/lib in TUI).

## How the pieces fit

- `core`: `analyze_project(root) -> AnalysisResult` in `src/analysis/mod.rs`
  (`src/lib.rs` only declares modules and re-exports the public API). Config loading
  is `Config::load(root)` in `src/config.rs` (TOML first, JSON fallback).
- Analysis context (`Acc`, `Ctx`, occurrence helpers) lives in `src/analysis/ctx.rs`;
  rules run through `Ctx::run_rules` in `src/analysis/rules/mod.rs` and are split by
  concern: `sources.rs` (syntax/duplicates/dynamic), `security.rs` (public secrets),
  `env.rs` (compose/example/local/required/unused/per-occurrence) and `ci.rs`
  (missing-ci/debug). Each finding goes through `Ctx::push`, which applies `ignore`
  and `severity` overrides from config; source declarations share `record_decl` in
  `analysis/mod.rs`.
- Fixes are generated in `src/fix.rs` from finding rules and attached via `fix_id`.
  `unused-example` deliberately has **no** automatic fix: removing a key from
  `.env.example` is destructive and can delete variables used indirectly
  (dynamic access, validation schemas, cross-service Compose); fixes only append
  missing keys to the nearest project's example/local file.
- Engine (`src/main.rs`) exposes NDJSON JSON-RPC: `initialize`, `analyze`,
  `fix.apply`, `rules.list`, `rule.ignore`, `doctor`, `env.diff`, `env.sync`,
  `env.generate`, `watch.start`, `watch.stop`, `shutdown`; watcher pushes
  `analysis.updated` notifications. `rules.list` serves `src/rules.rs` (TUI rule
  help, `envpilot rules`/`explain`); `rule.ignore` uses `src/suppress.rs`;
  `env.diff`/`env.sync`/`env.generate` use `src/envfiles.rs`/`src/generate.rs`
  (secret-looking values are masked in diff results; sync and generate never copy
  values into an example file; writes are atomic with a cache backup).
  `doctor` uses `src/doctor.rs` for engine/config/git/env-file/analysis checks.
- Release tooling: `Cargo.toml` (`workspace.package.version`) is the version
  source of truth; `scripts/version.ts` keeps `Cargo.lock` and every package.json in
  sync and verifies `v*` tags in `.github/workflows/release.yml`. The release
  workflow runs tests, builds AOT binaries on Linux x86_64, macOS arm64/x86_64 and
  Windows x86_64, packages archives with `scripts/package-release.ts` (binaries,
  completions, README, LICENSE) plus `SHA256SUMS`, and publishes a GitHub release.
  `scripts/install.sh` verifies checksums and installs all three binaries to
  `~/.local/bin` (overridable with `ENVPILOT_INSTALL_DIR` / `ENVPILOT_VERSION`).
  Keep README.md command tables and rule descriptions in sync with the CLI/rules.
- CLI workflow helpers: `check --changed-only [--base <ref>]` filters findings to
  files changed since `<ref>` plus untracked files (fileless project-level findings
  stay visible); `--baseline <file>`/`--update-baseline` stores line-independent
  `{version:1, findings:[...]}` fingerprints and suppresses matching counts.
  `agent instructions [path] [--write]` prints or upserts a managed EnvPilot block in
  the project's `AGENTS.md`; `mcp [path]` runs an MCP stdio server
  (`packages/cli/src/lib/mcp/` modules) wrapping engine helpers as tools; write tools
  default to previews and require `write: true`, and project roots/file paths stay
  inside the served root; `context [path] [--json]` emits a compact agent brief
  (`contextVersion: 1`) built from `AnalysisResult`; `ignore <rule[:VARIABLE]> [path]`
  adds a project ignore entry through the engine's `rule.ignore` handler (atomic
  TOML/JSON edit, comments preserved; `--project <name>` edits that service config);
  findings carry optional `project`, `configSource`, `confidence`
  (`confirmed`/`inferred`/`unresolved`), and results list applied `configSources`;
  MCP also exposes `envpilot_config_inspect`, `envpilot_config_validate` and
  `envpilot_check`;
  `init --hook [--force]` installs `.git/hooks/pre-commit` running
  `envpilot check --changed-only --fail-on warning .`; `config validate` reports
  `config-error` findings from the engine; `sync` previews by default and appends
  only missing keys with `--write` (`--dry-run` forces preview); `generate` previews missing `.env.example` keys
  (code/Compose/config `required`/`types`) and appends `KEY=` lines with `--write`;
  `doctor` reports structured project health checks and exits `1` on errors.
- Workspace config composition (`analysis/workspace.rs`): the root config plus
  nested `<project>/envpilot.toml`/`envpilot.json` files discovered by
  `scanner::discover_project_configs` form scoped configs via
  `Config::merge_service` (service maps override root, lists union, service
  `exclude`/`compose` paths resolve relative to the service directory). Each scope
  gets partitioned sources/code/appsettings/library vars, runs its own analysis,
  and results are merged with `project`/`configSource` metadata on findings and
  variables. `--workspace`, `--project` and `--config <file>` map to
  `AnalyzeOptions { config_path, project }` over the engine `analyze` params
  `config`/`project`; running from a service directory analyzes only that service.
- Workspace discovery (`scanner::discover_config_sources(root, config)`) walks
  nested projects from the root (or only `projects = [...]` when configured), so a
  non-git workspace containing microservice repos still finds their `.env*`,
  Compose (including explicit `compose = [...]` paths such as
  `../infrastructure/docker-compose.yml`), Dockerfile, GitHub workflow and GitLab CI
  files (paths stay root-relative; `exclude` prefixes are skipped). `GitInfo` also
  falls back to nested git repositories when the root itself is not a repo, and
  `check --changed-only` unions changes from nested repositories. Fixes pick the
  nearest nested example/local env file instead of always the root one.
- Code scanning (`src/code.rs`) parses JS/TS with `oxc` only files whose content
  contains an env marker (cheap prefilter). SvelteKit `$env/static/*` imports and
  `$env/dynamic/*` object reads are extracted in `languages::scan_sveltekit` and
  merged into JS/TS results. Zod env schemas (`z.object` /
  `z.strictObject` / `z.looseObject` in env/config-oriented files or variables)
  count their SCREAMING_SNAKE keys as reads with `.optional()`/`.default()` marking
  optional reads. Python, Go, Rust, C#, PHP, Ruby and Java/Kotlin are scanned by
  focused regex modules in `src/languages/` (`os.environ`/`os.getenv`, `os.Getenv`/`os.LookupEnv`,
  `env::var`, `Environment.GetEnvironmentVariable`, Laravel `env()`/`$_ENV`/`getenv`,
  Ruby `ENV[]`/`ENV.fetch`, Java/Kotlin Spring `@Value("${KEY}")`,
  `System.getenv`, `@ConfigurationProperties`). Values referencing secret managers
  (`op://`, `sops:`, `vault://`, `doppler://`, `{{resolve:secretsmanager:...}}`) are
  `reference` values: never masked, validated or flagged as committed secrets. C# additionally understands
  ASP.NET Core `IConfiguration` (`Configuration["Section:Key"]`, `GetValue<T>`,
  `GetConnectionString`, `GetSection`/`GetRequiredSection`, `.Bind`, `.Get<T>`,
  `Configure<T>(GetSection(...))`, `AddOptions<T>().Bind(GetSection(...))`, `.Get<T>()`,
  options-class properties with `[ConfigurationKeyName]`): `:` maps to `__`, section
  prefixes bind every matching `Prefix__*` env variable, C# string constants (`BookingOptions.SectionName`)
  are resolved across files, and non-literal config keys become `unknown_sections`
  which suppress `unused-example` rather than guessing and emit an
  `unresolved-config` info finding naming the call location. `appsettings*.json` is read
  for defaults/type hints (`Section:Property` ↔ `Section__Property`), keys with
  appsettings defaults are optional, framework vars (`ASPNETCORE_*`, `DOTNET_*`,
  `Logging__*`, `AllowedHosts`) are recognised, and `PackageReference` known library
  vars (MediatR → `MEDIATR_LICENSE_KEY`) plus config `extra_variables` are optional
  reads. `Config` also supports `projects`, `compose`, `ci_required`,
  `local_optional`, `[section_aliases]` and `[variable_aliases]`. Commented-out
  assignments in `.env.example` count as documented alternatives (presence only, no
  validation/missing findings). Compose `${VAR:-default}` references do not require
  local variables. `missing-ci` only checks runtime/integration/E2E workflows
  (`services:`, Compose/run, integration/E2E/migrate/app-start commands) or the
  explicit `ci_required` list; `.github/actions/**/action.yml` composite actions are
  scanned like workflow steps. The GitHub workflow scanner parses `run:` scripts:
  inline `KEY=value`/`export` assignments become provided variables, test runners
  flag `test_runner`, and test-only source files (`tests/`, `*.test.*`, `*_test.*`,
  etc.) are excluded from `required_ci_vars`. Runner-managed (`CI`, `GITHUB_*`,
  `RUNNER_*`, `ACTIONS_*`) and test-runner-managed variables (`NODE_ENV`,
  `ASPNETCORE_ENVIRONMENT`, `DOTNET_ENVIRONMENT`, etc.)
  are never required by `missing-ci`; `ignore = ["missing-ci:VAR"]` remains the
  explicit config escape hatch.
  Reads carry an `optional` flag (fallback `??`/`||`, destructuring defaults,
  `.get`/`LookupEnv`/`.unwrap_or`/`??`) and JS/Python/Go/Rust/C# produce type hints
  (`Number`/`Boolean`/comparisons/`int()`/`strconv`/`.parse::<T>()`/`int.Parse`).
  Optional-only reads do not trigger missing-example/local/ci. Type priority:
  config → code hint → name/value inference. Per-file results (reads, dynamic,
  hints, sections) are cached by mtime+size in
  `~/.cache/envpilot/<hash>/code-cache.json`; bump `CACHE_VERSION` when extraction
  changes.
- Other sources: Dockerfiles (`src/dockerfile.rs`, `ARG`/`ENV`, presence.dockerfile),
  Kubernetes workload manifests (`src/k8s.rs`, multi-document YAML, container `env`
  literal and `valueFrom` references, presence.kubernetes), Compose `env_file`
  declarations and `.env` next to Compose files (`analysis/workspace.rs`,
  `compose.rs` `env_files`; service `compose`/`optional_compose` paths resolve from
  the service dir; missing optional files are ignored),
  GitHub `on.workflow_call.secrets` (CI-provided), GitLab `include: local`
  followed recursively in `scanner::scan_ci_sources`. `public-secret` flags
  secret-like variables with client prefixes (`VITE_`, `NEXT_PUBLIC_`, `REACT_APP_`,
  `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `VUE_APP_`, `PUBLIC_`).
- Protocol changes require updating **all three**: Rust structs (`model.rs`),
  `protocol/schema.json`, `packages/engine/src/protocol.ts`.

## UI and themes

- `packages/config/src/themes/` is the single theme registry: `types.ts` (theme
  types + `SYSTEM_THEME_ID`), `palettes.ts` (data-only dark/light palettes) and
  `index.ts` (lookup/resolution helpers). Every theme must define all `ThemeColors`
  keys as hex values.
- `system` follows the terminal the way OpenCode's TUI does: on mount (and when
  `CliRenderEvents.PALETTE` / `THEME_MODE` fire) the TUI calls
  `renderer.getPalette({ size: 256 })`. Mode priority is palette background
  brightness → `renderer.themeMode` → `COLORFGBG` → dark. When a usable palette is
  available, `themeFromTerminalPalette` derives a full palette from the terminal's
  background/foreground and ANSI colors 1–6; otherwise built-in dark/light base
  palettes are used. Pure logic lives in `packages/config/src/terminal-theme.ts`.
- Border style: `[ui] border = "rounded" | "straight"` (or `--border`) maps to
  OpenTUI `borderStyle` `"rounded"` / `"single"` through `borderStyleFor()` in
  `packages/tui/src/components/types.ts`. `s` cycles it in the TUI.
- Transparency: `background = false` (or `--no-background`) makes the TUI paint no
  background at all — no `backgroundColor` on bars, panels, rows or the root, and
  selection is shown with a `▸` marker instead of a highlight fill. The renderer is
  created with `backgroundColor: "transparent"`; the root box only fills the screen
  when backgrounds are enabled. Keep this split when adding renderables.
- TUI architecture: `src/app/App.tsx` composes hooks and renders the screen;
  `src/app/types.ts` holds app/overlay types, constants and `AppProps`;
  `src/app/chrome.ts` builds footer hints/notices; `src/app/commands.ts` builds the
  command palette list. `src/hooks/` owns state and effects: `use-engine` (analyze +
  watcher), `use-appearance` (theme/palette/border/background), `use-dashboard`
  (filters/search/sorts/derived views), `use-actions` (overlays, fixes, editor,
  palette), `use-keyboard` (key handling), `use-notice` (status notices).
  `src/components/` renders chrome and overlays (`TopChrome`, `FooterBar`,
  `OverviewPanel`, `DetailsPanel`, `PalettePanel`, `SettingsPanel`, `BulkFixPanel`,
  `HelpPanel`, `ScreenStates`). `src/lib/views/` has pure view models
  (`findings`, `variables`, `files`, `rules`, `overview`, `query`, `sorting`,
  `types`); `src/lib/detail/` builds detail-pane lines; `src/lib/editor.ts` builds
  `$EDITOR` commands; `src/lib/rules.ts` resolves rule metadata for the palette's
  rule-help command; `src/lib/text.ts` has
  display-width aware `truncate`/`padEnd`/`wrapText`/`pluralize` helpers (use them,
  not `.length`, for layout math). `index.tsx` owns renderer/client lifecycle;
  `lib/args.ts` parses `--theme`, `--[no-]background`, `--border`, `--config`, `--help`.
- Single-screen dashboard: there is **no view switching** and no separate list/detail
  screens. The only screen is the `OverviewPanel` grid with five numbered sections:
  `1: [Variables]` (presence matrix) top-left; `2: [Files]` top-right above the
  compact 2-column `3: [Source coverage]`; `4: [Findings]` bottom-left; `5: [Rules]`
  bottom-right. Each section has its own title/border, respects the rounded/straight
  border setting, uses height-aware budgets and windows long lists around the cursor
  (`a–b of N · ↑↓` when focused, `… N more` otherwise). `Tab` / `Shift+Tab` and
  number keys `1–5` focus panes in place in label order (`PANES`: 1 variables,
  2 files, 3 coverage, 4 findings, 5 rules); `↑`/`k`, `↓`/`j`, `Home`/`End` move
  the selection inside the focused pane. Source coverage is focusable but
  read-only: its pane gets the focus marker/border, Filter shows `Sort: —` and
  `Visible: 6`, and arrows/sort keys do not move off it. Search (`/` live, Enter
  applies) filters every pane, `f` cycles the Findings severity filter, `o` cycles
  the focused data pane's sort, `Esc` clears all filters; active filters are
  summarized in the Filter pane.
- Command palette: `:` or `Ctrl+P`; type to filter, ↑↓ choose, Enter run, Esc close.
  Commands cover pane focus, search, sort, filters, settings/theme picker, background/
  border, refresh, bulk fixes, shortcuts, rule help, project doctor, `.env.example`
  generate preview/confirmation, sync preview/confirmation, env diff, ignore,
  editor, quit. Do **not**
  add a command per theme: there are many themes, so the palette stays short and
  themes are chosen only through the Settings overlay's live-preview picker.
- Settings overlay (palette → "Open settings & theme picker"): Theme / Border /
  Background rows; ←→ previews live (themes re-render immediately); `s` saves to
  `config.toml` via `saveAppConfig`; Enter applies for the session; Esc reverts.
- TUI workspace support: `envpilot tui` forwards `--workspace/--project/--project-config`
  as `AnalyzeOptions` to `use-engine` and refresh/fix/editor/ignore calls (user UI
  config remains `--config`); custom project/config scope disables the root watcher.
  Finding details show `project`, `configSource`, non-confirmed `confidence`;
  variable rows/details qualify duplicate names by project; Source coverage and
  variable presence include `kubernetes`; `i` passes `finding.project` to
  `rule.ignore`. Palette also has sync preview/confirmation (`sync` overlay) and a
  read-only diff details overlay. `TUI_USAGE`/help reflect pane focus (Tab), not views.
- Context keys act on the focused pane: `Space` selects a finding with a fix (`✓`
  marker), `a` confirms bulk apply of selected fixes or all safe fixes, `Enter` on a
  Findings row opens single-fix confirmation when a fix exists or a read-only
  finding details overlay otherwise, on Variables opens variable details, and on
  Files/Rules filters Findings by that file/rule and focuses it. `i` ignores the
  selected finding (`rule:VAR`) or rule via `rule.ignore`, `e` opens the selected
  file:line in `$EDITOR` (renderer suspend/resume, `+line` / `--goto` conventions).
  `?` and `F1` open the keyboard shortcuts overlay from every dashboard pane
  regardless of selection, and from detail overlays; inside other overlays their
  own bindings apply. Doctor and generate preview open read-only `DetailsPanel`
  overlays; generate write asks `y`/`n` in a confirmation overlay. Rule documentation for the selection lives in the command
  palette (`Rule help for selection`, no key hint) and opens as a regular
  `DetailsPanel` titled `Rule help · <rule>`, never as a separate context popup.
  Keep the footer, help overlay and palette commands in sync.
- Chrome is full-bleed and densely tiled: panes are flush with the terminal edges,
  butt together with **zero gap rows/columns**, and the top row (height 3) sits
  directly above the grid with no blank line. Every dashboard pane uses the same
  horizontal inset: 1 cell after the left border and 0 cells before the right
  border (overlays such as `HelpPanel`/`DetailsPanel` keep 1-cell inner padding on
  both sides). Top panes get the inset from `paddingLeft={1}`, focusable overview
  panes from a 1-cell selection marker/header/empty-state prefix (`▸` or space; no
  extra padding), and coverage from one leading space. The two top panes are
  `Filter` (active search/kind/file/rule filters plus the focused pane's sort and
  visible count, growing 44–56% of the width to fit; search turns it into the
  active input with title `Filter · search`)
  and `Status · <path>` (live indicator + error/warning/info counters, notices, or
  search hint/match counts). There is no separate header bar, summary bar, tabs
  row, Search window or view label. The grid splits height 50/50 between the top
  and bottom rows, with the left column at 58% width; Source coverage stays compact
  (2 columns, at most 4 content rows) so Files gets the rest of the right column.
  Overlays replace the old detail screens: `DetailsPanel` (finding/variable details,
  fix confirmation, palette rule help), `HelpPanel`, `PalettePanel`, `SettingsPanel`,
  `BulkFixPanel`. The footer shows brand on the left, key hints **centered** in a
  horizontal flex row (equal side widths when space allows, natural widths +
  truncation on narrow terminals) and the `theme · border · bg` status on the right;
  the same centering applies in overlays where the status is hidden.
- Theme/background/border switches outside Settings are session-only; persistence is
  the config file.
- Minimum supported grid is 64 × 24 cells; below that the TUI shows a polite
  "Terminal too small" screen and recovers on resize. All screens (loading, error,
  empty, help, fix dialog) have designed states.
- Headless TUI tests live in `packages/tui/test/app-*.test.tsx` (shell, dashboard,
  overlays, actions) with shared fixtures/render helpers in
  `packages/tui/test/helpers/app-harness.tsx`; they use
  `@opentui/react/test-utils` with a fake engine client (`testRender`, `mockInput`,
  `captureCharFrame`, `captureSpans`). Extend them when changing the UI.
- While a confirmation dialog is open and files change, the dialog closes instead of
  applying a stale fix.

## Adding an analysis rule

Follow `.skills/add-analysis-rule/SKILL.md`. In short: collect data in the
existing parsers, emit a finding via `self.push(...)` in the matching rule method
called from `run_rules`, add a fix in
`fix.rs` only if a safe deterministic edit exists, add an integration test in
the matching `crates/envpilot-core/tests/*_analysis.rs` file (`env_analysis.rs` for
env/example/local findings, `config_analysis.rs` for config, `ci_analysis.rs`, etc.;
shared helpers live in `tests/common/mod.rs`), and document the new config knob if needed.
Rule ids are lowercase kebab-case and stable; users suppress them via `ignore`.

## Environment

Bun ≥ 1.5 (pinned in `.bun-version`; AOT compilation needs 1.5+), Rust ≥ 1.98 (edition 2024, required by oxc 0.164), Node not required.
User documentation lives in `README.md`; update it when commands, flags, rules or the
TUI keymap change.
