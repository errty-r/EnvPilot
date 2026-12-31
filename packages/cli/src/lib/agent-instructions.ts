export const AGENT_BLOCK_START = "<!-- envpilot:agent-instructions:start -->";
export const AGENT_BLOCK_END = "<!-- envpilot:agent-instructions:end -->";

export function agentInstructions(): string {
  return `${AGENT_BLOCK_START}
## EnvPilot

This project uses [EnvPilot](https://github.com/errty-r/EnvPilot) to lint environment configuration (\`.env*\`, code reads, Compose, Dockerfile and CI).

- Start with \`envpilot context . --json\` for a compact brief: env files, findings, available fixes and next commands.
- Machine-readable checks: \`envpilot check . --format json --fail-on never\`; rules: \`envpilot rules --json\`; one rule: \`envpilot explain <rule> --json\`.
- Preview before writing. \`envpilot fix . --write --safe\` appends missing keys to env files; \`envpilot generate . --write\` adds missing \`.env.example\` keys with empty values; \`envpilot sync . --write\` appends missing keys to \`.env.local\`. A backup is created before each write.
- Never delete keys from \`.env.example\` to silence \`unused-example\`; they may be used indirectly. Suppress false positives with \`envpilot ignore <rule[:VARIABLE]> .\` (edits \`envpilot.toml\` atomically).
- Project settings live in \`envpilot.toml\` (see \`envpilot config validate .\`). Do not move project-specific paths or variables into code.
- Editor/agent integration: \`envpilot mcp .\` exposes the same analysis as an MCP stdio server; write tools only write when \`write: true\` is passed.
${AGENT_BLOCK_END}`;
}

/** Adds or replaces the managed EnvPilot block in AGENTS.md content. */
export function upsertAgentInstructions(existing: string): string {
  const block = agentInstructions();
  const start = existing.indexOf(AGENT_BLOCK_START);
  const end = existing.indexOf(AGENT_BLOCK_END);
  if (start !== -1 && end !== -1 && end > start) {
    const before = existing.slice(0, start);
    const after = existing.slice(end + AGENT_BLOCK_END.length).replace(/^\n+/, "");
    const merged = `${before}${block}${after ? `\n\n${after}` : ""}`;
    return merged.endsWith("\n") ? merged : `${merged}\n`;
  }
  const trimmed = existing.trimEnd();
  if (!trimmed) return `${block}\n`;
  return `${trimmed}\n\n${block}\n`;
}
