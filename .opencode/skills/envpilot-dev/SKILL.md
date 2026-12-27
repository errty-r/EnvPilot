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
bun run typecheck                            # tsc --noEmit, whole workspace
bun test                                     # TS tests; needs the engine binary
```

Run the tools from source:

```sh
bun run packages/cli/src/index.ts check fixtures/basic --no-color
bun run packages/cli/src/index.ts check fixtures/basic --format json --fail-on never
bun run packages/cli/src/index.ts fix fixtures/basic            # dry-run preview
bun run packages/tui/src/index.tsx fixtures/basic               # interactive TTY only
bun run packages/cli/src/index.ts themes --json                 # list UI themes
bun run packages/cli/src/index.ts config show                   # effective user config
```

To exercise the TUI without a real terminal, use `script` with a pipe:

```sh
rm -rf /tmp/ep-tui && cp -r fixtures/basic /tmp/ep-tui
(sleep 2; printf 'j'; sleep 0.2; printf '\r'; sleep 0.8; printf 'y'; sleep 1; printf 'q'; sleep 0.2) \
  | timeout 20 script -qec "bun run packages/tui/src/index.tsx /tmp/ep-tui" /tmp/tui.log
```

## Configuration and themes

- Project analysis config: `envpilot.toml` (preferred) or legacy `envpilot.json` in
  the project root. `envpilot init` writes the TOML template.
- User app config: `ENVPILOT_CONFIG` → `$XDG_CONFIG_HOME/envpilot/config.toml` →
  `~/.config/envpilot/config.toml`. `envpilot config init|path|show` manages it.
  `[ui] theme = "system" | <theme id>`, `background = true|false`,
  `border = "rounded" | "straight"`.
- Themes are data-only in `packages/config/src/themes.ts`; `system` mirrors
  OpenCode: `renderer.getPalette({ size: 256 })` + `CliRenderEvents.PALETTE` /
  `THEME_MODE`, mode from palette background → `themeMode` → `COLORFGBG` → dark, and
  a palette derived from the terminal's own bg/fg/ANSI colors when available
  (`terminal-theme.ts`). When adding a theme, define every `ThemeColors` key as a
  6-digit hex color; tests in `packages/config/test` check this.
- Border style maps to OpenTUI `"rounded"` / `"single"` via `borderStyleFor()`.
  Minimum supported grid is 64 × 18; below that the TUI shows a "Terminal too small"
  screen. The `?` overlay lists all shortcuts; keep it in sync when adding keys.
- The Overview dashboard (`OverviewPanel` in `components.tsx`, model from
  `buildOverview` in `lib/views.ts`, which accepts a search query) is an asymmetric
  grid: `1: [Findings]` large on the left; `2: [Files]` over always-compact
  two-column `5: [Source coverage]` on the right; `3: [Variables]` and
  `4: [Rules]` side by side at the bottom and getting the larger share of height.
  Each window uses the configured border style, height-aware row budgets and tight
  1-cell inner padding — keep them as distinct windows, keep Coverage compact and
  do not duplicate severity totals inside Findings (they live in Status).
- Chrome is full-bleed (no outer left/right margin) with two bordered top panes:
  `Filter · <view>` (active filters/sort/visible, grows 44–56% to fit) and
  `Status · <path>` (live + counts, notices, or search hint/match counts). There is
  no separate Search window: `/` turns the Filter pane into the active search input
  (`Filter · <view> · search`, `Search: …▌`) and the Status pane shows
  `Type to search…` or `Matches  N findings · N files · N variables · N rules`.
  List views use `1: [<View>] · N` / `2: [Details]` with `── Section ──`
  separators and 1-cell padding; the footer carries brand, hints and
  `theme · border · bg`. Temporary notices go to the Status pane. The command
  palette must stay short: themes are selected in the Settings overlay, never as
  one palette command per theme.
- TUI layout math uses `packages/tui/src/lib/text.ts` (`truncate`, `padEnd`,
  `wrapText`, `pluralize`) so CJK/emoji/combining text stays aligned. Headless UI
  tests in `packages/tui/test/app.test.tsx` use `@opentui/react/test-utils` with a
  fake engine client — run `bun test packages/tui` after any UI change.
- Test transparency by running the TUI with `--no-background` (or
  `background = false`) under `script` and asserting the log contains no
  `48;2;…` / `48;5;…` background sequences, e.g.:
  `ENVPILOT_CONFIG=/tmp/transparent.toml bun run packages/tui/src/index.tsx /tmp/ep-tui`.
- UI text must be English-only. `packages/cli/test` asserts pretty output has no
  Cyrillic; keep TUI strings English too.

## Full build (dist/)

```sh
bun run build            # cargo release + scripts/build.ts -> dist/{envpilot,envpilot-tui,envpilot-engine}
bun run scripts/build.ts # reuse existing release engine (cargo build still runs; harmless)
```

Compiled binaries resolve `envpilot-engine` from the same directory. Override with
`ENVPILOT_ENGINE=/path/to/engine`. `envpilot tui` finds `envpilot-tui` next to
itself, or falls back to the workspace source entry in a dev checkout.

## Debugging tips

- The engine is stateless per request except the watcher. To inspect exact output:
  `./target/debug/envpilot-engine analyze fixtures/basic | python3 -m json.tool`.
- In a dev checkout the TS client prefers `target/debug/envpilot-engine` over
  `target/release` (so a stale release build cannot mask your changes). Run
  `cargo build -p envpilot-engine` after every Rust edit.
- Per-file code-read cache lives in `~/.cache/envpilot/<hash>/code-cache.json`.
  Delete that file or bump `CACHE_VERSION` in `crates/envpilot-core/src/scanner.rs`
  after changing extraction logic.
- Fix backups are written under `~/.cache/envpilot/<hash>/backups/<timestamp>/`.
- `fixtures/basic/.env.local` is intentionally committed (negated in root
  `.gitignore`) and is used by both Rust and TS tests. Do not mutate fixtures in
  tests — copy them to a temp directory first.

## Before handing off

1. `cargo test --workspace` passes.
2. `cargo build -p envpilot-engine` succeeds (TS tests use the debug binary).
3. `bun run typecheck` and `bun test` pass.
4. If behavior or UI changed, run the CLI/TUI against `fixtures/basic` (or a temp
   copy when applying fixes) and check the rendered output. For TUI changes also
   smoke-test `--theme <id>`, `--no-background` and `--border straight` under
   `script`, and run the headless UI tests (`bun test packages/tui`).
5. Docs: update `AGENTS.md` and the relevant `.opencode/skills/*/SKILL.md` when you
   add config keys, commands, keys or invariants.
