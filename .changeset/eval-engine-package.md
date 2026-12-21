---
"@mcpjam/eval-engine": minor
"@mcpjam/cli": minor
"@mcpjam/sdk": patch
"@mcpjam/python": patch
---

`mcpjam test` now runs on `@mcpjam/eval-engine`, the MCPJam app's eval engine on its own, so installing `@mcpjam/cli` no longer installs the whole Inspector app. The engine is released with `@mcpjam/inspector` at the same version, and `@mcpjam/inspector/eval-engine` keeps working. The Python SDK's `run_suite_file` looks for `@mcpjam/eval-engine` first, then `@mcpjam/inspector`. When `@mcpjam/inspector` isn't installed, `mcpjam inspector` commands start it with npx from `~/.mcpjam/inspector-launch`, so a project's `.npmrc` can't choose where it comes from.
