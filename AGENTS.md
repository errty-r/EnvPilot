# AGENTS.md — EnvPilot

EnvPilot is a project configuration linter. It compares `.env.example`, local `.env*`
files, JS/TS source code, CI configuration (GitHub Actions, GitLab CI) and Docker
Compose, then reports missing variables, unused keys, invalid value formats and
dangerous settings. It can also apply reviewable fixes.

## Repository layout

```
crates/envpilot-core/     Rust library: parsers, rules catalog, fixes, suppression, cache
crates/envpilot-engine/   Rust binary: `analyze`, `serve` (JSON-RPC over stdio)
protocol/schema.json      Source of truth for the engine protocol (v1)
packages/config/          @envpilot/config: theme registry + TOML app settings (shared by CLI and TUI)
packages/engine/          TS client for the engine + protocol types
packages/cli/             `envpilot` CLI (commander), compiled with `bun build --compile`
packages/tui/             OpenTUI + React terminal UI, compiled with `bun build --compile`
scripts/build.ts          Builds dist/ (Rust engine + both Bun binaries)
fixtures/                 Small example projects used by tests and manual checks
.opencode/skills/         Project skills: dev workflow, adding rules, evolving protocol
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
bun run typecheck                      # tsc --noEmit for all packages
bun test                               # TS unit + integration tests (needs engine binary)
bun run build                          # cargo release engine + dist/ binaries
bun run packages/cli/src/index.ts check fixtures/basic --no-color   # run CLI from source
bun run packages/tui/src/index.tsx fixtures/basic                   # run TUI from source (needs a TTY)
```

`scripts/build.ts` copies `envpilot`, `envpilot-tui` and `envpilot-engine` into `dist/`.
Compiled binaries look for the engine next to themselves; `ENVPILOT_ENGINE` and
`ENVPILOT_TUI_BIN` override binary discovery. In a dev checkout the TS client
prefers `target/debug/envpilot-engine` over `target/release`.

## Configuration files (all TOML)

- **Project analysis config**: `envpilot.toml` in the project root (`required`,
  `ignore`, `exclude`, `[types]`, `[severity]`). The legacy `envpilot.json` is still
  read when no TOML exists; `envpilot init` scaffolds the TOML template.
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
  happen only through explicit user actions: `fix.apply` (atomic replace + backup in
  `~/.cache/envpilot/<hash>/backups/<timestamp>/`) and `rule.ignore` (atomic
  `toml_edit` update of `envpilot.toml`, comments preserved, or legacy
  `envpilot.json`). Saving TUI settings writes only the user config via
  `@envpilot/config`'s `saveAppConfig` (atomic temp+rename).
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

## How the pieces fit

- `core`: `analyze_project(root) -> AnalysisResult` in `src/lib.rs`. Config loading
  is `Config::load(root)` in `src/config.rs` (TOML first, JSON fallback).
- Rules are applied inside `Ctx::run_rules` (`src/lib.rs`). Each finding goes through
  `Ctx::push`, which applies `ignore` and `severity` overrides from config.
- Fixes are generated in `src/fix.rs` from finding rules and attached via `fix_id`.
- Engine (`src/main.rs`) exposes NDJSON JSON-RPC: `initialize`, `analyze`,
  `fix.apply`, `rules.list`, `rule.ignore`, `watch.start`, `watch.stop`, `shutdown`;
  watcher pushes `analysis.updated` notifications. `rules.list` serves
  `src/rules.rs` (TUI rule help, `?`); `rule.ignore` uses `src/suppress.rs`.
