---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Events conformance checks work better behind your own proxy or tunnel. The Inspector keeps the Custom URL on screen after a run, so you can change it. It also sees a server that follows a 302 through a tunnel, and the checks that read an event larger than 256 KiB can run. With `--public-url`, `events-13` no longer says that it checked the status line, because a proxy may change it. When a server can't reach your webhook URL, the result now says so.
