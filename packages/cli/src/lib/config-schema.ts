import schema from "../../../../schemas/envpilot.schema.json";

export const PROJECT_CONFIG_SCHEMA = schema;

export function projectConfigSchemaText(): string {
  return `${JSON.stringify(PROJECT_CONFIG_SCHEMA, null, 2)}\n`;
}
