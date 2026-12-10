---
"@mcpjam/inspector": patch
---

Tool spans in chat and eval traces now carry what the call cost: `mcpjam.tool.request_count`, `mcpjam.tool.user_wait_ms` when a server's question waited on a person, and `mcpjam.task.id_hash` and `mcpjam.task.status` when the server answered with a task. They export with "Include content" off. In hosted chat a 2026-07-28 call that pauses for input keeps no wait. Nothing on screen changes.
