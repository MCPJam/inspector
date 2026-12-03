---
"@mcpjam/inspector": patch
---

Signed-in Playground and Chat sessions save what each MCP App does after it opens: its load, the tool calls it sends and the messages that start turns. Exported traces then show them as spans under the tool call that opened the App. Nothing on screen changes. Only the session's owner saves this activity, and the backend can turn it off.
