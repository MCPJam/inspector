---
"@mcpjam/sdk": minor
"@mcpjam/python": minor
---

Python's `run_suite_file` runs a suite file on the MCPJam app's own eval engine, as `mcpjam test` does, when `@mcpjam/inspector` is installed for the directory the run starts in: the app's per-turn grading, step and time limits, the project's client, and real agents where the client runs one. Without it the cases run on the SDK's own runner and the result's warnings say how to get the app's engine. `MCPJAM_EVAL_ENGINE=sdk` keeps the SDK's runner quietly; `MCPJAM_EVAL_ENGINE=<path>` names an engine module.