- Code scanning (`src/code.rs`) parses JS/TS with `oxc` only files whose content
  contains an env marker (cheap prefilter). Python, Go, Rust and C# are scanned by
  focused regex scanners in `src/languages.rs` (`os.environ`/`os.getenv`,
  `os.Getenv`/`os.LookupEnv`, `env::var`, `Environment.GetEnvironmentVariable`).
  Reads carry an `optional` flag (fallback `??`/`||`, destructuring defaults,
  `.get`/`LookupEnv`/`.unwrap_or`/`??`) and JS/Python/Go/Rust/C# produce type hints
  (`Number`/`Boolean`/comparisons/`int()`/`strconv`/`.parse::<T>()`/`int.Parse`).
  Optional-only reads do not trigger missing-example/local/ci. Type priority:
  config → code hint → name/value inference. Per-file results (reads, dynamic,
  hints) are cached by mtime+size in `~/.cache/envpilot/<hash>/code-cache.json`;
  bump `CACHE_VERSION` when extraction changes.
- Other sources: Dockerfiles (`src/dockerfile.rs`, `ARG`/`ENV`, presence.dockerfile),
  GitHub `on.workflow_call.secrets` (CI-provided), GitLab `include: local`
  followed recursively in `scanner::scan_ci_sources`. `public-secret` flags
  secret-like variables with client prefixes (`VITE_`, `NEXT_PUBLIC_`, `REACT_APP_`,
  `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `VUE_APP_`, `PUBLIC_`).
- Protocol changes require updating **all three**: Rust structs (`model.rs`),
  `protocol/schema.json`, `packages/engine/src/protocol.ts`.

## UI and themes

- `packages/config/src/themes.ts` is the single theme registry: many dark and light
  palettes plus the special `system` theme (`SYSTEM_THEME_ID`). Every theme must
  define all `ThemeColors` keys as hex values.
- `system` follows the terminal the way OpenCode's TUI does: on mount (and when
  `CliRenderEvents.PALETTE` / `THEME_MODE` fire) the TUI calls
  `renderer.getPalette({ size: 256 })`. Mode priority is palette background
  brightness → `renderer.themeMode` → `COLORFGBG` → dark. When a usable palette is
  available, `themeFromTerminalPalette` derives a full palette from the terminal's
  background/foreground and ANSI colors 1–6; otherwise built-in dark/light base
  palettes are used. Pure logic lives in `packages/config/src/terminal-theme.ts`.
- Border style: `[ui] border = "rounded" | "straight"` (or `--border`) maps to
  OpenTUI `borderStyle` `"rounded"` / `"single"` through `borderStyleFor()` in
  `components.tsx`. `s` cycles it in the TUI.
- Transparency: `background = false` (or `--no-background`) makes the TUI paint no
  background at all — no `backgroundColor` on bars, panels, rows or the root, and
  selection is shown with a `▸` marker instead of a highlight fill. The renderer is
  created with `backgroundColor: "transparent"`; the root box only fills the screen
  when backgrounds are enabled. Keep this split when adding renderables.
- TUI architecture: `app.tsx` holds state, effects, commands and key handling;
  `components.tsx` renders chrome and overlays (`FooterBar`, `OverviewPanel`,
  `PalettePanel`, `SettingsPanel`, `RuleHelpPanel`, `BulkFixPanel`,
  `HelpPanel`); `lib/views.ts` has pure view models (filtering,
  sorting, files/rules/overview aggregation, palette filtering); `lib/detail.ts`
  builds detail-pane lines; `lib/editor.ts` builds `$EDITOR` commands; `lib/text.ts`
  has display-width aware `truncate`/`padEnd`/`wrapText`/`pluralize` helpers (use
  them, not `.length`, for layout math). `index.tsx` owns renderer/client lifecycle;
  `args.ts` parses `--theme`, `--[no-]background`, `--border`, `--config`, `--help`.
- Views: `overview` (landing dashboard of separate small bordered windows:
  `1: [Findings]` on the left; `2: [Files]` above the compact 2-column
  `5: [Source coverage]` on the right; `3: [Variables]` (presence matrix) and
  `4: [Rules]` side by side in the bottom row; each window has its own
  title/border, respects the rounded/straight border setting, uses height-aware
  budgets and shows "… more · press N" hints; severity totals live only in the
  Status pane), `findings`, `files`, `variables`, `rules`. `1–5` jump
  directly, `Tab` / `Shift+Tab` cycle. Each list supports `/` search (live while
  typing, Enter applies), `o` sort cycle, `f` severity filter, `Esc` clears all
  filters; active filters are summarized in the Filter pane.
- Command palette: `:` or `Ctrl+P`; type to filter, ↑↓ choose, Enter run, Esc close.
  Commands cover views, search, sort, filters, settings/theme picker, background/
  border, refresh, bulk fixes, shortcuts, rule help, ignore, editor, quit. Do **not**
  add a command per theme: there are many themes, so the palette stays short and
  themes are chosen only through the Settings overlay's live-preview picker.
- Settings overlay (palette → "Open settings & theme picker"): Theme / Border /
  Background rows; ←→ previews live (themes re-render immediately); `s` saves to
  `config.toml` via `saveAppConfig`; Enter applies for the session; Esc reverts.
- Context keys: `Space` selects a finding with a fix (`✓` marker), `a` confirms bulk
  apply of selected fixes or all safe fixes, `Enter` opens single fix confirmation
  (findings), filters findings by file/rule (files/rules views), `i` ignores the
  selected finding (`rule:VAR`) or rule via `rule.ignore`, `e` opens the selected
  file:line in `$EDITOR` (renderer suspend/resume, `+line` / `--goto` conventions),
  `?` opens rule help when a finding/rule/variable-with-findings is selected and
  falls back to keyboard shortcuts, `F1` always opens shortcuts. Keep the footer, help overlay
  and palette commands in sync.
- Chrome is full-bleed: panes are flush with the terminal edges (no outer
  left/right margin), separated by 1-cell gaps with 1-cell inner padding. The top
  row has two bordered `Filter` / `Status` panes (Filter shows the current view in
  its title plus active search/kind/file/rule filters, sort and visible count and
  grows 44–56% of the width to fit them; Status shows the project path in its title,
  live indicator and error/warning/info counters). There is no separate header bar,
  summary bar, tabs row or Search window: search lives in the Filter pane (active
  input `Search: …▌` with `Filter · <view> · search` title), while the Status pane
  shows the hint (`Type to search · Enter apply · Esc cancel`) or live match counts
  across views. Temporary notices also appear in the Status pane (replacing stats
  until dismissed).
- Overview is asymmetric, not equal rows: `1: [Findings]` fills the left side of the
  top area; the right side stacks `2: [Files]` above `5: [Source coverage]`, which
  always uses a compact 2-column layout (at most 4 content rows + optional totals)
  so it never dominates the grid; the bottom row holds `3: [Variables]` and
  `4: [Rules]` side by side and gets the larger share of height. Findings has no
  duplicate severity summary row. List views use `1: [<View>] · N` (list) and
  `2: [Details]` (details) with `── Section ──` separators and 1-cell inner padding.
  The footer shows brand, key hints and the `theme · border · bg` status.
- Theme/background/border switches outside Settings are session-only; persistence is
  the config file.
- Minimum supported grid is 64 × 24 cells; below that the TUI shows a polite
  "Terminal too small" screen and recovers on resize. All screens (loading, error,
  empty, help, fix dialog) have designed states.
- Headless TUI tests live in `packages/tui/test/app.test.tsx` and use
  `@opentui/react/test-utils` with a fake engine client (`testRender`, `mockInput`,
  `captureCharFrame`, `captureSpans`). Extend them when changing the UI.
- While a confirmation dialog is open and files change, the dialog closes instead of
  applying a stale fix.

## Adding an analysis rule

Follow `.opencode/skills/add-analysis-rule/SKILL.md`. In short: collect data in the
existing parsers, emit a finding via `ctx.push(...)` in `run_rules`, add a fix in
`fix.rs` only if a safe deterministic edit exists, add an integration test in
`crates/envpilot-core/tests/analyze.rs`, and document the new config knob if needed.
Rule ids are lowercase kebab-case and stable; users suppress them via `ignore`.

## Environment

Bun ≥ 1.4, Rust ≥ 1.98 (edition 2024, required by oxc 0.164), Node not required.
README/user documentation is intentionally written after the feature set stabilises.
