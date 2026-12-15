---
"@mcpjam/sdk": minor
"@mcpjam/python": minor
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The newer conformance checks (6 Protocol, 8 Tasks, 1 Apps and 1 OAuth) now run for everyone and are no longer behind a flag. Apps runs accept `fixtures`: in the CLI through `--fixture-tool` or a `fixtures` block in an `apps conformance-suite` config, and in Python. On a server with 2025-11-25 tasks, `tasks-listen-no-progress-or-log` now skips without making a task. In the Inspector, each Tasks check's own tool is saved with the server, a cleared pick stays cleared, and picks kept in the browser move to the server without being lost when a save fails. Runs started from saved settings now pass the saved UI tool to `ui-tool-result-content-present`.
