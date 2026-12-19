---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": minor
---

Align swarm goal and swarm authoring numeric limits across the REST API, SDK, MCP, CLI, and OpenAPI spec with backend execution caps (1-5 iterations, 1-20 maxTurns, 1-10 environmentIds) via a shared `@mcpjam/sdk/contract` constants module. Return caller-facing field and flag names on limit and target-selection errors, enforce `--max-turns` bounds on `cloud swarms update`, and return `USAGE_ERROR` (exit code 2) when `--clear-environments` and `--environment` are passed together.
