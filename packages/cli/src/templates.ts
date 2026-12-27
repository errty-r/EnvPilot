export const PROJECT_CONFIG_TEMPLATE = `# EnvPilot project configuration. Every key is optional.
# UI preferences live in the user config: run \`envpilot config path\`.

# Variables that must be set in local env files.
required = []

# Suppress findings by rule ("unused-example") or rule and variable ("missing-ci:OPTIONAL").
ignore = []

# Paths excluded from code scanning, relative to the project root.
exclude = []

# Value types: "string", "int", "port", "url", "bool", "email", or an enum table:
# [types.NODE_ENV]
# enum = ["development", "test", "production"]
[types]
# PORT = "port"
# API_URL = "url"

# Severity overrides per rule: "error", "warning", "info".
[severity]
# "missing-ci" = "info"
`;
