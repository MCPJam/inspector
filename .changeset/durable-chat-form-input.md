---
"@mcpjam/inspector": patch
"@mcpjam/sdk": minor
---

Hosted Codex API callers can correct a rejected form answer and resume the same turn.
State-only MCP requests between forms are retried within the existing round limit.
Form editors count Unicode code points when checking string length.
Hosted Codex retries a form checkpoint if its acknowledgment is lost.
