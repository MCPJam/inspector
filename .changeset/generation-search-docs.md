---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
---

Goal and persona generation can ground drafts in a search of the product's public docs. The `generate_goals` and `generate_personas` operations send `searchDocs: true` unless given `searchDocs: false`, and such a request waits at least 200 seconds. `mcpjam cloud goals generate` and `personas generate` take `--no-search` and wait up to 200 seconds by default.
