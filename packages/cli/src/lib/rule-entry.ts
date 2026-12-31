export interface RuleEntry {
  rule: string;
  variable?: string;
}

/** Parses `rule` or `rule:VARIABLE` ignore entries. */
export function parseRuleEntry(raw: string): RuleEntry {
  const trimmed = raw.trim();
  const separator = trimmed.indexOf(":");
  if (separator === -1) return { rule: trimmed };
  const rule = trimmed.slice(0, separator).trim();
  const variable = trimmed.slice(separator + 1).trim();
  return variable ? { rule, variable } : { rule };
}
