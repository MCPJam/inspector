---
"@mcpjam/sdk": minor
---

Pass `cacheMode: "bypass"` to verified skill reads to fetch the current file without reusing or storing cached bytes. Supporting files also accept a custom reader so the host can check access on each request.
