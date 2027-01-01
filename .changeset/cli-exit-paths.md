---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
---

Commands stopped with Ctrl+C or SIGTERM are now counted as interrupted (the same opt-outs apply). Closing the CLI's output early, as `| head` does, no longer crashes it. Each connection attempt has a timeout, including the fallback to SSE. Cancelling a stalled connection releases the timer so the process can exit.
