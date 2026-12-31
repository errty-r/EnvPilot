---
name: evolve-engine-protocol
description: Change the EnvPilot engine protocol (JSON-RPC methods, AnalysisResult, Finding, Fix, watch notifications) across Rust, protocol/schema.json and TypeScript clients. Use when adding/removing/renaming protocol fields or RPC methods.
---

# Evolving the engine protocol

The protocol is the only contract between `envpilot-engine` (Rust) and all clients
(`@envpilot/engine`, CLI, TUI, future GUI). Current version: `PROTOCOL_VERSION = 1`.
There are three definitions that must stay in lockstep:

1. Rust structs: `crates/envpilot-core/src/model.rs` (+ engine handlers in
   `crates/envpilot-engine/src/main.rs`).
2. JSON Schema: `protocol/schema.json` (source of truth for external clients).
3. TypeScript: `packages/engine/src/protocol.ts` (+ `client.ts` for methods).

## Rules

- **Additive changes** (new optional field, new method, new finding/fix field) keep
  `protocolVersion` at 1 if old clients ignore the field cleanly. Use
  `#[serde(skip_serializing_if = "Option::is_none")]` for optional fields and mark
  them optional in TS (`field?:`) and not `required` in the schema.
- **Breaking changes** (renamed/removed field, changed meaning/type, changed sort
  order guarantees, non-optional addition) bump `PROTOCOL_VERSION` in
  `model.rs`, update `const: 1` in the schema, and update `protocolVersion` handling
  in clients. The engine reports the version in `initialize` and every result.
- New Rust enums serialized over the wire use `#[serde(rename_all = "lowercase")]`
  or explicit tags; mirror exactly in TS and schema.
- Every protocol field must be JSON-serializable with camelCase names.
- Optional fields in Rust must actually be omitted when `None`; TS must treat them
  as optional and code must not assume presence.
- Never put raw secret values into protocol fields. Occurrence values are masked in
  Rust (`values::value_is_sensitive` / `mask_secret`) before building the result.

## Adding an RPC method

1. Implement `Server::handle` arm in `crates/envpilot-engine/src/main.rs`.
   Params are `serde_json::Value`; validate required fields and return
   `(-32000, "message")` errors with actionable text.
2. Return a JSON value with explicit field names and document it in
   `protocol/schema.json` under a new `$defs` entry (and top-level `$defs` reference
   if it is a request/response shape).
3. Add a typed helper to `EngineClient` in `packages/engine/src/client.ts` and an
   exported result interface in `packages/engine/src/protocol.ts`.
4. Add a test in `packages/engine/test/client.test.ts` (integration against the debug
   binary) or a Rust unit test in `main.rs`.

Request/response framing: NDJSON, one JSON-RPC 2.0 object per line on stdin/stdout.
Responses echo `id`; server-initiated notifications have `method` and no `id`
(currently `analysis.updated`). Keep writes line-atomic under the stdout mutex.

## Changing `AnalysisResult` / `Finding` / `Fix`

1. Edit Rust struct in `model.rs` (serde rename camelCase). Update construction in
   `crates/envpilot-core/src/analysis/mod.rs` (and `analysis/rules/` when findings
   change) and `fix.rs`.
2. Update `protocol/schema.json` (`required`, `properties`, `$defs`).
3. Update `packages/engine/src/protocol.ts`.
4. Update consumers: `packages/cli/src/format/` (`pretty`, `github`, `sarif`,
   `json`) and `packages/tui/src/lib/detail/` + `packages/tui/src/app/` (detail
   lines, dashboard data). TypeScript will point at the missing places.
5. Update tests: the matching `crates/envpilot-core/tests/*_analysis.rs` files,
   `packages/cli/test/format.test.ts`, `packages/engine/test/client.test.ts`.

## Field naming gotcha

`ValueType` is an externally tagged Rust enum, so JSON is either a string
(`"port"`) or an object (`{"enum":["a","b"]}`). `formatValueType` in TS handles
both. If you add a new enum variant with data, update `formatValueType`, the schema
`ValueType` oneOf, and `values::validate` / `infer_type`.

## Verification

```sh
cargo test --workspace
cargo build -p envpilot-engine
bun run typecheck
bun test
./target/debug/envpilot-engine analyze fixtures/basic | python3 -m json.tool | head -40
bun run packages/cli/src/index.ts check fixtures/basic --format json --fail-on never | python3 -m json.tool | head -20
```

Also confirm the schema matches actual output for every field you touched (required
fields present, optional fields omitted when empty, camelCase names).
