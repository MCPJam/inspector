---
"@mcpjam/cli": minor
---

Help lists a beta's commands only when your organization has the beta. The CLI caches which betas are on next to your login (`features.json`), writes it at `mcpjam cloud login`, refreshes it after a cloud command once it is an hour old, and removes it at `mcpjam cloud logout`. Hidden commands still run, and the server still refuses a beta your organization doesn't have. `mcpjam mcp --evals` serves the beta eval tools the same cache has on.
