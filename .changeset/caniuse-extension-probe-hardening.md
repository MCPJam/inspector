---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

A malformed MCP extension probe row in the host catalog is now dropped instead of failing the whole catalog, and an unknown probe level reads as untested. A probe run link is kept only when it is an https run page on the prober, which `@mcpjam/sdk/host-compat` now checks with `proberRunUrl` and `PROBER_RUN_HOSTS`. On caniuse.dev, a client with its own extension result counts toward the score, the share card shows beta clients when no client has full or partial support, and a compare link to one capability (`?capability=`) shows only that row, while typed searches still match every row they name.
