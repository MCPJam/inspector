---
"@mcpjam/inspector": patch
---

GitHub checks no longer call a server healthy when its `initialize` reply is one the MCP client rejects, such as `instructions` that are not text.
