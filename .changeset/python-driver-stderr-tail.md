---
"@mcpjam/python": patch
---

The error for a driver that exits now waits briefly for its last stderr output, so a Node that fails to start reports what it printed.
