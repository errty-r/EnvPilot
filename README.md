# ◆ EnvPilot

**Project configuration linter for `.env` files, CI workflows, Docker Compose and source code.**

[![CI](https://github.com/errty-r/EnvPilot/actions/workflows/ci.yml/badge.svg)](https://github.com/errty-r/EnvPilot/actions/workflows/ci.yml)
[![Release](https://github.com/errty-r/EnvPilot/actions/workflows/release.yml/badge.svg)](https://github.com/errty-r/EnvPilot/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Bun](https://img.shields.io/badge/Bun-%E2%89%A51.5-000?logo=bun&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-%E2%89%A51.98-orange?logo=rust&logoColor=white)

EnvPilot checks that your environment configuration agrees with itself: every variable
your code reads is declared in `.env.example`, provided in CI, Compose and Kubernetes,
present in local env files, and typed correctly — and nothing dangerous or unused slips
through.

It ships as a Rust analysis engine plus three self-contained Bun executables (no runtime
required): a CLI, a full-screen TUI dashboard and the engine binary.

---

## Highlights

- **One source of truth, every source checked** — dotenv files, JS/TS (via `oxc`,
  including Zod env schemas and SvelteKit `$env/static|dynamic`), Python, Go, Rust,
  PHP/Laravel, Ruby, Java/Kotlin Spring, C#/ASP.NET Core `IConfiguration`,
  Dockerfiles, Docker Compose, Kubernetes workloads, GitHub Actions and GitLab CI.
- **Workspace-aware** — discovers nested projects, Compose files and CI inside
  multi-repository workspace roots even when the root itself is not a git repository.
- **17 focused rules** — missing keys, unused keys, missing CI variables, invalid values,
  weak/default secrets, public client-side secrets, Compose interpolation, CI debug flags
  and more.
- **Reviewable fixes** — additive automatic edits with previews, atomic writes and
  backups outside the project; keys are never auto-removed from `.env.example`.
- **Single-screen TUI** — dense multi-pane dashboard with live filtering/search, themes,
  rounded/straight borders and transparent backgrounds.
- **Built for CI** — `--changed-only`, baselines, SARIF/GitHub/JSON output, exit-code
  control, pre-commit hook and shell completions.
- **Env file tooling** — `diff` two dotenv files with secret masking, `sync` missing
  keys safely and `generate` `.env.example` additions (preview by default, backups on write).
- **Project doctor** — `envpilot doctor` checks the engine, config, git, env files and
  current analysis; also available from the TUI command palette.
- **Agent-ready** — `envpilot context --json` for a compact brief, `envpilot mcp` for
  the Model Context Protocol, `envpilot ignore` for safe suppressions and
  `envpilot agent instructions --write` for an `AGENTS.md` block.

---

## Preview

```text
╭─ Filter ────────────────────────────────╮ ╭─ Status · /home/me/app ───────────────╮
│ Sort: name  Visible: 34                  │ │ ● live ✖ 0 errors ▲ 36 warnings ● 0  │
╰──────────────────────────────────────────╯ ╰───────────────────────────────────────╯

╭─ ▸ 1: [Variables] · 34 ─────────────────╮ ╭─ 2: [Files] · 4 ──────────────────────╮
│ VARIABLE         EX LC CI CM CD DF TYPE │ │ .env.example             ██████████ 34 │
│ ▸ NODE_ENV       ●  ·  ·  ·  ●  · enum  │ │ src/app.module.ts        ██       2   │
│   PORT           ●  ●  ·  ·  ●  · port  │ │ .github/workflows/ci.yml ░        0   │
│   JWT_SECRET     ●  ·  ·  ·  ●  · string│ │ Dockerfile               ░        0   │
│   ...                                    │ ╰───────────────────────────────────────╯
│                                          │ ╭─ 3: [Source coverage] ────────────────╮
│                                          │ │ example 33/34   code  2/34            │
│                                          │ │ local    0/34   ci    0/34            │
│                                          │ │ compose  0/34   dockerfile 1/34       │
╰──────────────────────────────────────────╯ ╰───────────────────────────────────────╯
╭─ 4: [Findings] · 36 ────────────────────╮ ╭─ 5: [Rules] · 16 ─────────────────────╮
│ ▲ unused-example      JWT_SECRET  :3     │ │ ▲ unused-example       ██████████ 32  │
│ ▲ unused-example      JWT_ISSUER  :5     │ │ ▲ missing-ci           ██        2   │
│ ▲ missing-ci          NODE_ENV    :1     │ │ ✖ invalid-format       ░         0   │
│ ...                                      │ │ ...                                   │
╰──────────────────────────────────────────╯ ╰───────────────────────────────────────╯
 ◆ EnvPilot v0.1.0   ↑↓ move  Tab pane  : commands  ? help  q quit   Midnight · rounded · bg on
```

---

## Installation

### Install script (Linux / macOS)

```sh
curl -fsSL https://raw.githubusercontent.com/errty-r/EnvPilot/main/scripts/install.sh | sh
```

The script downloads the matching release archive, verifies `SHA256SUMS`, and installs
`envpilot`, `envpilot-tui` and `envpilot-engine` into `~/.local/bin`.

- Choose another directory: `ENVPILOT_INSTALL_DIR=/usr/local/bin ...`
- Pin a release: `ENVPILOT_VERSION=v0.1.0 ...`

### Manual download

Grab an archive for your platform from the [Releases](https://github.com/errty-r/EnvPilot/releases)
page (Linux x86_64, macOS arm64/x86_64, Windows x86_64), unpack it and keep the three
executables **in the same directory** (the CLI and TUI locate `envpilot-engine` next to
themselves):

```sh
tar -xzf envpilot-v0.1.0-x86_64-unknown-linux-gnu.tar.gz
sudo install -m755 envpilot envpilot-tui envpilot-engine /usr/local/bin/
```

> The archives also include shell completions under `completions/` (`envpilot.bash`,
> `_envpilot`, `envpilot.fish`).

### From source

Requirements: **Bun ≥ 1.5** (pinned in `.bun-version`), **Rust ≥ 1.98** (edition 2024), no Node.js.

```sh
bun install
bun run compile
sudo install -m755 dist/envpilot dist/envpilot-tui dist/envpilot-engine /usr/local/bin/
```

If the binaries are separated from the engine, point to it explicitly with
`ENVPILOT_ENGINE=/path/to/envpilot-engine`.

---

## Quick start

```sh
cd your-project

envpilot tui                          # full-screen dashboard (or just `envpilot` in a TTY)
envpilot check .                      # grouped, colored report
envpilot check . --format json        # pretty | json | github | sarif
envpilot check . --fail-on error      # exit 1 only on errors (error | warning | info | never)
envpilot check . --changed-only       # only findings in changed/untracked files
envpilot check . --baseline .envpilot-baseline.json --update-baseline
envpilot check . --baseline .envpilot-baseline.json
```

Fix, compare and sync configuration:

```sh
envpilot fix .                        # preview automatic fixes
envpilot fix . --write                # apply (atomic, with backup)
envpilot fix . --write --safe         # only fixes marked safe

envpilot diff .env.example .env.local # changed/missing keys, secrets masked
envpilot sync .                       # preview missing keys (.env.example -> .env.local)
envpilot sync . --write               # append them (with backup)
envpilot sync . --from .env.local --to .env.example --write   # values are never copied into example files

envpilot generate .                   # preview missing keys for .env.example (empty values)
envpilot generate . --write           # append them atomically with a backup
envpilot doctor .                     # project, config, git, env-file and analysis checks
```

Configure and explore:

```sh
envpilot init .                       # create envpilot.toml
envpilot init . --hook                # also install a git pre-commit hook
envpilot config validate .            # validate envpilot.toml
envpilot config show                  # effective user UI settings
envpilot rules --category security    # list rules
envpilot explain missing-local        # rule documentation and config snippet
envpilot themes                       # list TUI themes
envpilot completions bash > envpilot.bash   # bash | zsh | fish
```

Use EnvPilot from coding agents:

```sh
envpilot context . --json              # compact brief: env files, findings, fixes, next commands
envpilot mcp .                         # MCP stdio server (analyze, doctor, rules, fix, generate, sync, ignore)
envpilot ignore missing-ci:OPTIONAL .  # add a suppression to envpilot.toml
envpilot agent instructions . --write  # add a managed block to AGENTS.md
```

---

## CLI reference

| Command | What it does |
| --- | --- |
| `envpilot [tui] [path]` | Open the TUI (default command in a TTY; prints help otherwise). |
| `envpilot check [path]` | Analyze the project. Options: `-f, --format <pretty\|json\|github\|sarif>`, `--fail-on <error\|warning\|info\|never>`, `--changed-only`, `--base <ref>`, `--baseline <file>`, `--update-baseline`, `--workspace <path>`, `--project <name>`, `--config <file>`, `--no-color`. |
| `envpilot fix [path]` | Preview/apply automatic fixes: `--write`, `--dry-run`, `--safe`, `--json`, `--no-color`. |
| `envpilot generate [path]` | Preview/add missing `.env.example` keys from code, Compose and config `required`/`types`: `--write`, `--dry-run`, `--json`, `--no-color`. New lines are `KEY=` (values are never copied). |
| `envpilot doctor [path]` | Check engine, project config, git, `.env.example`, local env files and analysis: `--json`, `--no-color`. Exits `1` when a check reports an error. |
| `envpilot diff <left> <right>` | Compare two dotenv files; secret values are masked; exits `1` when they differ. |
| `envpilot sync [path]` | Preview/append keys missing from the target: `--from <file>` (default `.env.example`), `--to <file>` (default `.env.local`), `--write`, `--dry-run`, `--json`. |
| `envpilot rules` | List rules: `--category <category>`, `--json`, `--no-color`. |
| `envpilot explain <rule>` | Show a rule's description, fix hint and config snippet: `--json`, `--no-color`. |
| `envpilot ignore <rule[:VARIABLE]> [path]` | Add an entry to the project `ignore` list in `envpilot.toml` (comments and formatting preserved): `--project <name>` for a workspace service config, `--json`, `--no-color`. |
| `envpilot context [path]` | Print a compact project brief for coding agents (env files, findings, available fixes, next commands): `--json`, `--workspace <path>`, `--project <name>`, `--config <file>`. |
| `envpilot agent instructions [path]` | Print EnvPilot usage instructions for coding agents, or add/update the managed block in `AGENTS.md` with `--write`. |
| `envpilot mcp [path]` | Run the Model Context Protocol server over stdio for coding agents (`envpilot_analyze`, `envpilot_doctor`, `envpilot_rules`, `envpilot_explain`, `envpilot_diff`, `envpilot_config_inspect`, `envpilot_config_validate`, `envpilot_check`, `envpilot_generate`, `envpilot_sync`, `envpilot_fix`, `envpilot_ignore`). Writes are previews unless `write: true` is passed explicitly; `envpilot_ignore` accepts `project`. |
| `envpilot init [path]` | Create `envpilot.toml` (`--json` for legacy `envpilot.json`); `--hook [--force]` installs `.git/hooks/pre-commit`. |
| `envpilot tui [path]` | Open the TUI with `--theme <name>`, `--no-background`, `--border <rounded\|straight>`, `--config <path>` (user UI config), `--workspace <path>`, `--project <name>`, `--project-config <file>`. |
| `envpilot config path\|init\|show\|validate` | Inspect/create/validate user config or project config. `config schema` prints the JSON Schema for `envpilot.toml`. |
| `envpilot themes` | List available TUI themes (`--json`). |
| `envpilot completions <bash\|zsh\|fish>` | Print a shell completion script. |

Exit codes: `0` success / nothing to fail, `1` findings at or above `--fail-on`, `2` usage or engine error.

### Agent integration

EnvPilot is designed to be driven by coding agents without parsing prose:

- `envpilot context . --json` returns a compact brief (`contextVersion: 1`): env
  files, findings with locations and fixability, available fixes and next commands.
- `envpilot mcp .` starts a Model Context Protocol server over stdio with tools
  `envpilot_analyze`, `envpilot_doctor`, `envpilot_rules`, `envpilot_explain`,
  `envpilot_diff`, `envpilot_config_inspect`, `envpilot_config_validate`,
  `envpilot_check`, `envpilot_generate`, `envpilot_sync`, `envpilot_fix` and
  `envpilot_ignore`. Write tools preview by default and only write with
  `write: true`; `envpilot_ignore` edits a project config atomically (supports
  `project`). Results include `project`, `configSource`, `confidence` and
  `configSources` so agents can see which config supplied each rule.
- `envpilot agent instructions . --write` adds or updates a managed EnvPilot block
  in the project's `AGENTS.md` (existing content is preserved).
- `envpilot ignore <rule[:VARIABLE]> .` is the CLI equivalent of the TUI suppress
  action and keeps `envpilot.toml` comments/formatting intact.
- `envpilot check --format json|sarif` and `envpilot rules --json` stay stable for
  scripts and CI.

---

## Configuration

### Project config — `envpilot.toml`

All keys are optional; legacy `envpilot.json` is still read when no TOML exists.

```toml
# Variables that must be set in local env files.
required = ["DATABASE_URL"]

# Suppress by rule ("unused-example"), rule + variable ("missing-ci:OPTIONAL")
# or glob patterns ("unused-example:LEGACY_*", "*:DEBUG_*").
ignore = ["missing-ci:OPTIONAL"]

# Paths excluded from code scanning and config discovery, relative to the root.
exclude = ["vendor"]

# Workspace project directories and extra Compose files (relative to the root).
projects = ["gateway/identity", "management"]
compose = ["../infrastructure/docker-compose.yml"]
optional_compose = ["../infra/compose.local.yml"]  # missing files are ignored

# CI/local/library controls.
ci_required = ["DATABASE_URL"]     # checked even when CI only runs unit tests
local_optional = ["SENTRY_DSN"]    # never required in local env files
extra_variables = ["CUSTOM_LIB_KEY"]

[types]
PORT = "port"                 # string | int | port | url | bool | email | duration | uuid | csv | json
API_URL = "url"
NODE_ENV = { enum = ["development", "test", "production"] }
SLUG = { regex = "^[a-z0-9-]+$" }
WORKERS = { min = 1, max = 32 }
SERVICE_NAME = { minLength = 2, maxLength = 40 }

[severity]
missing-ci = "info"           # error | warning | info
unused-example = "error"

# Project-specific aliases (optional).
[section_aliases]
Settings = "Booking"          # GetSection("Settings") binds Booking__*

[variable_aliases]
DB_URL = "DATABASE_URL"       # code/example references map to DATABASE_URL
```

Validate it with `envpilot config validate .` — unknown keys are rejected and invalid
configs are reported as `config-error` findings without crashing analysis.
`envpilot config schema` prints the JSON Schema for editor autocompletion and agents
(the checked-in copy is [`schemas/envpilot.schema.json`](schemas/envpilot.schema.json)).

### User config — TUI settings

Path: `$ENVPILOT_CONFIG`, else `$XDG_CONFIG_HOME/envpilot/config.toml`, else
`~/.config/envpilot/config.toml`.

```toml
[ui]
theme = "midnight"            # or "system" or any id from `envpilot themes`
background = true             # false = transparent terminal background
border = "rounded"            # rounded | straight
```

`envpilot config init` creates it, `envpilot config show` prints the effective values,
and the Settings overlay in the TUI previews changes live (`s` saves).

---

## Rules

| Rule | Default | Category | Checks |
| --- | --- | --- | --- |
| `invalid-syntax` | error | syntax | Malformed dotenv lines or Compose/CI YAML. |
| `config-error` | error | config | Invalid `envpilot.toml` / legacy JSON. |
| `duplicate-key` | warning | env | The same key defined more than once in a dotenv file. |
| `missing-example` | warning | env | A variable used in code/Compose is not declared in `.env.example`. |
| `missing-local` | warning | env | A used variable is declared in `.env.example` but not set locally. |
| `missing-ci` | warning | ci | A variable needed by a runtime/integration/E2E GitHub Actions workflow is not provided by CI. |
| `missing-required` | error | config | A `required` variable is missing from local env files. |
| `required-empty` | warning | env | A required/typed variable is empty locally. |
| `unused-example` | warning | env | A key in `.env.example` is never read in code/CI/Compose. |
| `invalid-format` | error | types | A value does not match its configured/inferred type. |
| `compose-unset` | warning | compose | Compose references `${VAR}` with no default and no local value. |
| `secret-committed` | error | security | A secret-like value sits in a committable file. |
| `weak-default` | warning | security | A secret has a guessable default (password, postgres, changeme, …). |
| `prod-debug-in-ci` | warning | ci | CI enables `NODE_ENV=development` or DEBUG/VERBOSE flags. |
| `public-secret` | error | security | A secret is exposed through a client-side prefix (`VITE_`, `NEXT_PUBLIC_`, …). |
| `dynamic-access` | info | code | Code uses computed `process.env[...]` access. |
| `unresolved-config` | info | code | A framework config lookup (C# `GetSection`/`Bind`, `@ConfigurationProperties`) could not be resolved statically. |

Run `envpilot explain <rule>` for details and `envpilot rules` for the live catalog.

`unused-example` findings intentionally have no automatic fix: deleting a key from
`.env.example` can be destructive when usage is indirect (dynamic access, validation
schemas, Compose bindings). Remove or ignore such keys manually after review.

Secret-manager references in env files (`op://...`, `sops:...`, `vault://...`,
`doppler://...`, `{{resolve:secretsmanager:...}}`) are treated as references: they
are not masked, format-validated or reported as committed secrets.

### Kubernetes, PHP, Ruby and Java/Kotlin

Kubernetes workload manifests (Pod/Deployment/StatefulSet/DaemonSet/Job/CronJob)
are scanned for container `env` entries, including `valueFrom` Secret/ConfigMap
references. PHP/Laravel (`env()`, `$_ENV`, `$_SERVER`, `getenv()`), Ruby
(`ENV[]`, `ENV.fetch`) and Java/Kotlin Spring (`@Value("${KEY}")`,
`System.getenv`, `@ConfigurationProperties`) environment reads are detected without
extra configuration.

### Workspaces and monorepos

Run `envpilot check <workspace-root>` from a directory that is not itself a git
repository: config discovery walks nested services (skipping `exclude` prefixes),
finds their `.env*`, Compose, Dockerfile and CI files, and `--changed-only` unions
changes from nested git repositories. Set `projects = [...]` in the root
`envpilot.toml` to limit discovery to listed project directories, and `compose =
[...]` to include Compose files from a sibling repository (paths stay root-relative;
fixes target the nearest nested example/local env file).
Compose `env_file` entries and `.env` files next to a Compose file are linked to
container variables/interpolation; service-level `compose`/`optional_compose` paths
resolve relative to the service directory. Missing optional Compose files are
ignored.

A workspace root can compose per-service configs automatically:

```toml
# envpilot.toml (workspace root)
projects = ["gateway/identity", "management"]
```

```toml
# management/envpilot.toml
ignore = ["missing-ci:DB_*"]
required = ["DATABASE_URL"]
[types]
PORT = "port"
```

`envpilot check .` from the workspace root loads every discovered service
`envpilot.toml`/`envpilot.json` and applies its `types`, aliases, `ignore`,
`required`, `local_optional`, `ci_required`, `severity`, `extra_variables` and
`exclude` only to files inside that service directory; root settings remain
workspace-wide defaults. Service `compose`/`exclude` paths are resolved relative to
the service directory. Findings and variable reports carry `project` and
`configSource` fields so it is clear which project/config produced them.

Select a scope explicitly:

```sh
envpilot check --workspace . --project management
envpilot check --config management/envpilot.toml
```

Running inside a service (`cd management && envpilot check .`) uses only that
service's config. `--project` restricts findings/files/variables to one project;
`--config` uses the given config file as the project root config (root defaults to
its directory unless `--workspace` is also passed).

### ASP.NET Core and C# configuration

EnvPilot understands `IConfiguration` reads and maps them to double-underscore env
variables:

- `Configuration["Booking:Window"]`, `GetValue<bool>("ApplyMigrations")`,
  `GetConnectionString("Postgres")` → `ConnectionStrings__Postgres`;
- `GetSection("Booking")`, `GetSection(...).Bind(...)`, `.Get<T>()`,
  `AddOptions<T>().Bind(GetSection(...))` and
  `Configure<T>(configuration.GetSection(...))` bind every `Booking__*` key;
- options-class properties become env variable names (`WindowMinutes` →
  `Booking__WindowMinutes`) with type hints; `[ConfigurationKeyName("...")]`
  overrides the property name;
- C# string constants such as `BookingOptions.SectionName` are resolved across
  project files;
- `appsettings*.json` files are read for defaults and type hints (`Section:Property`
  ↔ `Section__Property`), so keys with appsettings defaults are treated as optional
  in env files;
- framework variables (`ASPNETCORE_*`, `DOTNET_*`, `Logging__*`, `AllowedHosts`) and
  known library variables from `PackageReference` (for example MediatR →
  `MEDIATR_LICENSE_KEY`) are recognised as used;
- commented-out alternatives in `.env.example` (`# ConnectionStrings__Postgres=...`)
  document optional variables without producing `missing-example`;
- unresolved config sections suppress `unused-example` and report an
  `unresolved-config` info finding instead of guessing;
- `local_optional = [...]` and `extra_variables = [...]` cover project-specific
  optional/local and library variables, and `[section_aliases]` /
  `[variable_aliases]` map project-specific names.

`missing-ci` only applies to variables actually needed by processes launched in CI:

- unit-test-only workflows (no `services:`, Docker Compose/run, integration/E2E or
  app start commands) do not trigger `missing-ci` for every code read;
- variables read only in test files (`tests/`, `*.test.ts`, `*_test.go`, ...) are
  ignored for `missing-ci`;
- `KEY=value` assignments and `export KEY=value` in workflow `run:` scripts count
  as CI-provided values (including `$GITHUB_ENV` patterns);
- runner-managed variables (`CI`, `GITHUB_*`, `RUNNER_*`, `ACTIONS_*`) and test
  runner variables (e.g. `NODE_ENV`, `JEST_WORKER_ID`, `PYTEST_CURRENT_TEST`,
  `ASPNETCORE_ENVIRONMENT`, `DOTNET_ENVIRONMENT`) do not need declarations when a
  test runner runs;
- composite actions under `.github/actions/**/action.yml` contribute their `env:`
  and `run:` scripts like workflow steps;
- use `ci_required = [...]` to require specific variables even in unit-only CI, and
  `ignore = ["missing-ci:VARIABLE"]` for explicit project exceptions.

---

## TUI keybindings

| Key | Action |
| --- | --- |
| `1`–`5`, `Tab` / `Shift+Tab` | Focus pane: Variables, Files, Source coverage, Findings, Rules. |
| `↑`/`k`, `↓`/`j`, `Home`/`End` | Move selection in the focused pane. |
| `Enter` | Open fix confirmation / details (Findings, Variables); filter Findings by file/rule (Files, Rules). |
| `/` | Search all panes (live while typing; `Enter` applies, `Esc` cancels). |
| `f` / `o` / `Esc` | Cycle severity filter / sort order / clear all filters. |
| `Space` / `a` | Select a finding's fix / apply selected or all safe fixes. |
| `i` | Ignore the selected finding (`rule:VAR`) or rule. |
| `e` | Open the selected file and line in `$EDITOR`. |
| `:` or `Ctrl+P` | Command palette (rule help, project doctor, `.env.example` generate preview/write, env diff, sync preview/confirmation). |
| `?` or `F1` | Keyboard shortcuts. |
| `t` / `b` / `s` | Next theme / toggle background / toggle border style. |
| `r` | Refresh analysis. |
| `q` | Quit. |

Minimum supported grid: **64 × 24**. Below that, a polite resize screen is shown.

The TUI accepts `--workspace <path>`, `--project <name>` and `--project-config <file>`
(the user UI config stays `--config <path>`). Finding details show `project`,
`configSource` and non-confirmed `confidence`; variable rows/details keep
same-named variables from different services separate (project-qualified).
Ignoring a finding from a workspace service writes to that service's config.

---

## CI, baselines and hooks

`envpilot init . --hook` writes a `.git/hooks/pre-commit` hook:

```sh
#!/bin/sh
# envpilot pre-commit hook
exec envpilot check --changed-only --fail-on warning .
```

For GitHub Actions, install the release and analyze the PR diff:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- run: curl -fsSL https://raw.githubusercontent.com/errty-r/EnvPilot/main/scripts/install.sh | sh
- run: echo "$HOME/.local/bin" >> "$GITHUB_PATH"
- run: envpilot check . --changed-only --base "origin/${{ github.base_ref }}" --format sarif > envpilot.sarif
```

Baselines let existing findings pass while new ones still fail CI:

```sh
envpilot check . --baseline .envpilot-baseline.json --update-baseline
envpilot check . --baseline .envpilot-baseline.json
```

Baseline fingerprints are line-independent; the baseline file is plain JSON
(`{"version":1,"findings":[...]}`) and belongs in version control.

---

## Development

```sh
bun install
cargo build -p envpilot-engine        # debug engine used by TS clients/tests
bun run check                         # oxfmt check + oxlint + tsc
bun test && cargo test --workspace    # TS + Rust tests
bun run compile                       # AOT binaries -> dist/
bun run package:release               # archive for the current platform -> release/
bun run version:check                 # verify versions across Cargo/packages/lockfile
bun run version:set 1.16.0            # bump all versions from Cargo.toml
```

### Project layout

```text
crates/envpilot-core/     Rust library: parsers, scanners, rules, fixes, env files
crates/envpilot-engine/   JSON-RPC engine binary (analyze, fix, rules, doctor, env.diff/sync/generate)
protocol/schema.json      Source of truth for the engine protocol (v1)
schemas/envpilot.schema.json  JSON Schema for envpilot.toml
packages/config/          themes, terminal palette derivation, user TOML config
packages/engine/          TypeScript client + protocol types
packages/cli/             commander CLI, formatters, baselines, completions, MCP server
packages/tui/             OpenTUI + React dashboard
scripts/                  compile.ts, package-release.ts, version.ts, install.sh
.skills/                  Project skills for agents (dev workflow, rules, protocol, releases)
fixtures/                 Example projects used by tests and manual checks
```

`oxlint` and `oxfmt` are root devDependencies only; they are not bundled into the
executables. Releases are built natively on Linux x86_64, macOS arm64/x86_64 and
Windows x86_64 by `.github/workflows/release.yml` when a `v*` tag is pushed:

```sh
bun run version:set 1.16.0
git commit -am "chore: release v1.16.0"
git tag v1.16.0 && git push origin dev --tags
```

---

## License

[MIT](LICENSE) © 2026 EnvPilot contributors
