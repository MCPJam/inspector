---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
---

Commands stopped with Ctrl+C or SIGTERM are now counted as interrupted (the same opt-outs apply). Closing the CLI's output early, as `| head` does, no longer crashes it. Connecting to an HTTP server that never answers now fails after the request timeout instead of hanging.
