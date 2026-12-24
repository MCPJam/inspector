---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Filter unactionable AI SDK warnings and deduplicate remaining warnings during SDK model calls without replacing developer-configured `AI_SDK_LOG_WARNINGS` handlers, and share the warning filter with `@mcpjam/cli`.
