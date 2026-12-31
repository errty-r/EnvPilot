export const PROJECT_CONFIG_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://github.com/errty-r/EnvPilot/blob/main/schemas/envpilot.schema.json",
  title: "EnvPilot project configuration",
  description: "Configuration for envpilot.toml (and legacy envpilot.json).",
  type: "object",
  additionalProperties: false,
  properties: {
    types: {
      type: "object",
      description: "Type overrides per variable.",
      additionalProperties: {
        oneOf: [
          { enum: ["string", "int", "port", "url", "bool", "email"] },
          {
            type: "object",
            required: ["enum"],
            additionalProperties: false,
            properties: { enum: { type: "array", items: { type: "string" }, minItems: 1 } },
          },
          {
            type: "object",
            required: ["regex"],
            additionalProperties: false,
            properties: { regex: { type: "string", minLength: 1 } },
          },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              min: { type: "integer" },
              max: { type: "integer" },
            },
          },
        ],
      },
    },
    required: {
      type: "array",
      items: { type: "string" },
      description: "Variables that must be present and non-empty in local env files.",
    },
    ignore: {
      type: "array",
      items: { type: "string" },
      description:
        'Suppressions: "rule", "rule:VARIABLE" or globs such as "unused-example:LEGACY_*".',
    },
    severity: {
      type: "object",
      additionalProperties: { enum: ["error", "warning", "info"] },
      description: "Severity overrides per rule id.",
    },
    exclude: {
      type: "array",
      items: { type: "string" },
      description: "Path prefixes (relative to the project root) excluded from code scanning.",
    },
    projects: {
      type: "array",
      items: { type: "string" },
      description: "Explicit workspace project directories; empty discovers recursively.",
    },
    compose: {
      type: "array",
      items: { type: "string" },
      description: "Additional Compose files relative to the project root.",
    },
    ci_required: {
      type: "array",
      items: { type: "string" },
      description: "Variables required in CI even when workflows only run unit tests.",
    },
    local_optional: {
      type: "array",
      items: { type: "string" },
      description: "Variables that do not need to be set in local env files.",
    },
    extra_variables: {
      type: "array",
      items: { type: "string" },
      description: "Extra library variables treated as optional reads.",
    },
    section_aliases: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Referenced configuration section -> env variable prefix.",
    },
    variable_aliases: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Code/example variable name -> canonical env variable name.",
    },
  },
} as const;

export function projectConfigSchemaText(): string {
  return `${JSON.stringify(PROJECT_CONFIG_SCHEMA, null, 2)}\n`;
}
