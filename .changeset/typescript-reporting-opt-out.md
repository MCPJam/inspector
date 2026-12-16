---
"@mcpjam/sdk": patch
---

Both TypeScript one-shot eval reporting functions return `null` without making any requests when you set `enabled: false`, even in strict mode.
