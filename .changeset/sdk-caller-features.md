---
"@mcpjam/sdk": patch
---

The MCP surface helpers list beta tools per caller: `resolveCallerFeatures` reads the caller's features report with a one-minute per-token cache, and `localEvalToolNames` takes the caller's features. The fixed hold list (`HELD_OPERATION_NAMES`, `HELD_WHILE_IN_BETA`) is removed.
