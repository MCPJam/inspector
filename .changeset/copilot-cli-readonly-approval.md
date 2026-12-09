---
"@mcpjam/inspector": patch
---

Enforce Tool Approval for GitHub Copilot CLI on read-only MCP tools (`annotations.readOnlyHint: true`) by routing configured native MCP calls through `onPreToolUse` (`permissionDecision: "ask"`) and handling the resulting `hook` permission prompt before execution.
