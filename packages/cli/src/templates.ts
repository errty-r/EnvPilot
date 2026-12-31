export const PROJECT_CONFIG_TEMPLATE = `# EnvPilot project configuration. Every key is optional.
# UI preferences live in the user config: run \`envpilot config path\`.

# Variables that must be set in local env files.
required = []

# Suppress findings by rule ("unused-example") or rule and variable ("missing-ci:OPTIONAL").
ignore = []

# Paths excluded from code scanning and config discovery, relative to the root.
exclude = []

# Workspace project directories / extra Compose files (relative to the root).
# projects = ["gateway/identity", "management"]
# compose = ["../infrastructure/docker-compose.yml"]
projects = []
compose = []

# CI/local/library controls.
# ci_required = ["DATABASE_URL"]   # checked even in unit-test-only CI
# local_optional = ["SENTRY_DSN"]  # never required in local env files
# extra_variables = ["CUSTOM_LIB_KEY"]
ci_required = []
local_optional = []
extra_variables = []

# Value types: "string", "int", "port", "url", "bool", "email", an enum table,
# a regex table ({ regex = "^[a-z0-9-]+$" }), a range table ({ min = 1, max = 32 })
# or a string-length table ({ minLength = 1, maxLength = 64 }):
# [types.NODE_ENV]
# enum = ["development", "test", "production"]
[types]
# PORT = "port"
# API_URL = "url"

# Severity overrides per rule: "error", "warning", "info".
[severity]
# "missing-ci" = "info"

# Optional aliases for project-specific section and variable names.
[section_aliases]
# Settings = "Booking"

[variable_aliases]
# DB_URL = "DATABASE_URL"
`;
